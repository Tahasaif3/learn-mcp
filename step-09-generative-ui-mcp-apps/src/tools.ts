import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { TenantData } from "./router";
import {
  COLUMNS_SQL,
  COMPARISONS,
  COMPARISON_NAMES,
  CONSTRAINTS_SQL,
  LIST_ORDERS_SQL,
  QUESTIONS,
  QUESTION_NAMES,
  ROW_COUNTS_SQL,
  SCHEMA_TABLES,
  SUMMARY_BY,
  SUMMARY_SQL,
  type Row,
} from "./queries";
import { isAdmin, listMembers, type Caller } from "./tenant";
import { UI } from "./widgets";

const failure = (text: string) => ({ isError: true as const, content: [{ type: "text" as const, text }] });

const table = (rows: Row[]): string =>
  rows.length === 0
    ? "(no rows)"
    : [Object.keys(rows[0]!).join(" | "), ...rows.map((r) => Object.values(r).map(String).join(" | "))].join("\n");

/** Same message whether the row is missing or belongs to another company. */
const notFound = "Not found.";

/** Registers the tools for one verified caller. Called once per request, never at module level. */
export function registerTools(server: McpServer, caller: Caller, db: D1Database, data: TenantData): void {
  server.registerTool(
    "describe_schema",
    {
      title: "Describe the sales database",
      description:
        "Describe the sales database: its five tables (customers, categories, products, orders, order_items), their columns and types, their primary keys, foreign keys and checks, and how many rows your company has in each. Use it to explain how the data is organised or before answering a question about it. It does not return any sales data and cannot change anything.",
      inputSchema: z.strictObject({}),
      outputSchema: z.object({
        tables: z.array(
          z.object({
            name: z.string(),
            rows: z.number().int(),
            columns: z.array(z.object({ name: z.string(), type: z.string(), nullable: z.boolean() })),
            constraints: z.array(z.object({ kind: z.enum(["primary key", "foreign key", "unique", "check"]), definition: z.string() })),
          }),
        ),
        note: z.string(),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      const names = [...SCHEMA_TABLES];
      const [columns, constraints, counts] = await data.run(async (client) => [
        (await client.query(COLUMNS_SQL, [names])).rows,
        (await client.query(CONSTRAINTS_SQL, [names])).rows,
        (await client.query(ROW_COUNTS_SQL, [caller.orgId])).rows,
      ]);
      const kinds: Record<string, "primary key" | "foreign key" | "unique" | "check"> = {
        p: "primary key",
        f: "foreign key",
        u: "unique",
        c: "check",
      };
      const tables = names.map((name) => ({
        name,
        rows: Number(counts.find((c) => c.table_name === name)?.rows ?? 0),
        columns: columns
          .filter((c) => c.table_name === name)
          .map((c) => ({ name: c.column_name, type: c.data_type, nullable: c.nullable })),
        constraints: constraints
          .filter((c) => c.table_name === name)
          .map((c) => ({ kind: kinds[c.kind]!, definition: c.definition })),
      }));
      const text = tables
        .map(
          (t) =>
            `${t.name} (${t.rows} rows)\n  ${t.columns.map((c) => `${c.name} ${c.type}${c.nullable ? "" : " not null"}`).join(", ")}\n  ${t.constraints.map((c) => `${c.kind}: ${c.definition}`).join("\n  ")}`,
        )
        .join("\n\n");
      return {
        content: [{ type: "text", text }],
        structuredContent: {
          tables,
          note: "Every table has org_id, the company, as part of its key. Row-level security also filters every query to the signed-in company.",
        },
      };
    },
  );

  server.registerTool(
    "answer_business_question",
    {
      title: "Answer a business question",
      description:
        "Answer one of ten named sales questions from your company's data: monthly_revenue, top_products, best_customers, revenue_by_category, revenue_by_city, average_order_value, orders_per_month, repeat_customers, slowest_products or recent_orders. Pick the name that matches the user's question. Optionally limit to one calendar year and cap the rows. It runs a fixed, reviewed query, so it cannot answer a question outside this list; for those, say so. It does not change data. To see why the data is organised this way use describe_schema.",
      inputSchema: z.strictObject({
        question: z.enum(QUESTION_NAMES).describe("Which question to answer."),
        year: z.number().int().min(2000).max(2100).optional().describe("Only count orders in this calendar year."),
        limit: z.number().int().min(1).max(50).default(12).describe("Most rows to return, 1 to 50. Defaults to 12."),
      }),
      outputSchema: z.object({ question: z.string(), description: z.string(), rows: z.array(z.record(z.string(), z.unknown())) }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ question, year, limit }) => {
      const q = QUESTIONS[question];
      const rows = await data.run(
        async (client) => (await client.query(q.sql, [caller.orgId, year ?? null, limit])).rows,
      );
      return {
        content: [{ type: "text", text: `${q.description}\n${table(rows)}` }],
        structuredContent: { question, description: q.description, rows },
      };
    },
  );

  registerAppTool(
    server,
    "list_orders",
    {
      title: "List orders (paged)",
      description:
        "List your company's orders newest first, with optional filters for date range, customer_id and product_id. Returns one page (default 20, max 50) and a next_cursor so you can ask for the next page. Shows an orders table on screen, so use it whenever the user asks to see, list or browse orders. Prefer this over dumping every order into the chat.",
      inputSchema: z.strictObject({
        from_date: z.string().date().optional().describe("Include orders on or after this YYYY-MM-DD."),
        to_date: z.string().date().optional().describe("Include orders on or before this YYYY-MM-DD."),
        customer_id: z.number().int().positive().optional(),
        product_id: z.number().int().positive().optional(),
        cursor: z
          .string()
          .optional()
          .describe("Opaque cursor from a previous list_orders call (ordered_on|order_id)."),
        limit: z.number().int().min(1).max(50).default(20),
      }),
      outputSchema: z.object({
        orders: z.array(
          z.object({
            order_id: z.number(),
            ordered_on: z.string(),
            customer: z.string(),
            customer_id: z.number(),
            total: z.number(),
          }),
        ),
        next_cursor: z.string().nullable(),
        summary: z.string(),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: UI.ordersTable } },
    },
    async ({ from_date, to_date, customer_id, product_id, cursor, limit }) => {
      let cursorDate: string | null = null;
      let cursorId: number | null = null;
      if (cursor) {
        const [d, id] = cursor.split("|");
        if (!d || !id || Number.isNaN(Number(id))) return failure("Invalid cursor. Pass next_cursor exactly as returned.");
        cursorDate = d;
        cursorId = Number(id);
      }
      const rows = await data.run(async (client) => {
        const result = await client.query(LIST_ORDERS_SQL, [
          caller.orgId,
          from_date ?? null,
          to_date ?? null,
          customer_id ?? null,
          product_id ?? null,
          cursorDate,
          cursorId,
          limit,
        ]);
        return result.rows as {
          order_id: number;
          ordered_on: string;
          customer: string;
          customer_id: number;
          total: number;
        }[];
      });
      const last = rows[rows.length - 1];
      const next_cursor = rows.length === limit && last ? `${last.ordered_on}|${last.order_id}` : null;
      const pageTotal = rows.reduce((s, r) => s + Number(r.total), 0);
      const summary = `${rows.length} order(s) on this page, page revenue ${pageTotal.toFixed(2)}.${next_cursor ? " More pages available." : " End of list."}`;
      return {
        content: [{ type: "text", text: `${summary}\n${table(rows as unknown as Row[])}` }],
        structuredContent: { orders: rows, next_cursor, summary },
      };
    },
  );

  registerAppTool(
    server,
    "get_sales_summary",
    {
      title: "Sales summary",
      description:
        "Totals for your company grouped by month, product or customer. Optional from_date and to_date narrow the window. Shows a bar chart on screen, so use it whenever the user asks for a chart, graph, trend or overview of sales. Use this instead of pulling every order when the user wants a chart-sized overview.",
      inputSchema: z.strictObject({
        by: z.enum(SUMMARY_BY).describe("Group totals by month, product or customer."),
        from_date: z.string().date().optional(),
        to_date: z.string().date().optional(),
      }),
      outputSchema: z.object({
        by: z.string(),
        rows: z.array(z.record(z.string(), z.unknown())),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: UI.salesChart } },
    },
    async ({ by, from_date, to_date }) => {
      const rows = await data.run(
        async (client) => (await client.query(SUMMARY_SQL[by], [caller.orgId, from_date ?? null, to_date ?? null])).rows,
      );
      return {
        content: [{ type: "text", text: `Summary by ${by}\n${table(rows)}` }],
        structuredContent: { by, rows },
      };
    },
  );

  server.registerTool(
    "create_order",
    {
      title: "Create an order",
      description:
        "Create one order for your company: customer_id, ordered_on (YYYY-MM-DD), and one or more line items (product_id + quantity). unit_price is copied from products.list_price at insert time. Runs in a single transaction. Does not take a company id.",
      inputSchema: z.strictObject({
        customer_id: z.number().int().positive(),
        ordered_on: z.string().date(),
        items: z
          .array(
            z.object({
              product_id: z.number().int().positive(),
              quantity: z.number().int().positive(),
            }),
          )
          .min(1)
          .max(50),
      }),
      outputSchema: z.object({
        order_id: z.number().int(),
        ordered_on: z.string(),
        customer_id: z.number().int(),
        lines: z.number().int(),
        total: z.number(),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async ({ customer_id, ordered_on, items }) => {
      try {
        const created = await data.run(async (client) => {
          const customer = await client.query("select customer_id from customers where org_id = $1 and customer_id = $2", [
            caller.orgId,
            customer_id,
          ]);
          if (customer.rows.length === 0) throw new Error(notFound);

          const productIds = items.map((i) => i.product_id);
          const products = await client.query(
            "select product_id, list_price::float8 as list_price from products where org_id = $1 and product_id = any($2::int[])",
            [caller.orgId, productIds],
          );
          if (products.rows.length !== new Set(productIds).size) throw new Error(notFound);

          const priceById = new Map(products.rows.map((p) => [Number(p.product_id), Number(p.list_price)]));
          const next = await client.query(
            "select coalesce(max(order_id), 0) + 1 as order_id from orders where org_id = $1",
            [caller.orgId],
          );
          const orderId = Number(next.rows[0]!.order_id);

          await client.query(
            "insert into orders (org_id, order_id, customer_id, ordered_on) values ($1, $2, $3, $4::date)",
            [caller.orgId, orderId, customer_id, ordered_on],
          );

          let total = 0;
          for (const item of items) {
            const unit = priceById.get(item.product_id)!;
            total += unit * item.quantity;
            await client.query(
              "insert into order_items (org_id, order_id, product_id, quantity, unit_price) values ($1, $2, $3, $4, $5)",
              [caller.orgId, orderId, item.product_id, item.quantity, unit],
            );
          }

          return {
            order_id: orderId,
            ordered_on,
            customer_id,
            lines: items.length,
            total: Math.round(total * 100) / 100,
          };
        });
        return {
          content: [
            {
              type: "text",
              text: `Created order ${created.order_id} on ${created.ordered_on} with ${created.lines} line(s), total ${created.total}.`,
            },
          ],
          structuredContent: created,
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : "Could not create the order.";
        if (message === notFound) return failure(notFound);
        if (/violates|invalid|check/i.test(message)) return failure("Invalid order. Check customer, products and quantities.");
        return failure("Could not create the order. Try again with valid customer_id and product_ids.");
      }
    },
  );

  server.registerTool(
    "compare_designs",
    {
      title: "Compare the spreadsheet with the database",
      description:
        "Ask one question of the old flat spreadsheet (staging.flat_sales) and of the normalized tables, and report both answers and the anomaly the flat design causes. Use it when the user asks why the data was reorganised, why a customer had two cities, or why totals did not match. Choose customer_city (a customer with more than one city), total_revenue (a total that differs) or product_names (a list of products typed in one cell). It does not change data.",
      inputSchema: z.strictObject({
        question: z.enum(COMPARISON_NAMES).describe("customer_city, total_revenue or product_names."),
      }),
      outputSchema: z.object({
        question: z.string(),
        flat: z.array(z.record(z.string(), z.unknown())),
        normalized: z.array(z.record(z.string(), z.unknown())),
        anomaly: z.string(),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ question }) => {
      const c = COMPARISONS[question];
      const [flat, normalized] = await data.run(async (client) => [
        (await client.query(c.flat, [caller.orgId])).rows,
        (await client.query(c.normalized, [caller.orgId])).rows,
      ]);
      const anomaly = c.explain(flat, normalized);
      return {
        content: [
          {
            type: "text",
            text: `${c.description}\n\nSpreadsheet:\n${table(flat)}\n\nNormalized tables:\n${table(normalized)}\n\n${anomaly}`,
          },
        ],
        structuredContent: { question, flat, normalized, anomaly },
      };
    },
  );

  server.registerTool(
    "list_company_members",
    {
      title: "List company members",
      description:
        "List the people in your company: name, email and role. Only a company admin may use it. It takes no input, because the company is the one chosen when you connected, and it does not add, remove or change anyone.",
      inputSchema: z.strictObject({}),
      outputSchema: z.object({ members: z.array(z.object({ name: z.string(), email: z.string(), role: z.string() })) }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      if (!isAdmin(caller)) return failure("403 Forbidden: only a company admin can list members. Ask an admin of your company.");
      const members = await listMembers(db, caller.orgId);
      return {
        content: [{ type: "text", text: members.map((m) => `- ${m.name} <${m.email}> (${m.role})`).join("\n") }],
        structuredContent: { members },
      };
    },
  );
}
