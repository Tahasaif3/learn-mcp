import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withDb } from "../src/db";
import { removeCompanies } from "../src/seed";
import { ALL_SCOPES, type TestUser } from "./helpers";
import { bindings, companyWithData, joinAs, textOf, tool } from "./wire";

// The inventory tools, with two companies that each have their own stockroom. Company A is a distributor (SKUs D-...), company B a retailer (R-...).

const companies: string[] = [];
let a: TestUser; // owner and manager of A
let aStaff: TestUser; // a staff member of A (role member)
let b: TestUser;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const out = (r: any) => r.result.structuredContent;

beforeAll(async () => {
  a = await companyWithData(companies, "distributor");
  aStaff = await joinAs(a, "member");
  b = await companyWithData(companies, "retailer");
}, 300_000);

afterAll(async () => {
  await withDb(bindings.DATABASE_URL, (db) => removeCompanies(db, companies));
}, 300_000);

describe("listing products", () => {
  it("pages through exactly this company's 25 products, in two pages", async () => {
    const first = out(await tool(a, "list_products", { limit: 20 }));
    expect(first.products).toHaveLength(20);
    expect(first.next_cursor).not.toBeNull();
    const second = out(await tool(a, "list_products", { limit: 20, cursor: first.next_cursor }));
    expect(second.products).toHaveLength(5);
    expect(second.next_cursor).toBeNull();
    const skus = [...first.products, ...second.products].map((p: { sku: string }) => p.sku);
    expect(new Set(skus).size).toBe(25);
    expect(skus.every((s: string) => s.startsWith("D-"))).toBe(true);
  });

  it("shows only the retailer's products to the retailer", async () => {
    const all = out(await tool(b, "list_products", { limit: 50 }));
    expect(all.products).toHaveLength(25);
    expect(all.products.every((p: { sku: string }) => p.sku.startsWith("R-"))).toBe(true);
  });

  it("filters by low stock and by text, and treats % and _ in a search as plain characters", async () => {
    const low = out(await tool(a, "list_products", { low_only: true, limit: 50 }));
    expect(low.products).toHaveLength(6);
    expect(low.products.every((p: { low: boolean }) => p.low)).toBe(true);
    const rebar = out(await tool(a, "list_products", { search: "rebar" }));
    expect(rebar.products.map((p: { sku: string }) => p.sku)).toEqual(["D-STL-08", "D-STL-10", "D-STL-12"]);
    const wild = out(await tool(a, "list_products", { search: "%" }));
    expect(wild.products).toHaveLength(0);
  });

  it("refuses a cursor it did not make", async () => {
    const r = await tool(a, "list_products", { cursor: "1; drop table inventory.products" });
    expect(r.result.isError).toBe(true);
    expect(textOf(r)).toContain("Invalid cursor");
  });

  it("returns nothing for another company's supplier id", async () => {
    const mine = out(await tool(a, "list_suppliers")).suppliers as { supplier_id: number }[];
    const r = out(await tool(b, "list_products", { supplier_id: mine[0]!.supplier_id }));
    expect(r.products).toHaveLength(0);
  });
});

describe("one product", () => {
  it("shows stock on hand as the sum of its movements, and the latest movements", async () => {
    const r = out(await tool(a, "get_stock_level", { sku: "D-CEM-50" }));
    expect(r.product).toMatchObject({ sku: "D-CEM-50", on_hand: 140, reorder_point: 200, low: true });
    expect(r.recent_movements).toHaveLength(7); // the opening receipt and six sales
    expect(r.recent_movements[0].reason).toBe("sale");
  });

  it("needs exactly one of product_id or sku", async () => {
    expect((await tool(a, "get_stock_level", {})).result.isError).toBe(true);
    expect((await tool(a, "get_stock_level", { sku: "D-CEM-50", product_id: 1 })).result.isError).toBe(true);
  });

  it("does not find another company's SKU, and says the same as for a SKU that does not exist", async () => {
    const other = await tool(b, "get_stock_level", { sku: "D-CEM-50" });
    const none = await tool(b, "get_stock_level", { sku: "NO-SUCH-SKU" });
    expect(other.result.isError).toBe(true);
    expect(textOf(other)).toBe(textOf(none));
  });
});

