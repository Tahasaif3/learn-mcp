import { env } from "cloudflare:workers";
import { introspectWorkflowInstance } from "cloudflare:test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withDb } from "../src/db";
import { APPROVAL_EVENT } from "../src/po-workflow";
import type { PoParams } from "../src/po-workflow";
import { removeCompanies } from "../src/seed";
import { makeEnvelope } from "../src/tenant";
import type { TestUser } from "./helpers";
import { bindings, companyWithData, connector, joinAs, textOf, tool } from "./wire";

// The purchase-order Workflow itself: authority re-checked at run time (a demoted approver, a member who left) and a malformed approval.
// In its own file: one long file with many Workflow instances made the test engine's worker exit near the end (see NOTES.md, known limits).

const wf = env as unknown as { PO_WORKFLOW: Workflow<PoParams> };
const companies: string[] = [];
let a: TestUser; // owner and manager of A (distributor)
let staff: TestUser; // staff of A
let b: TestUser; // company B (retailer)

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const out = (r: any) => r.result.structuredContent;
const failed = (r: { result?: { isError?: boolean } }) => r.result?.isError === true;

/** Calls a tool the way a person who says yes does: takes the confirmation token from the first answer and repeats the call. */
async function confirmed(u: TestUser, name: string, args: Record<string, unknown>) {
  const first = await tool(u, name, args);
  const token = failed(first) ? /confirmation_token set to: (\S+)/.exec(textOf(first))?.[1] : undefined;
  return token ? tool(u, name, { ...args, confirmation_token: token }) : first;
}

/** Finds a supplier and its products (id, unit cost) in a company. */
async function supplierWithProducts(u: TestUser) {
  const sup = out(await tool(u, "list_suppliers")).suppliers[0];
  const products = (await connector(u, (db) => db.query("select product_id, unit_cost::float8 as cost from inventory.products where org_id = $1 and supplier_id = $2 and active order by product_id", [u.orgId, sup.supplier_id]))).rows.map((r) => ({ product_id: Number(r.product_id), cost: Number(r.cost) }));
  return { supplier: sup.supplier_id as number, products };
}
const row = (u: TestUser, id: number) => connector(u, async (db) => (await db.query("select * from inventory.purchase_orders where po_id = $1", [id])).rows[0]);

/** Makes a draft with `units` of the supplier's first product and submits it. Returns the submit answer. */
async function submitOrder(u: TestUser, units: number) {
  const { supplier, products } = await supplierWithProducts(u);
  await tool(u, "create_purchase_order_draft", { supplier_id: supplier, replace_existing: true });
  await tool(u, "add_po_line", { product_id: products[0]!.product_id, quantity: units });
  return tool(u, "submit_purchase_order");
}

beforeAll(async () => {
  a = await companyWithData(companies, "distributor");
  staff = await joinAs(a, "member");
  b = await companyWithData(companies, "retailer");
}, 300_000);

afterAll(async () => {
  // Orders left waiting for a manager keep a Workflow instance asleep for seven days. End them before the data goes, so the test engine
  // does not hit their timers (or their missing rows) after the file is done.
  const ids = (await withDb(bindings.DATABASE_URL, (db) => db.query("select workflow_id from inventory.purchase_orders where org_id = any($1) and workflow_id is not null", [companies]))).rows;
  for (const r of ids) {
    try {
      const instance = await introspectWorkflowInstance(wf.PO_WORKFLOW, String(r.workflow_id));
      await instance.dispose();
    } catch {
      /* already finished */
    }
  }
  await withDb(bindings.DATABASE_URL, (db) => removeCompanies(db, companies));
}, 300_000);

