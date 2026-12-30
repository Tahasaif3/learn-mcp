import { env } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { forTenant, withDb } from "../src/db";
import { removeCompanies, seedCompany } from "../src/seed";
import { client, signIn, type TestUser } from "./helpers";

// MCP Apps: the three screens, the tools that open them, and proof that a screen can show only the
// signed-in company's data. Company A and company B both start as copies of the demo data; A then
// gets one customer, one product and one order that exist nowhere else.

const bindings = env as unknown as { DATABASE_URL: string };
let a: TestUser;
let b: TestUser;
const companies: string[] = [];
const SECRET_CUSTOMER = "Zanzibar Secret Traders";
const SECRET_PRODUCT = "Zanzibar Secret Widget";

type Tool = { name: string; description: string; _meta?: { ui?: { resourceUri?: string } } };
type Resource = { uri: string; name: string; mimeType?: string };

beforeAll(async () => {
  [a, b] = [await signIn(), await signIn()];
  companies.push(a.orgId, b.orgId);
  await withDb(bindings.DATABASE_URL, async (db) => {
    await seedCompany(db, a.orgId);
    await seedCompany(db, b.orgId);
    await db.query("begin");
    await db.query("select set_config('app.tenant_id', $1, true)", [a.orgId]);
    const cust = await db.query("select coalesce(max(customer_id), 0) + 1 as id from customers where org_id = $1", [a.orgId]);
    const prod = await db.query("select coalesce(max(product_id), 0) + 1 as id from products where org_id = $1", [a.orgId]);
    const cat = await db.query("select min(category_id) as id from categories where org_id = $1", [a.orgId]);
    const ord = await db.query("select coalesce(max(order_id), 0) + 1 as id from orders where org_id = $1", [a.orgId]);
    await db.query("insert into customers (org_id, customer_id, name, email, city) values ($1, $2, $3, 'secret@zanzibar.example', 'Zanzibar')", [a.orgId, cust.rows[0].id, SECRET_CUSTOMER]);
    await db.query("insert into products (org_id, product_id, name, category_id, list_price) values ($1, $2, $3, $4, 99)", [a.orgId, prod.rows[0].id, SECRET_PRODUCT, cat.rows[0].id]);
    await db.query("insert into orders (org_id, order_id, customer_id, ordered_on) values ($1, $2, $3, '2099-01-01')", [a.orgId, ord.rows[0].id, cust.rows[0].id]);
    await db.query("insert into order_items (org_id, order_id, product_id, quantity, unit_price) values ($1, $2, $3, 1, 99)", [a.orgId, ord.rows[0].id, prod.rows[0].id]);
    await db.query("commit");
  });
}, 240_000);

afterAll(async () => {
  await withDb(bindings.DATABASE_URL, (db) => removeCompanies(db, companies));
}, 120_000);