describe("what to reorder", () => {
  it("lists the six low products and suggests a lot only where open orders do not already cover it", async () => {
    const r = out(await tool(a, "list_low_stock"));
    expect(r.items).toHaveLength(6);
    const by = Object.fromEntries(r.items.map((i: { sku: string }) => [i.sku, i]));
    // Nothing on order: the usual lot.
    expect(by["D-CEM-50"]).toMatchObject({ on_hand: 140, on_order: 0, suggested_quantity: 600 });
    // 800 are already on a purchase order waiting for approval, so nothing more is suggested.
    expect(by["D-STL-10"]).toMatchObject({ on_order: 800, suggested_quantity: 0 });
    // 500 are on a sent order.
    expect(by["D-FAS-N75"]).toMatchObject({ on_order: 500, suggested_quantity: 0 });
  });

  it("is a read: it creates no order", async () => {
    const before = out(await tool(a, "get_inventory_kpis")).open_orders;
    await tool(a, "list_low_stock");
    expect(out(await tool(a, "get_inventory_kpis")).open_orders).toBe(before);
  });
});

describe("suppliers and the summary", () => {
  it("lists each company's own suppliers", async () => {
    const sa = out(await tool(a, "list_suppliers")).suppliers.map((s: { name: string }) => s.name);
    const sb = out(await tool(b, "list_suppliers")).suppliers.map((s: { name: string }) => s.name);
    expect(sa).toHaveLength(4);
    expect(sb).toHaveLength(3);
    expect(sa.filter((n: string) => sb.includes(n))).toEqual([]);
  });

  it("counts this company's products, low products and open orders only", async () => {
    const ka = out(await tool(a, "get_inventory_kpis"));
    const kb = out(await tool(b, "get_inventory_kpis"));
    expect(ka).toMatchObject({ products: 25, low_products: 6, open_orders: 2 });
    expect(kb).toMatchObject({ products: 25, low_products: 6, open_orders: 2 });
    expect(ka.units_on_hand).not.toBe(kb.units_on_hand);
  });
});

