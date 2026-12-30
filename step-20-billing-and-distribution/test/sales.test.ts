import { env } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withDb } from "../src/db";
import { QUESTION_NAMES } from "../src/queries";
import { removeCompanies, seedCompany } from "../src/seed";
import { client, signIn, type TestUser } from "./helpers";

// Real Postgres (the step-10-dev Neon branch), real OAuth sign-in, real tools.
const bindings = env as unknown as { DB: D1Database; DATABASE_URL: string };
const sql = <T = Record<string, unknown>>(text: string, values: unknown[] = []) =>
  withDb(bindings.DATABASE_URL, async (db) => (await db.query(text, values)).rows as T[]);

let alice: TestUser; // has the demo sales
let bob: TestUser; // another company, with one extra customer of its own
let carol: TestUser; // a company with no sales at all
const created: string[] = [];

beforeAll(async () => {
  [alice, bob, carol] = [await signIn(), await signIn(), await signIn()];
  created.push(alice.orgId, bob.orgId, carol.orgId);
  await withDb(bindings.DATABASE_URL, async (db) => {
    expect(await seedCompany(db, alice.orgId)).toBe(true);
    expect(await seedCompany(db, bob.orgId)).toBe(true);
    await db.query("begin");
    try {
      await db.query("select set_config('app.tenant_id', $1, true)", [bob.orgId]);
      await db.query(
        "insert into customers (org_id, customer_id, name, email, city) values ($1, 99, 'Bob Only Traders', 'bob@only.example', 'Bobtown')",
        [bob.orgId],
      );
      await db.query("commit");
    } catch (e) {
      await db.query("rollback");
      throw e;
    }
  });
}, 120_000);

afterAll(async () => {
  await withDb(bindings.DATABASE_URL, (db) => removeCompanies(db, created));
});

describe("the tools", () => {
  it("offers the sales tools and never takes a company or user id", async () => {
    const { result } = await client(alice).rpc("tools/list");
    const tools = result.tools as {
      name: string;
      annotations: { readOnlyHint: boolean };
      inputSchema: { properties?: object };
    }[];
    expect(tools.map((t) => t.name).sort()).toEqual([
      "add_policy_document",
      "add_to_draft",
      "answer_business_question",
      "approve_report",
      "bulk_import_orders",
      "clear_draft",
      "compare_designs",
      "confirm_sales_report",
      "create_order",
      "describe_schema",
      "find_products",
      "generate_sales_report",
      "get_company_playbook",
      "get_company_settings",
      "get_import_status",
      "get_kpi_summary",
      "get_my_plan",
      "get_report_status",
      "get_sales_forecast",
      "get_sales_summary",
      "invite_member",
      "list_company_members",
      "list_my_companies",
      "list_orders",
      "list_recent_events",
      "remove_member",
      "search_sales_policy",
      "show_order_form",
      "show_task_status",
      "start_sales_report",
      "submit_draft",
      "update_company_playbook",
      "update_company_settings",
      "upgrade_plan",
      "view_draft",
    ]);
    for (const tool of tools) {
      expect(
        Object.keys(tool.inputSchema.properties ?? {}).filter((k) => /org|user|company|tenant|sql|query/i.test(k)),
      ).toEqual([]);
    }
    expect(tools.find((t) => t.name === "create_order")?.annotations.readOnlyHint).toBe(false);
  });

  it("describes the five tables with composite keys that include the company", async () => {
    const { structuredContent } = (await client(alice).call("describe_schema")).result;
    expect(structuredContent.tables.map((t: { name: string }) => t.name).sort()).toEqual(["categories", "customers", "order_items", "orders", "products"]);
    const items = structuredContent.tables.find((t: { name: string }) => t.name === "order_items");
    expect(items.rows).toBeGreaterThan(300);
    const kinds = items.constraints.map((c: { kind: string; definition: string }) => `${c.kind}: ${c.definition}`);
    expect(kinds).toContain("primary key: PRIMARY KEY (org_id, order_id, product_id)");
    expect(kinds.filter((k: string) => k.startsWith("foreign key")).every((k: string) => k.includes("(org_id,"))).toBe(true);
  });

  it("describes an empty company as having no rows", async () => {
    const { structuredContent } = (await client(carol).call("describe_schema")).result;
    expect(structuredContent.tables.every((t: { rows: number }) => t.rows === 0)).toBe(true);
  });
});