describe("the Workflow", () => {
  async function pending(maker: TestUser) {
    const r = out(await submitOrder(maker, 200));
    const wfId = (await row(a, r.order_id)).workflow_id as string;
    return { id: r.order_id as number, wfId, instance: await introspectWorkflowInstance(wf.PO_WORKFLOW, wfId) };
  }
  const approval = (u: TestUser) => ({ type: APPROVAL_EVENT, payload: { approverId: u.userId, decision: "approve" } });
  const setRole = (u: TestUser, role: string) => bindings.DB.prepare("UPDATE member SET role = ?3 WHERE organizationId = ?1 AND userId = ?2").bind(u.orgId, u.userId, role).run();
  const removeFromCompany = (u: TestUser) => bindings.DB.prepare("DELETE FROM member WHERE organizationId = ?1 AND userId = ?2").bind(u.orgId, u.userId).run();

  it("refuses to send when the approver was demoted while the order waited", async () => {
    const mgr = await joinAs(a, "admin");
    const p = await pending(staff);
    try {
      await setRole(mgr, "member");
      await connector(a, (db) => db.query("update inventory.purchase_orders set status = 'approved' where po_id = $1", [p.id]));
      await (await wf.PO_WORKFLOW.get(p.wfId)).sendEvent(approval(mgr));
      await p.instance.waitForStatus("complete");
      const o = await row(a, p.id);
      expect(o.status).toBe("rejected");
      expect(o.decided_note).toMatch(/no longer a manager/);
    } finally {
      await p.instance.dispose();
    }
  }, 120_000);

  it("refuses to send when the person who made the order has left", async () => {
    const maker = await joinAs(a, "member");
    const p = await pending(maker);
    try {
      await removeFromCompany(maker);
      await connector(a, (db) => db.query("update inventory.purchase_orders set status = 'approved' where po_id = $1", [p.id]));
      await (await wf.PO_WORKFLOW.get(p.wfId)).sendEvent(approval(a));
      await p.instance.waitForStatus("complete");
      expect((await row(a, p.id)).status).toBe("rejected");
      expect((await row(a, p.id)).decided_note).toMatch(/made the order is no longer a member/);
    } finally {
      await p.instance.dispose();
    }
  }, 120_000);

  /** A second Workflow instance for the same order, watched from the start, so a test can fake an event or a timeout before it runs. */
  async function watched(p: { id: number }, needsApproval = true) {
    const id = `po-${p.id}-${crypto.randomUUID()}`;
    const instance = await introspectWorkflowInstance(wf.PO_WORKFLOW, id);
    return { id, instance, create: () => wf.PO_WORKFLOW.create({ id, params: { envelope: makeEnvelope(a), poId: p.id, needsApproval, leadTimeDays: 5 } }) };
  }

  /** An order waiting for approval, saved directly, with no Workflow instance yet (the test starts its own, watched from the start). */
  async function waiting() {
    const { supplier, products } = await supplierWithProducts(staff);
    const id = Number(
      await connector(a, async (db) => {
        const o = await db.query("insert into inventory.purchase_orders (org_id, supplier_id, status, created_by) values ($1, $2, 'pending_approval', $3) returning po_id", [a.orgId, supplier, staff.userId]);
        await db.query("insert into inventory.purchase_order_lines (org_id, po_id, line_no, product_id, quantity, unit_cost) values ($1, $2, 1, $3, 1, $4)", [a.orgId, o.rows[0]!.po_id, products[0]!.product_id, products[0]!.cost.toFixed(2)]);
        return o.rows[0]!.po_id;
      }),
    );
    return { id };
  }

  it("ignores an approval that does not say who approved", async () => {
    const first = await waiting();
    const p = await watched(first);
    try {
      await p.instance.modify(async (m) => m.mockEvent({ type: APPROVAL_EVENT, payload: { nothing: true } }));
      await p.create();
      await p.instance.waitForStatus("complete");
      expect((await row(a, first.id)).status).toBe("rejected");
    } finally {
      await p.instance.dispose();
    }
  }, 120_000);

  it("carries the company in its envelope", () => {
    expect(makeEnvelope(a).orgId).toBe(a.orgId);
  });
});