describe("recording a stock movement", () => {
  let c: TestUser; // a company of its own, so these changes do not move the numbers above
  let cStaff: TestUser;
  let productId: number;
  const onHand = async (sku: string) => out(await tool(c, "get_stock_level", { sku })).product.on_hand as number;

  beforeAll(async () => {
    c = await companyWithData(companies, "distributor");
    cStaff = await joinAs(c, "member");
    productId = out(await tool(c, "get_stock_level", { sku: "D-PNT-VAR" })).product.product_id;
  }, 300_000);

  it("lets a staff member record a receipt and shows the new total", async () => {
    const before = await onHand("D-CEM-50");
    const r = await tool(cStaff, "record_stock_movement", { product_id: out(await tool(c, "get_stock_level", { sku: "D-CEM-50" })).product.product_id, quantity: 10, reason: "receipt", note: "delivery 12 March" });
    expect(r.result.isError).toBeUndefined();
    expect(out(r).on_hand).toBe(before + 10);
    expect(await onHand("D-CEM-50")).toBe(before + 10);
  });

  it("refuses a mix-up between a receipt and a sale, zero, and a fraction, and changes nothing", async () => {
    const before = await onHand("D-PNT-VAR");
    for (const args of [
      { quantity: -5, reason: "receipt" },
      { quantity: 5, reason: "sale" },
      { quantity: 0, reason: "adjustment" },
    ]) {
      const r = await tool(c, "record_stock_movement", { product_id: productId, ...args });
      expect(r.result?.isError ?? true).toBe(true);
    }
    expect((await tool(c, "record_stock_movement", { product_id: productId, quantity: 1.5, reason: "adjustment" })).result?.isError ?? true).toBe(true);
    expect(await onHand("D-PNT-VAR")).toBe(before);
  });

  it("refuses a sale larger than the stock, in plain words, and changes nothing", async () => {
    const before = await onHand("D-PNT-VAR");
    const r = await tool(c, "record_stock_movement", { product_id: productId, quantity: -(before + 1), reason: "sale" });
    expect(r.result.isError).toBe(true);
    expect(textOf(r)).toContain("below zero");
    expect(await onHand("D-PNT-VAR")).toBe(before);
  });

  it("lists only products with nothing on hand under out_of_stock: none at first, one after a full sale, none again after a receipt", async () => {
    expect(out(await tool(c, "list_products", { out_of_stock: true })).products).toHaveLength(0);
    const before = await onHand("D-PNT-VAR");
    expect((await tool(c, "record_stock_movement", { product_id: productId, quantity: -before, reason: "sale" })).result?.isError ?? false).toBe(false);
    const empty = out(await tool(c, "list_products", { out_of_stock: true }));
    expect(empty.products.map((p: { sku: string }) => p.sku)).toEqual(["D-PNT-VAR"]);
    expect(await onHand("D-PNT-VAR")).toBe(0);
    await tool(c, "record_stock_movement", { product_id: productId, quantity: before, reason: "receipt" });
    expect(out(await tool(c, "list_products", { out_of_stock: true })).products).toHaveLength(0);
    expect(await onHand("D-PNT-VAR")).toBe(before);
  });

  it("takes a shelf count as a total, records the difference, and refuses a change passed as a count", async () => {
    const before = await onHand("D-PNT-VAR");
    const r = await tool(c, "record_stock_movement", { product_id: productId, counted_total: before + 7, reason: "count" });
    expect(out(r)).toMatchObject({ on_hand: before + 7, recorded: 7 });
    const same = await tool(c, "record_stock_movement", { product_id: productId, counted_total: before + 7, reason: "count" });
    expect(out(same)).toMatchObject({ on_hand: before + 7, recorded: 0 });
    for (const args of [
      { quantity: 5, reason: "count" },
      { counted_total: 5, reason: "receipt" },
      { quantity: 5, counted_total: 5, reason: "count" },
      { reason: "adjustment" },
    ]) {
      expect((await tool(c, "record_stock_movement", { product_id: productId, ...args })).result?.isError ?? true).toBe(true);
    }
    expect(await onHand("D-PNT-VAR")).toBe(before + 7);
  });

  it("never lets simultaneous sales take stock below zero: with 30 on hand, three sales of 20 leave exactly one", async () => {
    const start = await onHand("D-PNT-VAR");
    // Bring it to exactly 30 first.
    if (start !== 30) await tool(c, "record_stock_movement", { product_id: productId, counted_total: 30, reason: "count", note: "test setup" });
    const results = await Promise.all([1, 2, 3].map(() => tool(c, "record_stock_movement", { product_id: productId, quantity: -20, reason: "sale" })));
    const ok = results.filter((r) => !r.result?.isError && !r.error);
    expect(ok).toHaveLength(1);
    expect(await onHand("D-PNT-VAR")).toBe(10);
  });

  it("does not move another company's stock, even with its real product id", async () => {
    const aProduct = out(await tool(a, "get_stock_level", { sku: "D-CEM-50" })).product;
    const r = await tool(b, "record_stock_movement", { product_id: aProduct.product_id, quantity: 5, reason: "receipt" });
    expect(r.result.isError).toBe(true);
    expect(textOf(r)).toContain("No product");
    expect(out(await tool(a, "get_stock_level", { sku: "D-CEM-50" })).product.on_hand).toBe(aProduct.on_hand);
  });

  it("is refused for a connection that was granted only the read permission", async () => {
    const readOnly = await joinAs(c, "member", "openid offline_access stockroom:read");
    const r = await tool(readOnly, "record_stock_movement", { product_id: productId, quantity: 1, reason: "receipt" });
    expect(r.result.isError).toBe(true);
    expect(textOf(r)).toContain("403");
    expect(ALL_SCOPES).toContain("stockroom:write"); // the control: the full set does include it
  });
});
