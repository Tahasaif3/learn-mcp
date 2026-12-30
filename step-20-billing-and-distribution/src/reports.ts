import type { McpServer } from "@modelcontextprotocol/server";
import { planStillCovers } from "./plan-guard";
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";
import { z } from "zod";
import { NOT_FOUND } from "./orders";
import { dataFor, routeFor, type RouterEnv, type TenantData } from "./router";
import { findRole, isAdmin, makeEnvelope, parseEnvelope, type Caller, type TenantEnvelope } from "./tenant";
import { withSpan } from "./observe";
import { describeError } from "./redact";

// The year-end sales report, as a durable job.
//   start_sales_report   (a tool)      records the run, creates the Workflow instance, answers at once with a run id
//   SalesReportWorkflow  (this class)  reads a year of orders page by page, adds them up, saves the report,
//                                      WAITS for an admin's approval, re-checks who may publish, then publishes
//   get_report_status    (a tool)      shows the current step, any error and a short summary
//   approve_report       (a tool)      sends the approval event to the run (admins only)
// Each step.do is saved when it finishes, so a crash or a redeploy resumes at the first unfinished step, and a
// failed step is retried. So every step must give the same result, and leave the same rows, if it runs twice.

export const APPROVAL_EVENT = "report-approval";
export const APPROVAL_TIMEOUT = "3 days";
export const CONFIRM_EVENT = "report-confirmation";
export const CONFIRM_TIMEOUT = "1 hour";
export const PAGE_SIZE = 500; // orders per page: a step's saved result must stay small
export const MAX_PAGES = 100; // 50,000 orders; a bigger year is reported as cut short instead of running forever
const RETRIES = { limit: 3, delay: "5 seconds", backoff: "exponential" } as const;

export type ReportParams = { envelope: TenantEnvelope; reportId: string; year: number | null; years?: number };
export type ConfirmPayload = { userId: string; answer: string; requestId: string };
export type ApprovalPayload = { approverId: string; requestId: string };

type Row = { month: string; product_id: number; customer_id: number; amount: number };
type Page = { rows: Row[]; orders: number; lastOrderId: number };
export type Summary = {
  year: number;
  years: number;
  orders: number;
  revenue: number;
  truncated: boolean;
  by_month: { month: string; revenue: number }[];
  top_products: { product_id: number; name: string; revenue: number }[];
  top_customers: { customer_id: number; name: string; revenue: number }[];
};

const round2 = (n: number) => Math.round(n * 100) / 100;
const top = <K extends number>(m: Map<K, number>, n: number) => [...m.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0]).slice(0, n);

/** Adds up the pages. Pure: the same pages always give the same summary. */
export function summarize(year: number, pages: Page[], truncated: boolean): Omit<Summary, "years" | "top_products" | "top_customers"> & { products: Map<number, number>; customers: Map<number, number> } {
  const months = new Map<string, number>();
  const products = new Map<number, number>();
  const customers = new Map<number, number>();
  let orders = 0;
  let revenue = 0;
  for (const page of pages) {
    orders += page.orders;
    for (const r of page.rows) {
      revenue += r.amount;
      months.set(r.month, (months.get(r.month) ?? 0) + r.amount);
      products.set(r.product_id, (products.get(r.product_id) ?? 0) + r.amount);
      customers.set(r.customer_id, (customers.get(r.customer_id) ?? 0) + r.amount);
    }
  }
  return {
    year,
    orders,
    revenue: round2(revenue),
    truncated,
    by_month: [...months.entries()].sort().map(([month, v]) => ({ month, revenue: round2(v) })),
    products,
    customers,
  };
}

const PAGE_SQL = `
  with page as (
    select order_id, customer_id, ordered_on from orders
     where org_id = $1 and order_id > $2 and ordered_on >= make_date($3::int - $5::int + 1, 1, 1) and ordered_on < make_date($3::int + 1, 1, 1)
     order by order_id limit $4
  )
  select to_char(p.ordered_on, 'YYYY-MM') as month, i.product_id, p.customer_id,
         sum(i.quantity * i.unit_price)::float8 as amount
    from page p join order_items i on i.org_id = $1 and i.order_id = p.order_id
   group by 1, 2, 3 order by 1, 2, 3`;
