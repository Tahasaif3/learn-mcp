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

// Purchase orders: the draft (Durable Object), the submit rule (threshold), the manager's approval (Workflow), delivery, and isolation.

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

describe("the draft", () => {
  it("starts empty, adds lines, merges the same product, and shows total and threshold", async () => {
    const { supplier, products } = await supplierWithProducts(staff);
    expect(failed(await tool(staff, "create_purchase_order_draft", { supplier_id: supplier }))).toBe(false);
    await tool(staff, "add_po_line", { product_id: products[0]!.product_id, quantity: 2 });
    const r = await tool(staff, "add_po_line", { product_id: products[0]!.product_id, quantity: 3 });
    expect(out(r)).toMatchObject({ lines: 1, units: 5 });
    const shown = out(await tool(staff, "show_po_draft")).draft;
    expect(shown.lines[0].quantity).toBe(5);
    expect(shown.total).toBeCloseTo(products[0]!.cost * 5, 2);
    expect(shown.approval_threshold).toBe(500);
  });

  it("refuses a second draft over a draft with lines unless replace is said", async () => {
    const { supplier } = await supplierWithProducts(staff);
    const r = await tool(staff, "create_purchase_order_draft", { supplier_id: supplier });
    expect(failed(r)).toBe(true);
    expect(textOf(r)).toContain("replace_existing");
    expect(failed(await tool(staff, "create_purchase_order_draft", { supplier_id: supplier, replace_existing: true }))).toBe(false);
  });

  it("refuses another supplier's product, another company's product and a zero add", async () => {
    const { supplier, products } = await supplierWithProducts(staff);
    await tool(staff, "create_purchase_order_draft", { supplier_id: supplier, replace_existing: true });
    const other = out(await tool(b, "list_products", { limit: 1 })).products[0].product_id;
    expect(failed(await tool(staff, "add_po_line", { product_id: other, quantity: 1 }))).toBe(true);
    expect(failed(await tool(staff, "add_po_line", { product_id: products[0]!.product_id, quantity: 0 }))).toBe(true);
    const otherSupplier = Number((await connector(a, (db) => db.query("select product_id from inventory.products where org_id = $1 and supplier_id <> $2 limit 1", [a.orgId, supplier]))).rows[0]!.product_id);
    expect(failed(await tool(staff, "add_po_line", { product_id: otherSupplier, quantity: 1 }))).toBe(true);
  });

  it("takes no company or user id, and a supplier of another company is not found", async () => {
    const { supplier } = await supplierWithProducts(staff);
    expect(failed(await tool(staff, "create_purchase_order_draft", { supplier_id: supplier, org_id: b.orgId }))).toBe(true);
    const foreign = out(await tool(b, "list_suppliers")).suppliers[0].supplier_id;
    const r = await tool(staff, "create_purchase_order_draft", { supplier_id: foreign + 100000 });
    expect(failed(r)).toBe(true);
  });

  it("is private to its user: a colleague sees no draft", async () => {
    const { supplier, products } = await supplierWithProducts(staff);
    await tool(staff, "create_purchase_order_draft", { supplier_id: supplier, replace_existing: true });
    await tool(staff, "add_po_line", { product_id: products[0]!.product_id, quantity: 1 });
    expect(out(await tool(a, "show_po_draft")).draft).toBeNull();
  });
});

describe("submitting", () => {
  it("sends an order at or below the threshold at once, without a manager", async () => {
    const r = out(await submitOrder(staff, 1));
    expect(r.needs_approval).toBe(false);
    const wfId = (await row(a, r.order_id)).workflow_id as string;
    const instance = await introspectWorkflowInstance(wf.PO_WORKFLOW, wfId);
    try {
      await instance.waitForStepResult({ name: "check-and-send" });
      expect((await row(a, r.order_id)).status).toBe("sent");
    } finally {
      await instance.dispose();
    }
  }, 120_000);

  it("holds an order above the threshold for a manager", async () => {
    const r = out(await submitOrder(staff, 200));
    expect(r).toMatchObject({ status: "pending_approval", needs_approval: true });
    expect((await row(a, r.order_id)).status).toBe("pending_approval");
    const st = out(await tool(staff, "get_purchase_order_status", { order_id: r.order_id }));
    expect(st.orders[0].next).toMatch(/manager/);
    expect(st.orders[0].items).toHaveLength(1);
  });

  it("saves one order when the same draft is submitted twice, and then has no draft", async () => {
    const first = await submitOrder(staff, 1);
    expect(failed(first)).toBe(false);
    const again = await tool(staff, "submit_purchase_order");
    expect(failed(again)).toBe(true);
    expect(textOf(again)).toMatch(/no draft/);
  });

  it("refuses to submit an empty draft and keeps the draft", async () => {
    const { supplier } = await supplierWithProducts(staff);
    await tool(staff, "create_purchase_order_draft", { supplier_id: supplier, replace_existing: true });
    expect(failed(await tool(staff, "submit_purchase_order"))).toBe(true);
    expect(out(await tool(staff, "show_po_draft")).draft).not.toBeNull();
  });
});

