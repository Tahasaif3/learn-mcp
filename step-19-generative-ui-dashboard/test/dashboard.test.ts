import { env } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withDb } from "../src/db";
import { removeCompanies, seedCompany } from "../src/seed";
import { client, signIn, type TestUser } from "./helpers";

// The dashboard tools (Step 19), against real Postgres and a real sign-in. Company A gets one customer, one product and one
// order in the year 2098 that exist nowhere else; company B starts as a copy of the demo data and has none of them.
// Every figure and every name a dashboard shows must belong to the caller's own company.

const bindings = env as unknown as { DATABASE_URL: string };
let a: TestUser;
let b: TestUser;
const companies: string[] = [];
const SECRET_CUSTOMER = "Zanzibar Dashboard Traders";
const SECRET_PRODUCT = "Zanzibar Dashboard Widget";
const WINDOW = { from_date: "2098-01-01", to_date: "2098-12-31" };

type Kpi = {
  period: { from: string; to: string };
  previous: { from: string; to: string };
  orders: { value: number; previous: number; change_pct: number | null };
  revenue: { value: number; previous: number; change_pct: number | null };
  avg_order_value: { value: number };
  breakdown: { by: string; rows: { key: string; revenue: number }[] } | null;
};

beforeAll(async () => {
  [a, b] = [await signIn(), await signIn()];
  companies.push(a.orgId, b.orgId);
  await withDb(bindings.DATABASE_URL, async (db) => {
    await seedCompany(db, a.orgId);
    await seedCompany(db, b.orgId);
    await db.query("begin");
    await db.query("select set_config('app.tenant_id', $1, true)", [a.orgId]);
    const id = async (sql: string) => (await db.query(sql, [a.orgId])).rows[0].id;
    const cust = await id("select coalesce(max(customer_id), 0) + 1 as id from customers where org_id = $1");
    const prod = await id("select coalesce(max(product_id), 0) + 1 as id from products where org_id = $1");
    const cat = await id("select min(category_id) as id from categories where org_id = $1");
    const ord = await id("select coalesce(max(order_id), 0) + 1 as id from orders where org_id = $1");
    await db.query("insert into customers (org_id, customer_id, name, email, city) values ($1, $2, $3, 'secret@zanzibar.example', 'Zanzibar')", [a.orgId, cust, SECRET_CUSTOMER]);
    await db.query("insert into products (org_id, product_id, name, category_id, list_price) values ($1, $2, $3, $4, 250)", [a.orgId, prod, SECRET_PRODUCT, cat]);
    await db.query("insert into orders (org_id, order_id, customer_id, ordered_on) values ($1, $2, $3, '2098-06-15')", [a.orgId, ord, cust]);
    await db.query("insert into order_items (org_id, order_id, product_id, quantity, unit_price) values ($1, $2, $3, 4, 250)", [a.orgId, ord, prod]);
    await db.query("commit");
  });
}, 240_000);

afterAll(async () => {
  await withDb(bindings.DATABASE_URL, (db) => removeCompanies(db, companies));
}, 120_000);

const kpi = async (u: TestUser, args: Record<string, unknown>) => (await client(u).call("get_kpi_summary", args)).result;

describe("get_kpi_summary", () => {
  it("shows the caller's own figures: one order of 4 x 250 in 2098", async () => {
    const r = await kpi(a, { ...WINDOW, breakdown: "customer" });
    const s = r.structuredContent as Kpi;
    expect(s.orders.value).toBe(1);
    expect(s.revenue.value).toBe(1000);
    expect(s.avg_order_value.value).toBe(1000);
    expect(s.revenue.previous).toBe(0);
    expect(s.revenue.change_pct).toBeNull(); // nothing earlier to compare with
    expect(s.breakdown!.rows[0]).toMatchObject({ key: SECRET_CUSTOMER, revenue: 1000 });
  });

  it("shows another company none of it: no revenue, and neither the customer nor the product name anywhere in the answer", async () => {
    for (const breakdown of ["customer", "product"]) {
      const r = await kpi(b, { ...WINDOW, breakdown });
      const s = r.structuredContent as Kpi;
      expect(s.revenue.value).toBe(0);
      expect(s.orders.value).toBe(0);
      expect(s.breakdown!.rows).toEqual([]);
      const text = JSON.stringify(r);
      expect(text).not.toContain("Zanzibar");
    }
  });

  it("names its product in a breakdown for the owner only", async () => {
    expect(JSON.stringify(await kpi(a, { ...WINDOW, breakdown: "product" }))).toContain(SECRET_PRODUCT);
  });

  it("answers a named period with the dates it means, and compares with the period before", async () => {
    const s = (await kpi(a, { period: "last_quarter" })).structuredContent as Kpi;
    expect(s.period.from < s.period.to).toBe(true);
    expect(s.previous.to < s.period.from).toBe(true);
  });

  it("refuses one date alone and a backwards window, with a message the model can act on", async () => {
    expect((await kpi(a, { from_date: "2098-01-01" })).isError).toBe(true);
    const back = await kpi(a, { from_date: "2098-12-31", to_date: "2098-01-01" });
    expect(back.isError).toBe(true);
  });

  it("rejects a company or user id in the input", async () => {
    const r = await client(a).call("get_kpi_summary", { period: "last_month", org_id: b.orgId });
    expect(r.result?.isError ?? r.error).toBeTruthy();
  });
});

describe("get_sales_forecast", () => {
  it("returns past months, forecast months after them, and says it is an estimate", async () => {
    const r = (await client(a).call("get_sales_forecast", { months: 3 })).result;
    const s = r.structuredContent as { rows: { key: string }[]; forecast: { key: string }[]; method: string };
    expect(s.rows.length).toBeGreaterThanOrEqual(6);
    expect(s.forecast).toHaveLength(3);
    expect(s.forecast[0]!.key > s.rows.at(-1)!.key).toBe(true);
    expect(s.method).toMatch(/estimate/i);
  });

  it("never uses another company's sales: A's 2098 order is not in B's history", async () => {
    const rb = (await client(b).call("get_sales_forecast", { months: 2 })).result;
    expect(JSON.stringify(rb)).not.toContain("2098");
    const ra = (await client(a).call("get_sales_forecast", { months: 2 })).result;
    expect(JSON.stringify(ra)).not.toContain("2098"); // a month in the future is not history either
  });

  it("opens the sales chart, which the forecast shares with get_sales_summary", async () => {
    const { result } = await client(a).rpc("tools/list");
    const meta = (n: string) => (result.tools as { name: string; _meta?: { ui?: { resourceUri?: string } } }[]).find((t) => t.name === n)?._meta?.ui?.resourceUri;
    expect(meta("get_sales_forecast")).toBe("ui://stockroom/sales-chart.html");
    expect(meta("get_kpi_summary")).toBe("ui://stockroom/kpi-dashboard.html");
  });
});
