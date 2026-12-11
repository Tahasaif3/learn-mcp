import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { withDb } from "./db";
import {
  COLUMNS_SQL,
  COMPARISONS,
  COMPARISON_NAMES,
  CONSTRAINTS_SQL,
  QUESTIONS,
  QUESTION_NAMES,
  ROW_COUNTS_SQL,
  SCHEMA_TABLES,
  type Row,
} from "./queries";
import { isAdmin, listMembers, type Caller } from "./tenant";

// Tool names, descriptions and schemas are written for the model: it picks a tool from
// these alone. Every tool here is read-only and runs fixed SQL from queries.ts. The
// company comes from the verified token (the caller), never from tool input.

const failure = (text: string) => ({ isError: true as const, content: [{ type: "text" as const, text }] });

// The text reply names every column. Some clients show the model only this text, and a
// row of bare numbers leaves it guessing which one is the count and which the revenue.
const table = (rows: Row[]): string =>
  rows.length === 0
    ? "(no rows)"
    : [Object.keys(rows[0]!).join(" | "), ...rows.map((r) => Object.values(r).map(String).join(" | "))].join("\n");

/** Registers the tools for one verified caller. Called once per request, never at module level. */
export function registerTools(server: McpServer, caller: Caller, db: D1Database, databaseUrl: string): void {
  server.registerTool(
    "describe_schema",
    {
      title: "Describe the sales database",
      description:
        "Describe the sales database: its five tables (customers, categories, products, orders, order_items), their columns and types, their primary keys, foreign keys and checks, and how many rows your company has in each. Use it to explain how the data is organised or before answering a question about it. It does not return any sales data and cannot change anything.",
      inputSchema: z.object({}),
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
      const [columns, constraints, counts] = await withDb(databaseUrl, async (client) => [
        (await client.query(COLUMNS_SQL, [names])).rows,
        (await client.query(CONSTRAINTS_SQL, [names])).rows,
        (await client.query(ROW_COUNTS_SQL, [caller.orgId])).rows,
      ]);
      const kinds: Record<string, "primary key" | "foreign key" | "unique" | "check"> = { p: "primary key", f: "foreign key", u: "unique", c: "check" };
      const tables = names.map((name) => ({
        name,
        rows: Number(counts.find((c) => c.table_name === name)?.rows ?? 0),
        columns: columns.filter((c) => c.table_name === name).map((c) => ({ name: c.column_name, type: c.data_type, nullable: c.nullable })),
        constraints: constraints.filter((c) => c.table_name === name).map((c) => ({ kind: kinds[c.kind]!, definition: c.definition })),
      }));
      const text = tables
        .map((t) => `${t.name} (${t.rows} rows)\n  ${t.columns.map((c) => `${c.name} ${c.type}${c.nullable ? "" : " not null"}`).join(", ")}\n  ${t.constraints.map((c) => `${c.kind}: ${c.definition}`).join("\n  ")}`)
        .join("\n\n");
      return {
        content: [{ type: "text", text }],
        structuredContent: {
          tables,
          note: "Every table has org_id, the company, as part of its key, and every foreign key includes it, so a row can only point at a row of the same company. order_items.unit_price is a copy kept on purpose: the price at the time of sale.",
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
      inputSchema: z.object({
        question: z.enum(QUESTION_NAMES).describe("Which question to answer. monthly_revenue: revenue per month. top_products: products by revenue. best_customers: customers by spend. revenue_by_category: revenue per category. revenue_by_city: revenue per customer city. average_order_value: order count, revenue and average order. orders_per_month: order count per month. repeat_customers: customers with more than one order. slowest_products: products with the fewest units sold. recent_orders: the newest orders."),
        year: z.number().int().min(2000).max(2100).optional().describe("Only count orders placed in this calendar year, for example 2026. Leave out for all years."),
        limit: z.number().int().min(1).max(50).default(12).describe("Most rows to return, 1 to 50. Defaults to 12, enough for every month of a year."),
      }),
      outputSchema: z.object({ question: z.string(), description: z.string(), rows: z.array(z.record(z.string(), z.unknown())) }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ question, year, limit }) => {
      const q = QUESTIONS[question];
      const rows = await withDb(databaseUrl, async (client) => (await client.query(q.sql, [caller.orgId, year ?? null, limit])).rows);
      return {
        content: [{ type: "text", text: `${q.description}\n${table(rows)}` }],
        structuredContent: { question, description: q.description, rows },
      };
    },
  );

  server.registerTool(
    "compare_designs",
    {
      title: "Compare the spreadsheet with the database",
      description:
        "Ask one question of the old flat spreadsheet (staging.flat_sales) and of the normalized tables, and report both answers and the anomaly the flat design causes. Use it when the user asks why the data was reorganised, why a customer had two cities, or why totals did not match. Choose customer_city (a customer with more than one city), total_revenue (a total that differs) or product_names (a list of products typed in one cell). It does not change data.",
      inputSchema: z.object({
        question: z.enum(COMPARISON_NAMES).describe("customer_city: one customer, several cities. total_revenue: the two totals. product_names: how many products there really are."),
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
      const [flat, normalized] = await withDb(databaseUrl, async (client) => [
        (await client.query(c.flat, [caller.orgId])).rows,
        (await client.query(c.normalized, [caller.orgId])).rows,
      ]);
      const anomaly = c.explain(flat, normalized);
      return {
        content: [{ type: "text", text: `${c.description}\n\nSpreadsheet:\n${table(flat)}\n\nNormalized tables:\n${table(normalized)}\n\n${anomaly}` }],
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
      inputSchema: z.object({}),
      outputSchema: z.object({ members: z.array(z.object({ name: z.string(), email: z.string(), role: z.string() })) }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      // The role was read from the database for this request, not taken from the token.
      if (!isAdmin(caller)) return failure("403 Forbidden: only a company admin can list members. Ask an admin of your company.");
      const members = await listMembers(db, caller.orgId);
      return {
        content: [{ type: "text", text: members.map((m) => `- ${m.name} <${m.email}> (${m.role})`).join("\n") }],
        structuredContent: { members },
      };
    },
  );
}