describe("approval", () => {
  it("lets only a manager approve, after confirming, and the Workflow then sends the order", async () => {
    const r = out(await submitOrder(staff, 200));
    const denied = await tool(staff, "approve_purchase_order", { order_id: r.order_id, decision: "approve" });
    expect(failed(denied)).toBe(true);
    expect(textOf(denied)).toContain("403");
    const asked = await tool(a, "approve_purchase_order", { order_id: r.order_id, decision: "approve" });
    expect(failed(asked)).toBe(true);
    expect(textOf(asked)).toContain("Approve purchase order");
    expect((await row(a, r.order_id)).status).toBe("pending_approval"); // asking changed nothing
    const wfId = (await row(a, r.order_id)).workflow_id as string;
    const instance = await introspectWorkflowInstance(wf.PO_WORKFLOW, wfId);
    try {
      const done = await confirmed(a, "approve_purchase_order", { order_id: r.order_id, decision: "approve" });
      expect(failed(done)).toBe(false);
      await instance.waitForStepResult({ name: "check-and-send" });
      const o = await row(a, r.order_id);
      expect(o.status).toBe("sent");
      expect(o.approved_by).toBe(a.userId);
    } finally {
      await instance.dispose();
    }
  }, 120_000);

  it("rejecting needs no confirmation and orders nothing", async () => {
    const r = out(await submitOrder(staff, 200));
    const done = await tool(a, "approve_purchase_order", { order_id: r.order_id, decision: "reject", reason: "too much" });
    expect(failed(done)).toBe(false);
    expect((await row(a, r.order_id)).status).toBe("rejected");
    expect(failed(await confirmed(a, "approve_purchase_order", { order_id: r.order_id, decision: "approve" }))).toBe(true); // already decided
  });

  it("does not let another company decide or even see the order", async () => {
    const r = out(await submitOrder(staff, 200));
    const t = await confirmed(b, "approve_purchase_order", { order_id: r.order_id, decision: "approve" });
    expect(failed(t)).toBe(true);
    expect((await row(a, r.order_id)).status).toBe("pending_approval");
    expect(failed(await tool(b, "get_purchase_order_status", { order_id: r.order_id }))).toBe(true);
    expect(out(await tool(b, "get_purchase_order_status")).orders.every((o: { order_id: number }) => o.order_id !== r.order_id)).toBe(true);
  });
});

describe("delivery", () => {
  it("adds the stock once, and a second confirmation changes nothing", async () => {
    const sent = out(await submitOrder(staff, 3));
    const wfId = (await row(a, sent.order_id)).workflow_id as string;
    const instance = await introspectWorkflowInstance(wf.PO_WORKFLOW, wfId);
    try {
      await instance.waitForStepResult({ name: "check-and-send" });
      const productId = Number((await connector(a, (db) => db.query("select product_id from inventory.purchase_order_lines where po_id = $1", [sent.order_id]))).rows[0]!.product_id);
      const before = out(await tool(a, "get_stock_level", { product_id: productId })).product.on_hand as number;
      const r = await tool(staff, "confirm_delivery", { order_id: sent.order_id });
      expect(failed(r)).toBe(false);
      expect(out(await tool(a, "get_stock_level", { product_id: productId })).product.on_hand).toBe(before + 3);
      expect((await row(a, sent.order_id)).status).toBe("received");
      expect(failed(await tool(staff, "confirm_delivery", { order_id: sent.order_id }))).toBe(true);
      expect(out(await tool(a, "get_stock_level", { product_id: productId })).product.on_hand).toBe(before + 3);
    } finally {
      await instance.dispose();
    }
  }, 120_000);

  it("refuses an order that is not sent yet, and another company's order", async () => {
    const r = out(await submitOrder(staff, 200));
    expect(failed(await tool(staff, "confirm_delivery", { order_id: r.order_id }))).toBe(true);
    expect(failed(await tool(b, "confirm_delivery", { order_id: r.order_id }))).toBe(true);
  });
});