const PAGE_EDGE_SQL = `
  with page as (
    select order_id from orders
     where org_id = $1 and order_id > $2 and ordered_on >= make_date($3::int - $5::int + 1, 1, 1) and ordered_on < make_date($3::int + 1, 1, 1)
     order by order_id limit $4
  )
  select count(*)::int as orders, coalesce(max(order_id), $2)::int as last_order_id from page`;

export class SalesReportWorkflow extends WorkflowEntrypoint<Env, ReportParams> {
  /** Every step reaches the company's database through the tenant router, with row-level security. */
  private async data(orgId: string): Promise<TenantData> {
    const env = this.env as unknown as RouterEnv;
    return dataFor(env, orgId, await routeFor(env, orgId));
  }

  async run(event: WorkflowEvent<ReportParams>, step: WorkflowStep) {
    const { envelope, reportId } = event.payload;
    const years = event.payload.years ?? 1;
    const { orgId, userId } = parseEnvelope(event.payload.envelope);
    const progress = async (text: string) => {
      const data = await this.data(orgId);
      await data.run((db) => db.query("update reports set current_step = $3, updated_at = now() where org_id = $1 and report_id = $2 and status = 'running'", [orgId, reportId, text]));
    };

    try {
      // 1. Which year. Reads only, so running it twice changes nothing.
      const year = await step.do("find-year", { retries: RETRIES, timeout: "1 minute" }, async () => {
        if (event.payload.year) return event.payload.year;
        const data = await this.data(orgId);
        const r = await data.run(async (db) => (await db.query("select max(extract(year from ordered_on))::int as y from orders where org_id = $1", [orgId])).rows[0]);
        return (r?.y as number | null) ?? new Date().getUTCFullYear();
      });

      // 1b. A report over more than a year can be big, so its starter confirms the size first. The run sleeps here
      //     (no CPU) until the answer arrives through tasks/update, or an hour passes.
      if (years > 1) {
        const size = await step.do("count-orders", { retries: RETRIES, timeout: "1 minute" }, async () => {
          const data = await this.data(orgId);
          return data.run(async (db) => Number((await db.query("select count(*)::int as n from orders where org_id = $1 and ordered_on >= make_date($2::int - $3::int + 1, 1, 1) and ordered_on < make_date($2::int + 1, 1, 1)", [orgId, year, years])).rows[0]!.n));
        });
        await step.do("ask-confirmation", { retries: RETRIES }, async () => {
          const data = await this.data(orgId);
          await data.run((db) => db.query("update reports set status = 'awaiting_confirmation', order_count = $3, report_year = $4, current_step = 'waiting for the person who started it to confirm', updated_at = now() where org_id = $1 and report_id = $2 and status = 'running'", [orgId, reportId, size, year]));
        });
        const stop = async (reason: string) => {
          const data = await this.data(orgId);
          await data.run((db) => db.query("update reports set status = 'cancelled', error = $3, current_step = 'cancelled', updated_at = now() where org_id = $1 and report_id = $2 and status in ('running', 'awaiting_confirmation', 'awaiting_approval')", [orgId, reportId, reason.slice(0, 280)]));
          return false as const;
        };
        let answer: { payload: ConfirmPayload } | null;
        try {
          answer = (await step.waitForEvent<ConfirmPayload>("wait-for-confirmation", { type: CONFIRM_EVENT, timeout: CONFIRM_TIMEOUT })) as { payload: ConfirmPayload };
        } catch {
          answer = null;
        }
        const go = await step.do("check-confirmation", { retries: RETRIES, timeout: "1 minute" }, async () => {
          if (!answer) return stop("Nobody confirmed the report in time, so it was cancelled.");
          const given = z.object({ userId: z.string().min(1).max(100), answer: z.string().max(20) }).safeParse(answer.payload).data;
          if (!given || given.answer !== "accept") return stop("The report was not confirmed, so it was cancelled.");
          // The answer must come from the person who started the run (same company, same user)...
          if (given.userId !== userId) return stop("The answer did not come from the person who started the report, so it was cancelled.");
          // ...and that person must still belong to the company NOW, as the answer may be an hour old.
          if (!(await findRole(this.env.DB, userId, orgId))) return stop("The person who started the report is no longer a member of the company, so it was cancelled.");
          const data = await this.data(orgId);
          await data.run((db) => db.query("update reports set status = 'running', current_step = 'confirmed, reading orders', updated_at = now() where org_id = $1 and report_id = $2 and status = 'awaiting_confirmation'", [orgId, reportId]));
          return true as const;
        });
        if (!go) return { reportId, outcome: "cancelled" as const };
      }

      // 1c. The plan may have changed while this waited (a cancellation). Check the plan the company is on NOW before the work starts.
      const covered = await step.do("check-plan", { retries: RETRIES, timeout: "1 minute" }, async () => {
        const c = await planStillCovers(this.env as unknown as Parameters<typeof planStillCovers>[0], orgId);
        if (c.ok) return true as const;
        const data = await this.data(orgId);
        await data.run((db) => db.query("update reports set status = 'cancelled', error = $3, current_step = 'cancelled', updated_at = now() where org_id = $1 and report_id = $2 and status in ('running', 'awaiting_confirmation')", [orgId, reportId, c.reason]));
        return false as const;
      });
      if (!covered) return { reportId, outcome: "cancelled" as const };

      // 2. A year of orders in pages. Each page starts after the last order id of the one before (not "offset"), so
      //    a retried page reads exactly the same rows even if orders are added meanwhile.
      const pages: Page[] = [];
      let truncated = false;
      let after = 0;
      for (let n = 1; ; n++) {
        if (n > MAX_PAGES) {
          truncated = true;
          break;
        }
        const startAfter = after;
        const page = await step.do(`read-page-${n}`, { retries: RETRIES, timeout: "1 minute" }, async (): Promise<Page> => {
          const data = await this.data(orgId);
          return data.run(async (db) => {
            const args = [orgId, startAfter, year, PAGE_SIZE, years];
            const edge = (await db.query(PAGE_EDGE_SQL, args)).rows[0]!;
            const rows = (await db.query(PAGE_SQL, args)).rows.map((r) => ({ month: String(r.month), product_id: Number(r.product_id), customer_id: Number(r.customer_id), amount: Number(r.amount) }));
            return { rows, orders: Number(edge.orders), lastOrderId: Number(edge.last_order_id) };
          });
        });
        await step.do(`progress-${n}`, { retries: RETRIES }, async () => progress(`reading orders, page ${n}`));
        if (page.orders === 0) break;
        pages.push(page);
        after = page.lastOrderId;
        if (page.orders < PAGE_SIZE) break;
      }

      // 3. Totals by month, product and customer, with names for the top ten. Reads only.
      const summary = await step.do("compute-summary", { retries: RETRIES, timeout: "1 minute" }, async (): Promise<Summary> => {
        await progress("adding up the totals");
        const s = summarize(year, pages, truncated);
        const topP = top(s.products, 10);
        const topC = top(s.customers, 10);
        const data = await this.data(orgId);
        const names = await data.run(async (db) => ({
          products: (await db.query("select product_id, name from products where org_id = $1 and product_id = any($2::int[])", [orgId, topP.map(([id]) => id)])).rows,
          customers: (await db.query("select customer_id, name from customers where org_id = $1 and customer_id = any($2::int[])", [orgId, topC.map(([id]) => id)])).rows,
        }));
        const nameOf = (rows: Record<string, unknown>[], key: string, id: number) => String(rows.find((r) => Number(r[key]) === id)?.name ?? `#${id}`);
        return {
          year: s.year,
          years,
          orders: s.orders,
          revenue: s.revenue,
          truncated: s.truncated,
          by_month: s.by_month,
          top_products: topP.map(([id, v]) => ({ product_id: id, name: nameOf(names.products, "product_id", id), revenue: round2(v) })),
          top_customers: topC.map(([id, v]) => ({ customer_id: id, name: nameOf(names.customers, "customer_id", id), revenue: round2(v) })),
        };
      });

      // 4. Save the finished report and say it is waiting. "where status = 'running'" makes a second run of this step
      //    harmless, and it can never move a report that was already published or refused back.
      await step.do("save-report", { retries: RETRIES, timeout: "1 minute" }, async () => {
        const data = await this.data(orgId);
        await data.run((db) =>
          db.query(
            "update reports set summary = $3::jsonb, report_year = $4, status = 'awaiting_approval', current_step = 'waiting for an admin to approve', updated_at = now() where org_id = $1 and report_id = $2 and status = 'running'",
            [orgId, reportId, JSON.stringify(summary), year],
          ),
        );
      });
    } catch (err) {
      // A step ran out of retries. Say so in the report row, so the model can tell the user, then let the run fail.
      await step.do("mark-failed", { retries: RETRIES }, async () => {
        const data = await this.data(orgId);
        const message = (err instanceof Error ? describeError(err, 280) : "A step failed.");
        await data.run((db) => db.query("update reports set status = 'failed', error = $3, current_step = 'failed', updated_at = now() where org_id = $1 and report_id = $2 and status = 'running'", [orgId, reportId, message]));
      });
      throw err;
    }

    // 5. Wait for a person. The instance sleeps here and uses no CPU, for up to three days, and survives deploys.
    let approval: { payload: ApprovalPayload };
    try {
      approval = (await step.waitForEvent<ApprovalPayload>("wait-for-approval", { type: APPROVAL_EVENT, timeout: APPROVAL_TIMEOUT })) as { payload: ApprovalPayload };
    } catch {
      await step.do("expire", { retries: RETRIES }, async () => {
        const data = await this.data(orgId);
        await data.run((db) => db.query("update reports set status = 'expired', current_step = 'no approval arrived in time', updated_at = now() where org_id = $1 and report_id = $2 and status = 'awaiting_approval'", [orgId, reportId]));
      });
      return { reportId, outcome: "expired" as const };
    }

    // 6. Publish, but only if the right still exists NOW. The approval may be hours old: ask the sign-in database again
    //    who the approver and the starter are today, instead of trusting what was true when each of them acted.
    const outcome = await step.do("publish", { retries: RETRIES, timeout: "1 minute" }, async () => {
      const approverId = z.object({ approverId: z.string().min(1).max(100) }).safeParse(approval.payload).data?.approverId;
      const refuse = async (reason: string) => {
        const data = await this.data(orgId);
        await data.run((db) => db.query("update reports set status = 'refused', refused_reason = $3, current_step = 'refused', updated_at = now() where org_id = $1 and report_id = $2 and status = 'awaiting_approval'", [orgId, reportId, reason]));
        return "refused" as const;
      };
      if (!approverId) return refuse("The approval did not say who approved it.");
      const approverRole = await findRole(this.env.DB, approverId, orgId);
      if (!approverRole) return refuse("The person who approved is no longer a member of the company.");
      if (!isAdmin({ role: approverRole })) return refuse(`The person who approved is no longer an admin (their role is now ${approverRole}).`);
      if (!(await findRole(this.env.DB, userId, orgId))) return refuse("The person who started the report is no longer a member of the company.");
      const data = await this.data(orgId);
      await data.run((db) =>
        db.query("update reports set status = 'published', approved_by = $3, published_at = now(), current_step = 'published', updated_at = now() where org_id = $1 and report_id = $2 and status = 'awaiting_approval'", [orgId, reportId, approverId]),
      );
      return "published" as const;
    });
    return { reportId, outcome, requestId: envelope.requestId };
  }
}

