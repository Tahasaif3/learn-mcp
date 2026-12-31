import { env } from "cloudflare:workers";
import { introspectWorkflowInstance } from "cloudflare:test";
import { afterAll, beforeAll, expect, it } from "vitest";
import { withDb } from "../src/db";
import type { PoParams } from "../src/po-workflow";
import { removeCompanies } from "../src/seed";
import { makeEnvelope } from "../src/tenant";
import type { TestUser } from "./helpers";
import { bindings, companyWithData, connector, joinAs } from "./wire";

// An order nobody decides is cancelled when the wait runs out. In its own file: the test engine reports a forced timeout as an uncaught
// error. That is harmless alone (Step 20's report test does the same) but must not take the other purchase-order tests down with it.

const wf = env as unknown as { PO_WORKFLOW: Workflow<PoParams> };
const companies: string[] = [];
let a: TestUser;
let staff: TestUser;

beforeAll(async () => {
  a = await companyWithData(companies, "distributor");
  staff = await joinAs(a, "member");
}, 300_000);
afterAll(async () => {
  await withDb(bindings.DATABASE_URL, (db) => removeCompanies(db, companies));
}, 300_000);

it("cancels an order nobody decided within the time allowed", async () => {
  // An order waiting for approval, saved directly, with no Workflow instance yet: the test starts its own, watched from the start.
  const product = (await connector(a, (db) => db.query("select product_id, supplier_id, unit_cost::text as cost from inventory.products where org_id = $1 and active limit 1", [a.orgId]))).rows[0]!;
  const poId = Number(
    await connector(a, async (db) => {
      const o = await db.query("insert into inventory.purchase_orders (org_id, supplier_id, status, created_by) values ($1, $2, 'pending_approval', $3) returning po_id", [a.orgId, product.supplier_id, staff.userId]);
      await db.query("insert into inventory.purchase_order_lines (org_id, po_id, line_no, product_id, quantity, unit_cost) values ($1, $2, 1, $3, 1, $4)", [a.orgId, o.rows[0]!.po_id, product.product_id, product.cost]);
      return o.rows[0]!.po_id;
    }),
  );
  const id = `po-${poId}-${crypto.randomUUID()}`;
  const instance = await introspectWorkflowInstance(wf.PO_WORKFLOW, id);
  try {
    await instance.modify(async (m) => m.forceEventTimeout({ name: "wait-for-approval" }));
    await wf.PO_WORKFLOW.create({ id, params: { envelope: makeEnvelope(a), poId, needsApproval: true, leadTimeDays: 5 } });
    await instance.waitForStatus("complete");
    expect(await instance.getOutput()).toMatchObject({ outcome: "expired" });
    const o = await connector(a, async (db) => (await db.query("select status, decided_note from inventory.purchase_orders where po_id = $1", [poId])).rows[0]);
    expect(o.status).toBe("cancelled");
  } finally {
    await instance.dispose();
  }
}, 120_000);