describe("the screens are ui:// resources", () => {
  it("lists the six screens with the MCP Apps media type", async () => {
    const { result } = await client(a).rpc("resources/list");
    const screens = (result.resources as Resource[]).filter((r) => r.uri.startsWith("ui://"));
    expect(screens.map((r) => r.uri).sort()).toEqual([
      "ui://stockroom/kpi-dashboard.html",
      "ui://stockroom/order-form.html",
      "ui://stockroom/orders-table.html",
      "ui://stockroom/plan-status.html",
      "ui://stockroom/sales-chart.html",
      "ui://stockroom/task-status.html",
    ]);
    for (const s of screens) expect(s.mimeType).toBe("text/html;profile=mcp-app");
  });

  it("serves self-contained HTML that holds no company data and loads nothing from outside", async () => {
    for (const uri of ["ui://stockroom/orders-table.html", "ui://stockroom/sales-chart.html", "ui://stockroom/order-form.html", "ui://stockroom/task-status.html", "ui://stockroom/kpi-dashboard.html", "ui://stockroom/plan-status.html"]) {
      const { result } = await client(a).rpc("resources/read", { uri });
      const html = result.contents[0].text as string;
      expect(result.contents[0].mimeType).toBe("text/html;profile=mcp-app");
      expect(html).toContain('<div id="root">');
      // A sandboxed frame cannot load files: no external script, style or image tag.
      expect(html).not.toMatch(/<(script|link|img)\b[^>]*\b(src|href)=["'](https?:)?\/\//i);
      expect(html).not.toContain(a.orgId);
      expect(html).not.toContain(SECRET_CUSTOMER);
      expect(html.length).toBeLessThan(1_000_000);
    }
  });

  it("serves the same HTML to both companies, so it can hold nothing of either", async () => {
    const uri = "ui://stockroom/orders-table.html";
    const forA = (await client(a).rpc("resources/read", { uri })).result.contents[0].text;
    const forB = (await client(b).rpc("resources/read", { uri })).result.contents[0].text;
    expect(forA).toBe(forB);
  });
});

describe("tools name their screen, and still answer in text", () => {
  it("links list_orders, get_sales_summary and show_order_form to their screens", async () => {
    const tools = (await client(a).rpc("tools/list")).result.tools as Tool[];
    const uri = (n: string) => tools.find((t) => t.name === n)?._meta?.ui?.resourceUri;
    expect(uri("list_orders")).toBe("ui://stockroom/orders-table.html");
    expect(uri("get_sales_summary")).toBe("ui://stockroom/sales-chart.html");
    expect(uri("show_order_form")).toBe("ui://stockroom/order-form.html");
    expect(uri("show_task_status")).toBe("ui://stockroom/task-status.html");
    // Tools without a screen stay without one.
    expect(uri("create_order")).toBeUndefined();
    expect(uri("answer_business_question")).toBeUndefined();
  });

  it("describes each screen so the model can pick the right one", async () => {
    const tools = (await client(a).rpc("tools/list")).result.tools as Tool[];
    const d = (n: string) => tools.find((t) => t.name === n)!.description;
    expect(d("list_orders")).toMatch(/orders table/i);
    expect(d("get_sales_summary")).toMatch(/chart/i);
    expect(d("show_order_form")).toMatch(/form/i);
    expect(d("show_order_form")).toMatch(/create_order/);
  });

  it("returns a text summary and structured data for every screen, so a client without screens still works", async () => {
    const c = client(a);
    for (const [name, args] of [
      ["list_orders", { limit: 3 }],
      ["get_sales_summary", { by: "month" }],
      ["show_order_form", {}],
    ] as const) {
      const { result } = await c.call(name, args);
      expect(result.isError).toBeFalsy();
      expect(result.content[0].type).toBe("text");
      expect(result.content[0].text.length).toBeGreaterThan(10);
      expect(result.structuredContent).toBeTypeOf("object");
    }
  });

  it("keeps screen payloads small: a page is at most 50 orders, and a larger page is refused", async () => {
    const { result } = await client(a).call("list_orders", { limit: 50 });
    expect(result.structuredContent.orders.length).toBeLessThanOrEqual(50);
    const tooMany = await client(a).call("list_orders", { limit: 5000 });
    expect(tooMany.error ?? tooMany.result?.isError).toBeTruthy();
  });
});

describe("a screen shows only the signed-in company's data", () => {
  const form = async (u: TestUser) =>
    (await client(u).call("show_order_form")).result.structuredContent as {
      customers: { customer_id: number; name: string }[];
      products: { product_id: number; name: string }[];
    };

  it("the order form lists A's own customer and product to A", async () => {
    const f = await form(a);
    expect(f.customers.map((c) => c.name)).toContain(SECRET_CUSTOMER);
    expect(f.products.map((p) => p.name)).toContain(SECRET_PRODUCT);
  });

  it("never lists A's customer or product to B", async () => {
    const f = await form(b);
    expect(JSON.stringify(f)).not.toContain("Zanzibar");
  });

  it("the orders table never shows A's order to B", async () => {
    const forA = (await client(a).call("list_orders", { limit: 5 })).result.structuredContent.orders as { customer: string; ordered_on: string }[];
    expect(forA[0]).toMatchObject({ customer: SECRET_CUSTOMER, ordered_on: "2099-01-01" });
    const forB = (await client(b).call("list_orders", { limit: 50 })).result.structuredContent.orders as { customer: string }[];
    expect(forB.map((o) => o.customer)).not.toContain(SECRET_CUSTOMER);
  });

  it("the chart's totals for B never include A's order", async () => {
    const sum = async (u: TestUser) =>
      ((await client(u).call("get_sales_summary", { by: "customer" })).result.structuredContent.rows as { key: string }[]).map((r) => r.key);
    expect(await sum(a)).toContain(SECRET_CUSTOMER);
    expect(await sum(b)).not.toContain(SECRET_CUSTOMER);
  });

  it("the form's Create order button (the create_order tool) cannot use A's customer or product from B", async () => {
    const f = await form(a);
    const customer = f.customers.find((c) => c.name === SECRET_CUSTOMER)!;
    const product = f.products.find((p) => p.name === SECRET_PRODUCT)!;
    const { result } = await client(b).call("create_order", { customer_id: customer.customer_id, ordered_on: "2026-01-01", items: [{ product_id: product.product_id, quantity: 1 }] });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toBe("Not found.");
    // And nothing was written to A's data.
    const orders = (await client(a).call("list_orders", { limit: 50 })).result.structuredContent.orders as { ordered_on: string }[];
    expect(orders.filter((o) => o.ordered_on === "2026-01-01")).toEqual([]);
  });

  it("creating an order through the form's tool lands only in the caller's company", async () => {
    const f = await form(b);
    const created = await client(b).call("create_order", {
      customer_id: f.customers[0]!.customer_id,
      ordered_on: "2026-02-03",
      items: [{ product_id: f.products[0]!.product_id, quantity: 2 }],
    });
    expect(created.result.isError).toBeFalsy();
    const seenByA = (await client(a).call("list_orders", { from_date: "2026-02-03", to_date: "2026-02-03", limit: 50 })).result.structuredContent.orders as { order_id: number }[];
    const seenByB = (await client(b).call("list_orders", { from_date: "2026-02-03", to_date: "2026-02-03", limit: 50 })).result.structuredContent.orders as { order_id: number }[];
    expect(seenByB.map((o) => o.order_id)).toContain(created.result.structuredContent.order_id);
    expect(seenByA.map((o) => o.order_id)).not.toContain(created.result.structuredContent.order_id);
  });

  it("show_order_form takes no input, so no company or user id can be passed", async () => {
    const { result } = await client(a).call("show_order_form", { company_id: b.orgId });
    expect(JSON.stringify(result ?? "")).not.toContain("Zanzibar");
    const reply = await client(a).call("show_order_form", { company_id: b.orgId });
    expect(reply.error ?? reply.result?.isError).toBeTruthy();
  });
});

// Row-level security is the last guard: with no WHERE clause, a screen's query still sees one company.
describe("row-level security under the screens' queries", () => {
  it("the order form's customer query, run with no company filter, returns only the caller's rows", async () => {
    const connector = (env as unknown as { CONNECTOR_DATABASE_URL: string }).CONNECTOR_DATABASE_URL;
    const rows = await forTenant(connector, b.orgId, async (db) => (await db.query("select name from customers")).rows);
    expect(rows.length).toBeGreaterThan(0);
    expect(JSON.stringify(rows)).not.toContain("Zanzibar");
  });
});