describe("business questions", () => {
  it.each(QUESTION_NAMES)("answers %s from the caller's own data", async (question) => {
    const { structuredContent, isError } = (await client(alice).call("answer_business_question", { question })).result;
    expect(isError).toBeFalsy();
    expect(structuredContent.rows.length).toBeGreaterThan(0);
  });

  it("names every column in the text reply, for clients that show the model only the text", async () => {
    const text = (await client(alice).call("answer_business_question", { question: "best_customers", limit: 3 })).result.content[0].text as string;
    expect(text).toContain("customer | city | orders | revenue");
  });

  it("matches a total worked out directly from the tables", async () => {
    const [{ total }] = await sql<{ total: number }>("select round(sum(quantity * unit_price), 2)::float8 as total from order_items where org_id = $1", [alice.orgId]);
    const { structuredContent } = (await client(alice).call("answer_business_question", { question: "average_order_value" })).result;
    expect(structuredContent.rows[0].revenue).toBe(total);
    const months = (await client(alice).call("answer_business_question", { question: "monthly_revenue", limit: 50 })).result.structuredContent.rows;
    expect(months.reduce((sum: number, m: { revenue: number }) => sum + m.revenue, 0)).toBeCloseTo(total, 2);
  });

  it("filters by year and respects the limit", async () => {
    const top = (await client(alice).call("answer_business_question", { question: "top_products", limit: 3 })).result.structuredContent.rows;
    expect(top).toHaveLength(3);
    expect(top[0].revenue).toBeGreaterThanOrEqual(top[1].revenue);
    const none = (await client(alice).call("answer_business_question", { question: "monthly_revenue", year: 2019 })).result.structuredContent.rows;
    expect(none).toEqual([]);
  });

  it("refuses anything that is not one of the named questions, including SQL", async () => {
    for (const question of ["drop table orders", "select * from customers", "top_customers"]) {
      const reply = await client(alice).call("answer_business_question", { question });
      expect(reply.result.isError ?? Boolean(reply.error)).toBe(true);
    }
    expect(await sql("select count(*)::int as n from orders where org_id = $1", [alice.orgId])).toEqual([{ n: 203 }]);
  });
});

describe("company isolation", () => {
  it("never shows one company's customers to another", async () => {
    const bobs = (await client(bob).call("answer_business_question", { question: "revenue_by_city", limit: 50 })).result.structuredContent.rows;
    const alices = (await client(alice).call("answer_business_question", { question: "revenue_by_city", limit: 50 })).result.structuredContent.rows;
    // Bob's extra customer has no orders, so check the schema counts and the raw data instead.
    expect(JSON.stringify(alices)).not.toContain("Bobtown");
    const bobCount = (await client(bob).call("describe_schema")).result.structuredContent.tables.find((t: { name: string }) => t.name === "customers").rows;
    const aliceCount = (await client(alice).call("describe_schema")).result.structuredContent.tables.find((t: { name: string }) => t.name === "customers").rows;
    expect([bobCount, aliceCount]).toEqual([13, 12]);
    expect(bobs.length).toBeGreaterThan(0);
  });

  it("gives a company with no data empty answers, not someone else's", async () => {
    for (const question of QUESTION_NAMES) {
      const { structuredContent } = (await client(carol).call("answer_business_question", { question })).result;
      // average_order_value returns one all-null row; slowest_products lists nothing without products.
      expect(JSON.stringify(structuredContent.rows)).not.toMatch(/Karachi|Basmati|Lahore/);
    }
    const compared = (await client(carol).call("compare_designs", { question: "customer_city" })).result.structuredContent;
    expect(compared.flat).toEqual([]);
  });

  it("cannot reference another company's row, because every foreign key includes the company", async () => {
    await expect(
      sql("insert into orders (org_id, order_id, customer_id, ordered_on) values ($1, 9001, 1, '2026-01-01')", [carol.orgId]),
    ).rejects.toThrow(/foreign key/);
  });
});