// ---------------------------------------------------------------- the tools

const failure = (text: string) => ({ isError: true as const, content: [{ type: "text" as const, text }] });
const idSchema = z.string().uuid().describe("The run_id returned by start_sales_report.");

const statusSchema = z.object({
  run_id: z.string(),
  state: z.enum(["running", "awaiting_confirmation", "awaiting_approval", "published", "refused", "expired", "failed", "cancelled"]),
  current_step: z.string(),
  year: z.number().int().nullable(),
  error: z.string().nullable(),
  refused_reason: z.string().nullable(),
  started_at: z.string(),
  published_at: z.string().nullable(),
  approved_by: z.string().nullable(),
  workflow_status: z.string().nullable(),
  summary: z
    .object({
      year: z.number().int(),
      years: z.number().int().optional(),
      orders: z.number().int(),
      revenue: z.number(),
      truncated: z.boolean(),
      by_month: z.array(z.object({ month: z.string(), revenue: z.number() })),
      top_products: z.array(z.object({ product_id: z.number().int(), name: z.string(), revenue: z.number() })),
      top_customers: z.array(z.object({ customer_id: z.number().int(), name: z.string(), revenue: z.number() })),
    })
    .nullable(),
});

export const NEXT: Record<string, string> = {
  running: "It is still being built. Wait a few seconds and call get_report_status again.",
  awaiting_confirmation: "It is paused until the person who started it confirms the size with confirm_sales_report (or tasks/update).",
  cancelled: "It was cancelled and will not be published.",
  awaiting_approval: "It is finished and waiting for a company admin to approve it with approve_report.",
  published: "It is approved and published.",
  refused: "It was not published.",
  expired: "Nobody approved it in time. Start a new report with start_sales_report.",
  failed: "It stopped with an error. Start a new report with start_sales_report.",
};

