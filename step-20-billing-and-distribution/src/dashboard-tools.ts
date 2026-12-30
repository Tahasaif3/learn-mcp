import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { PERIODS, changePct, forecastRevenue, resolvePeriod, resolveRange, type Window } from "./dashboard";
import { SUMMARY_SQL } from "./queries";
import type { TenantData } from "./router";
import type { Caller } from "./tenant";
import { UI } from "./widgets";

// The two tools that were missing for an intent-driven dashboard (Step 19). Both only read, and both take the company from the
// verified caller and nowhere else: there is no company, user or tenant field in any input, so a model cannot ask for
// another company's figures. Each one names, in its description, the screen it opens and when NOT to use it, because the
// description is what the model reads when it decides which screen to show.

const failure = (text: string) => ({ isError: true as const, content: [{ type: "text" as const, text }] });
const money = (n: number) => n.toLocaleString("en", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const metric = z.object({ value: z.number(), previous: z.number(), change_pct: z.number().nullable() });
const windowSchema = z.object({ label: z.string(), from: z.string(), to: z.string() });

const TOTALS_SQL = `select count(distinct o.order_id)::int as orders,
                           coalesce(round(sum(oi.quantity * oi.unit_price), 2), 0)::float8 as revenue
                    from orders o
                    left join order_items oi on oi.org_id = o.org_id and oi.order_id = o.order_id
                    where o.org_id = $1 and o.ordered_on >= $2::date and o.ordered_on <= $3::date`;

type Totals = { orders: number; revenue: number };
type Group = { key: string; revenue: number };

export function registerDashboardTools(server: McpServer, caller: Caller, data: TenantData, now: () => Date = () => new Date()): void {
  registerAppTool(
    server,
    "get_kpi_summary",
    {
      title: "Key figures (KPI cards)",
      description:
        "The default screen for 'how did we do', 'how are sales' and 'up or down': call this first for any question about how sales are going. Headline figures for one period of your company: revenue, number of orders and average order value, each with its change in percent against the period before, as three KPI cards on screen. " +
        "Use it for questions like 'how did we do last quarter / this month / this year', 'are sales up or down', 'give me the numbers', 'how are we against last year', 'which products are growing' or 'which customers are buying less'. " +
        "Prefer it over answer_business_question whenever the question compares one period with another. " +
        "period is one of this_month, last_month, this_quarter, last_quarter, this_year, last_year (default last_quarter), or give from_date and to_date together for your own dates. " +
        "Set breakdown to product or customer to add a table of the top ten with their change, for 'which products are growing' or 'which customers are shrinking'. " +
        "Do NOT use it for a chart over time (use get_sales_summary), a list of single orders (list_orders), a forecast (get_sales_forecast) or a policy question (search_sales_policy).",
      inputSchema: z.strictObject({
        period: z.enum(PERIODS).default("last_quarter").describe("A named calendar period. Ignored when from_date and to_date are both given."),
        from_date: z.string().date().optional().describe("Start of your own window, YYYY-MM-DD. Give it together with to_date."),
        to_date: z.string().date().optional().describe("End of your own window, YYYY-MM-DD, on or after from_date."),
        breakdown: z.enum(["product", "customer"]).optional().describe("Also show the top ten products or customers with their change since the period before."),
      }),
      outputSchema: z.object({
        period: windowSchema,
        previous: windowSchema,
        orders: metric,
        revenue: metric,
        avg_order_value: metric,
        breakdown: z
          .object({
            by: z.enum(["product", "customer"]),
            rows: z.array(z.object({ key: z.string(), revenue: z.number(), previous: z.number(), change_pct: z.number().nullable() })),
          })
          .nullable(),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: UI.kpiDashboard } },
    },
    async ({ period, from_date, to_date, breakdown }) => {
      if (Boolean(from_date) !== Boolean(to_date)) return failure("Give from_date and to_date together, or neither and use period.");
      if (from_date && to_date && from_date > to_date) return failure("from_date must be on or before to_date.");
      const { period: cur, previous: prev } =
        from_date && to_date ? resolveRange(from_date, to_date) : resolvePeriod(period, now());

      const result = await data.run(async (client) => {
        const one = async (w: Window) => ((await client.query(TOTALS_SQL, [caller.orgId, w.from, w.to])).rows[0] ?? { orders: 0, revenue: 0 }) as Totals;
        const groups = async (w: Window) =>
          breakdown ? ((await client.query(SUMMARY_SQL[breakdown], [caller.orgId, w.from, w.to])).rows as Group[]) : [];
        return { a: await one(cur), b: await one(prev), ga: await groups(cur), gb: await groups(prev) };
      });

      const avg = (t: Totals) => (t.orders ? Math.round((t.revenue / t.orders) * 100) / 100 : 0);
      const m = (now_: number, before: number) => ({ value: now_, previous: before, change_pct: changePct(now_, before) });
      const before = new Map(result.gb.map((g) => [g.key, Number(g.revenue)]));
      const rows = result.ga.slice(0, 10).map((g) => ({
        key: g.key,
        revenue: Number(g.revenue),
        previous: before.get(g.key) ?? 0,
        change_pct: changePct(Number(g.revenue), before.get(g.key) ?? 0),
      }));
      const structured = {
        period: cur,
        previous: prev,
        orders: m(result.a.orders, result.b.orders),
        revenue: m(result.a.revenue, result.b.revenue),
        avg_order_value: m(avg(result.a), avg(result.b)),
        breakdown: breakdown ? { by: breakdown, rows } : null,
      };
      const pct = (c: number | null) => (c === null ? "no earlier data" : `${c > 0 ? "+" : ""}${c}%`);
      const text =
        `${cur.label} (${cur.from} to ${cur.to}): revenue ${money(structured.revenue.value)} (${pct(structured.revenue.change_pct)}), ` +
        `${structured.orders.value} orders (${pct(structured.orders.change_pct)}), average order ${money(structured.avg_order_value.value)} ` +
        `(${pct(structured.avg_order_value.change_pct)}), against ${prev.label.toLowerCase()} (${prev.from} to ${prev.to}).`;
      return { content: [{ type: "text" as const, text }], structuredContent: structured };
    },
  );

  registerAppTool(
    server,
    "get_sales_forecast",
    {
      title: "Sales forecast",
      description:
        "A forecast of your company's monthly revenue for the next 1 to 6 months (default 3), drawn as the bar chart of past months with the forecast months added as dashed bars. " +
        "Use it for 'forecast', 'projection', 'where are sales heading', 'what will next quarter look like'. " +
        "It is a straight-line trend through the last 12 full months, always labelled as an estimate, and it says it cannot forecast when there are fewer than 6 full months of sales. " +
        "Do NOT use it for what has already happened (use get_kpi_summary or get_sales_summary), and never present its numbers as results or targets.",
      inputSchema: z.strictObject({
        months: z.number().int().min(1).max(6).default(3).describe("How many months ahead, 1 to 6. A quarter is 3."),
      }),
      outputSchema: z.object({
        by: z.literal("month"),
        rows: z.array(z.object({ key: z.string(), revenue: z.number() })),
        forecast: z.array(z.object({ key: z.string(), revenue: z.number() })),
        method: z.string(),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: UI.salesChart } },
    },
    async ({ months }) => {
      const monthly = await data.run(
        async (client) => (await client.query(SUMMARY_SQL.month, [caller.orgId, null, null])).rows as { key: string; revenue: number }[],
      );
      const history = monthly.map((r) => ({ key: r.key, revenue: Number(r.revenue) }));
      const result = forecastRevenue(history, months, now().toISOString().slice(0, 7));
      if ("abstain" in result) return failure(`No forecast: ${result.abstain} Show past results with get_sales_summary instead.`);
      const list = result.forecast.map((f) => `${f.key} ${money(f.revenue)}`).join(", ");
      return {
        content: [{ type: "text" as const, text: `Forecast (an estimate, not a result): ${list}. ${result.method}` }],
        structuredContent: { by: "month" as const, rows: result.rows, forecast: result.forecast, method: result.method },
      };
    },
  );
}