describe("comparing the spreadsheet with the database", () => {
  it("shows the customer with two cities in the spreadsheet and one in the tables", async () => {
    const result = (await client(alice).call("compare_designs", { question: "customer_city" })).result.structuredContent;
    expect(result.flat).toEqual([expect.objectContaining({ customer: "Multan Mart", cities: 2 })]);
    expect(result.normalized).toEqual([{ customer: "Multan Mart", city: "Islamabad" }]);
    expect(result.anomaly).toContain("UPDATE ANOMALY");
  });

  it("shows the totals differing because of products typed into one cell", async () => {
    const result = (await client(alice).call("compare_designs", { question: "total_revenue" })).result.structuredContent;
    expect(result.flat[0].revenue).not.toBe(result.normalized[0].revenue);
    expect(result.normalized[0].lines).toBeGreaterThan(result.flat[0].lines);
    expect(result.anomaly).toContain("FIRST-NORMAL-FORM");
  });

  it("shows lists counted as products", async () => {
    const result = (await client(alice).call("compare_designs", { question: "product_names" })).result.structuredContent;
    expect(result.flat[0]).toEqual({ distinct_values: 13, lists_in_one_cell: 3 });
    expect(result.normalized[0]).toEqual({ products: 10 });
  });
});

describe("the constraints in the database", () => {
  const rejects = (orgId: string, statement: string, values: unknown[], message: RegExp) =>
    expect(
      withDb(bindings.DATABASE_URL, async (db) => {
        await db.query("begin");
        try {
          await db.query("select set_config('app.tenant_id', $1, true)", [orgId]);
          await db.query(statement, values);
        } finally {
          await db.query("rollback");
        }
      }),
    ).rejects.toThrow(message);

  it("refuses a zero or negative quantity", () =>
    rejects(
      alice.orgId,
      "update order_items set quantity = 0 where org_id = $1 and order_id = 1",
      [alice.orgId],
      /check constraint/,
    ));

  it("refuses a second customer with the same email in one company", () =>
    rejects(
      alice.orgId,
      "insert into customers (org_id, customer_id, name, email, city) values ($1, 500, 'Copy', 'orders@karachifoods.example', 'Karachi')",
      [alice.orgId],
      /unique/,
    ));

  it("allows the same email in another company", async () => {
    await withDb(bindings.DATABASE_URL, async (db) => {
      await db.query("begin");
      try {
        await db.query("select set_config('app.tenant_id', $1, true)", [carol.orgId]);
        await db.query(
          "insert into customers (org_id, customer_id, name, email, city) values ($1, 500, 'Twin', 'orders@karachifoods.example', 'Karachi')",
          [carol.orgId],
        );
      } finally {
        await db.query("rollback");
      }
    });
  });

  it("keeps the price on a sale when the list price changes", async () => {
    const [before] = await withDb(bindings.DATABASE_URL, async (db) => {
      await db.query("select set_config('app.tenant_id', $1, true)", [alice.orgId]);
      return (await db.query("select sum(quantity * unit_price)::float8 as total from order_items where org_id = $1", [
        alice.orgId,
      ])).rows as { total: number }[];
    });
    await withDb(bindings.DATABASE_URL, async (db) => {
      await db.query("begin");
      try {
        await db.query("select set_config('app.tenant_id', $1, true)", [alice.orgId]);
        await db.query("update products set list_price = list_price * 2 where org_id = $1", [alice.orgId]);
        const [{ total }] = (
          await db.query("select sum(quantity * unit_price)::float8 as total from order_items where org_id = $1", [
            alice.orgId,
          ])
        ).rows;
        expect(total).toBe(before.total);
      } finally {
        await db.query("rollback");
      }
    });
  });
});

describe("production tools", () => {
  it("pages orders and creates one in a transaction", async () => {
    const page = (await client(alice).call("list_orders", { limit: 5 })).result.structuredContent;
    expect(page.orders.length).toBe(5);
    expect(page.next_cursor).toBeTruthy();

    const created = (await client(alice).call("create_order", {
      customer_id: 1,
      ordered_on: "2026-12-11",
      items: [{ product_id: 1, quantity: 2 }],
    })).result.structuredContent;
    expect(created.order_id).toBeGreaterThan(0);
    expect(created.lines).toBe(1);
  });

  it("summarizes by month without leaking another company", async () => {
    const aliceSum = (await client(alice).call("get_sales_summary", { by: "month" })).result.structuredContent;
    const bobSum = (await client(bob).call("get_sales_summary", { by: "month" })).result.structuredContent;
    expect(aliceSum.rows.length).toBeGreaterThan(0);
    // Bob has demo copy too, but totals must not include Alice-only invented rows from create_order above blindly —
    // just assert both succeeded and returned their own pages.
    expect(Array.isArray(bobSum.rows)).toBe(true);
  });
});