/** The row for this run, only if this caller may see it: this company's (row-level security), and either started by the caller or the caller is an admin. */
export async function visibleRun(data: TenantData, caller: Caller, runId: string) {
  return data.run(async (db) => {
    const r = (await db.query("select * from reports where org_id = $1 and report_id = $2", [caller.orgId, runId])).rows[0];
    if (!r) return null;
    if (r.created_by !== caller.userId && !isAdmin(caller)) return null;
    return r;
  });
}

/** Records a run and creates its Workflow instance. Returns the run id, or null if the engine refused (the row then says failed). */
export async function startRun(data: TenantData, caller: Caller, workflow: Workflow<ReportParams>, year: number | null, years: number): Promise<string | null> {
  const runId = crypto.randomUUID();
  await data.run((db) => db.query("insert into reports (org_id, report_id, created_by, report_year, report_years) values ($1, $2, $3, $4, $5)", [caller.orgId, runId, caller.userId, year, years]));
  try {
    // The tenant envelope travels with the run, so every step knows whose it is.
    await withSpan("workflow.create", { "workflow.name": "sales-report" }, () => workflow.create({ id: runId, params: { envelope: makeEnvelope(caller), reportId: runId, year, years } }));
    return runId;
  } catch {
    await data.run((db) => db.query("update reports set status = 'failed', error = $3, current_step = 'failed' where org_id = $1 and report_id = $2", [caller.orgId, runId, "The job could not be started."]));
    return null;
  }
}

export function registerReportTools(server: McpServer, caller: Caller, data: TenantData, workflow: Workflow<ReportParams>, accounts: D1Database): void {
  server.registerTool(
    "start_sales_report",
    {
      title: "Start a year-end sales report",
      description:
        "Start building a year-end sales report for your company in the background. It reads the year's orders, adds them up by month, product and customer, and then WAITS for a company admin to approve it before it is published. It answers at once with a run_id: call get_report_status with it until the state is awaiting_approval, then a company admin calls approve_report. year is optional (the latest year with orders is used). It takes no company or user id.",
      inputSchema: z.strictObject({
        year: z.number().int().min(2000).max(2100).optional(),
        years: z.number().int().min(1).max(3).optional().describe("How many calendar years the report covers, ending with year (default 1). More than 1 makes the run wait for its starter to confirm the size."),
      }),
      outputSchema: z.object({ run_id: z.string(), year: z.number().int().nullable() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ year, years }) => {
      const runId = await startRun(data, caller, workflow, year ?? null, years ?? 1);
      if (!runId) return failure("The report could not be started. Try again in a moment.");
      const long = (years ?? 1) > 1;
      return {
        content: [{ type: "text", text: `Report started, run_id ${runId}. It is built in the background. ${long ? "It covers more than one year, so it first waits for its starter to confirm the size (see get_report_status). " : ""}Call get_report_status with this run_id to follow it.` }],
        structuredContent: { run_id: runId, year: year ?? null },
      };
    },
  );

  server.registerTool(
    "get_report_status",
    {
      title: "Check a sales report run",
      description:
        "Show how a sales report run is going: its state (running, awaiting_approval, published, refused, expired or failed), the current step, any error or refusal reason, and, once the report is built, a short summary (totals, revenue by month, top products and customers). Pass the run_id from start_sales_report. You see runs you started, and a company admin sees every run of the company. It takes no company or user id and changes nothing.",
      inputSchema: z.strictObject({ run_id: idSchema }),
      outputSchema: statusSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ run_id }) => {
      const row = await visibleRun(data, caller, run_id);
      if (!row) return failure(NOT_FOUND);
      let workflowStatus: string | null = null;
      try {
        workflowStatus = (await (await workflow.get(run_id)).status()).status;
      } catch {
        workflowStatus = null; // the row is the record; the engine's own status is extra
      }
      // The approver's display name, from the sign-in database. They are a member of this company, because the
      // publish step refuses anyone who is not, so this shows no one outside it.
      let approver: string | null = null;
      if (row.approved_by) {
        const found = await accounts.prepare("SELECT name FROM user WHERE id = ?1").bind(String(row.approved_by)).first<{ name: string }>();
        approver = found?.name ?? "an admin of your company";
      }
      const out = {
        run_id,
        state: row.status as z.infer<typeof statusSchema>["state"],
        current_step: String(row.current_step),
        year: row.report_year === null ? null : Number(row.report_year),
        error: row.error === null ? null : String(row.error),
        refused_reason: row.refused_reason === null ? null : String(row.refused_reason),
        started_at: new Date(row.created_at).toISOString(),
        published_at: row.published_at ? new Date(row.published_at).toISOString() : null,
        approved_by: approver,
        workflow_status: workflowStatus,
        summary: (row.summary as z.infer<typeof statusSchema>["summary"]) ?? null,
      };
      const lines = [`Report ${run_id}: ${out.state}. Step: ${out.current_step}. ${NEXT[out.state] ?? ""}`];
      if (out.refused_reason) lines.push(`Refused: ${out.refused_reason}`);
      if (out.error) lines.push(`Error: ${out.error}`);
      if (out.approved_by) lines.push(`Approved by ${out.approved_by}${out.published_at ? `, published at ${out.published_at}` : ""}.`);
      if (out.summary) {
        const s = out.summary;
        lines.push(`${s.year}: ${s.orders} orders, revenue ${s.revenue}${s.truncated ? " (cut short: more orders than one run reads)" : ""}.`);
        lines.push("By month: " + s.by_month.map((m) => `${m.month} ${m.revenue}`).join(", "));
        lines.push("Top products: " + s.top_products.slice(0, 5).map((p) => `${p.name} ${p.revenue}`).join(", "));
        lines.push("Top customers: " + s.top_customers.slice(0, 5).map((c) => `${c.name} ${c.revenue}`).join(", "));
      }
      return { content: [{ type: "text", text: lines.join("\n") }], structuredContent: out };
    },
  );

  server.registerTool(
    "approve_report",
    {
      title: "Approve a sales report",
      description:
        "Approve a finished sales report so that it is published. Only a company admin can approve (members get a 403 error). The run must be in state awaiting_approval: if get_report_status says it is still running, wait; if it was already published, refused, expired or failed, nothing is sent. Pass the run_id from start_sales_report. Publishing happens in the background and checks again that you are still an admin, so call get_report_status afterwards to see whether it was published or refused. It takes no company or user id.",
      inputSchema: z.strictObject({ run_id: idSchema }),
      outputSchema: z.object({ run_id: z.string(), sent: z.boolean() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ run_id }) => {
      if (!isAdmin(caller)) return failure("403 Forbidden: only a company admin can approve a report. Ask an admin of your company.");
      const row = await visibleRun(data, caller, run_id);
      if (!row) return failure(NOT_FOUND);
      if (row.status !== "awaiting_approval") return failure(`This report is ${row.status}, not waiting for approval. ${NEXT[row.status as string] ?? ""}`);
      try {
        const payload: ApprovalPayload = { approverId: caller.userId, requestId: crypto.randomUUID() };
        await (await workflow.get(run_id)).sendEvent({ type: APPROVAL_EVENT, payload });
      } catch {
        return failure("The approval could not be delivered. Check get_report_status and try again.");
      }
      return {
        content: [{ type: "text", text: `Approval sent for run ${run_id}. It is published in the background after one more check of your role. Call get_report_status to see the result.` }],
        structuredContent: { run_id, sent: true },
      };
    },
  );
}
