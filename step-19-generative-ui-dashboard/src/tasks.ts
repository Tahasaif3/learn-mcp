import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { MissingRequiredClientCapabilityError, ProtocolError, ProtocolErrorCode, type McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { CONFIRM_EVENT, NEXT, startRun, visibleRun, type ConfirmPayload, type ReportParams, type Summary } from "./reports";
import type { TenantData } from "./router";
import { isAdmin, type Caller } from "./tenant";
import { UI } from "./widgets";

// MCP Tasks (the io.modelcontextprotocol/tasks extension, spec 2026-07-28) as the standard face of the Step 13 report
// Workflow. A task IS a report run:
//   task id        = the report id = the Workflow instance id (a random UUID, so it cannot be guessed)
//   tasks/get      = reads the run's row (found under row-level security first) and maps its state to a task status
//   tasks/update   = the answer to "do you want this big report?" (input_required), sent on to the Workflow as an event
//   tasks/cancel   = terminates the Workflow instance and marks the row cancelled
// The server decides per request whether to answer with a task, and only when the client declared the extension in that
// request's _meta. Everything else keeps working through the Step 13 tools (start_sales_report, get_report_status).

export const TASKS_EXTENSION = "io.modelcontextprotocol/tasks";
const CLIENT_CAPABILITIES_KEY = "io.modelcontextprotocol/clientCapabilities";
const TTL_MS = 7 * 24 * 60 * 60 * 1000; // the row outlives the longest wait (3 days for approval) with room to read the result
const POLL_MS = 3000;
const NOT_A_TASK = "No such task."; // the same words for "never existed" and "not yours", so a guessed id learns nothing

const failure = (text: string) => ({ isError: true as const, content: [{ type: "text" as const, text }] });

/** Did this request's client declare the tasks extension? (`_meta["io.modelcontextprotocol/clientCapabilities"]`) */
export function clientDeclaresTasks(ctx: { mcpReq: { envelope?: unknown; _meta?: unknown } }): boolean {
  // The SDK lifts the reserved io.modelcontextprotocol/* keys out of _meta into ctx.mcpReq.envelope, under their full names.
  // Only a request in the 2026-07-28 wire format (with the MCP-Protocol-Version header) carries them.
  const fromEnvelope = (ctx.mcpReq.envelope as Record<string, unknown> | undefined)?.[CLIENT_CAPABILITIES_KEY];
  const fromMeta = (ctx.mcpReq._meta as Record<string, unknown> | undefined)?.[CLIENT_CAPABILITIES_KEY];
  for (const caps of [fromEnvelope, fromMeta]) {
    const ext = (caps as { extensions?: Record<string, unknown> } | undefined)?.extensions;
    if (ext && typeof ext === "object" && TASKS_EXTENSION in ext) return true;
  }
  return false;
}

/** -32021 for a client that did not declare the extension on this request. */
function requireTasks(ctx: { mcpReq: { envelope?: unknown; _meta?: unknown } }): void {
  if (!clientDeclaresTasks(ctx)) throw new MissingRequiredClientCapabilityError({ requiredCapabilities: { extensions: { [TASKS_EXTENSION]: {} } } });
}

const unknownTask = () => new ProtocolError(ProtocolErrorCode.InvalidParams, NOT_A_TASK);

type Row = Record<string, unknown>;

function summaryText(runId: string, s: Summary): string {
  const span = s.years > 1 ? `${s.year - s.years + 1} to ${s.year}` : String(s.year);
  return [
    `Sales report ${runId}, ${span}: ${s.orders} orders, revenue ${s.revenue}${s.truncated ? " (cut short: more orders than one run reads)" : ""}.`,
    "By month: " + s.by_month.map((m) => `${m.month} ${m.revenue}`).join(", "),
    "Top products: " + s.top_products.slice(0, 5).map((p) => `${p.name} ${p.revenue}`).join(", "),
    "Top customers: " + s.top_customers.slice(0, 5).map((c) => `${c.name} ${c.revenue}`).join(", "),
  ].join("\n");
}

/** The task object for a report row, in the shape of the spec's DetailedTask (status-specific fields inlined). */
export function taskView(row: Row): Record<string, unknown> {
  const runId = String(row.report_id);
  const base = {
    taskId: runId,
    createdAt: new Date(row.created_at as string).toISOString(),
    lastUpdatedAt: new Date(row.updated_at as string).toISOString(),
    ttlMs: TTL_MS,
    pollIntervalMs: POLL_MS,
  };
  const step = String(row.current_step);
  switch (row.status) {
    case "awaiting_confirmation": {
      const years = Number(row.report_years);
      return {
        ...base,
        status: "input_required",
        statusMessage: `Waiting for you to confirm a ${years}-year report of ${row.order_count} orders.`,
        // A key is used once in a task's life ("confirm"), so a retried answer can never be mistaken for another question.
        inputRequests: {
          confirm: {
            method: "elicitation/create",
            params: {
              mode: "form",
              message: `This report covers ${years} years: ${row.order_count} orders. Reading that many takes longer than a normal report. Run it?`,
              requestedSchema: { type: "object", properties: { confirm: { type: "boolean", title: "Run the report" } }, required: ["confirm"] },
            },
          },
        },
      };
    }
    case "running":
      return { ...base, status: "working", statusMessage: step };
    case "awaiting_approval":
      // Approval is a company admin's call (approve_report), not the starter's: so the task is still working until then.
      return { ...base, status: "working", statusMessage: "The report is built and waits for a company admin to approve it with approve_report." };
    case "published": {
      const s = row.summary as Summary | null;
      return {
        ...base,
        status: "completed",
        statusMessage: "Approved and published.",
        result: { content: [{ type: "text", text: s ? summaryText(runId, s) : `Report ${runId} is published.` }], structuredContent: { run_id: runId, summary: s }, isError: false },
      };
    }
    case "refused":
    case "expired":
      // The run ended without a report. That is a tool outcome (isError), not a protocol failure, so the task is completed.
      return {
        ...base,
        status: "completed",
        statusMessage: `The report was not published (${row.status}).`,
        result: failure(`The report was not published. ${(row.refused_reason as string | null) ?? NEXT[String(row.status)] ?? ""}`.trim()),
      };
    case "failed":
      return { ...base, status: "failed", statusMessage: String(row.error ?? "The report failed."), error: { code: -32603, message: String(row.error ?? "The report failed.") } };
    case "cancelled":
      return { ...base, status: "cancelled", statusMessage: String(row.error ?? "Cancelled.") };
    default:
      return { ...base, status: "working", statusMessage: step };
  }
}

export function registerTaskTools(server: McpServer, caller: Caller, data: TenantData, workflow: Workflow<ReportParams>): void {
  const taskIdSchema = z.string().uuid();

  /** The run behind a task id, only if this caller may see it. Anything else is the same -32602. */
  const rowFor = async (taskId: string): Promise<Row> => {
    if (!taskIdSchema.safeParse(taskId).success) throw unknownTask();
    const row = await visibleRun(data, caller, taskId);
    if (!row) throw unknownTask();
    return row as Row;
  };

  // --- the tool that returns a task
  server.registerTool(
    "generate_sales_report",
    {
      title: "Generate a sales report (as a task)",
      description:
        "Generate a sales report for your company in the background. If your client supports MCP Tasks it gets a task handle at once and follows the report with tasks/get (progress, then the finished report); a report over more than one calendar year first asks its starter to confirm the size. A client without Tasks support gets a run_id and uses get_report_status instead. Either way a company admin approves the finished report with approve_report before it is published. year (default: the latest year with orders) and years (1 to 3, default 1) are optional. It takes no company or user id.",
      inputSchema: z.strictObject({
        year: z.number().int().min(2000).max(2100).optional(),
        years: z.number().int().min(1).max(3).optional().describe("How many calendar years the report covers, ending with year (default 1)."),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ year, years }, ctx) => {
      const runId = await startRun(data, caller, workflow, year ?? null, years ?? 1);
      if (!runId) return failure("The report could not be started. Try again in a moment.");
      if (clientDeclaresTasks(ctx)) {
        // The row exists and the Workflow instance was created before this answer goes out (the spec's "durably created").
        const row = await rowFor(runId);
        return { resultType: "task", ...taskView(row) } as never;
      }
      return {
        content: [{ type: "text", text: `Report started, run_id ${runId}. Your client does not support Tasks, so call get_report_status with this run_id to follow it.` }],
        structuredContent: { run_id: runId, year: year ?? null },
      };
    },
  );

  // --- the fallback for answering the size question, for a client without Tasks (the task version is tasks/update).
  // Both send the same event, and the Workflow re-checks the answerer either way.
  server.registerTool(
    "confirm_sales_report",
    {
      title: "Confirm or decline a large sales report",
      description:
        "Answer the question a sales report over more than one year asks before it runs: confirm=true to build it, confirm=false to cancel it. Only the person who started the report can answer. Use it when get_report_status says the report is awaiting_confirmation. It takes no company or user id.",
      inputSchema: z.strictObject({ run_id: taskIdSchema.describe("The run_id returned by start_sales_report or generate_sales_report."), confirm: z.boolean() }),
      outputSchema: z.object({ run_id: z.string(), sent: z.boolean() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ run_id, confirm }) => {
      const row = await visibleRun(data, caller, run_id);
      if (!row) return failure(NOT_A_TASK);
      if (row.created_by !== caller.userId) return failure("Only the person who started this report can answer it.");
      if (row.status !== "awaiting_confirmation") return failure(`This report is ${row.status}, not waiting for a confirmation. ${NEXT[String(row.status)] ?? ""}`);
      const payload: ConfirmPayload = { userId: caller.userId, answer: confirm ? "accept" : "decline", requestId: crypto.randomUUID() };
      try {
        await (await workflow.get(run_id)).sendEvent({ type: CONFIRM_EVENT, payload });
      } catch {
        return failure("The answer could not be delivered. Check get_report_status and try again.");
      }
      return { content: [{ type: "text", text: confirm ? "Confirmed. The report is being built; call get_report_status to follow it." : "Declined. The report is being cancelled." }], structuredContent: { run_id, sent: true } };
    },
  );

  // --- the screen: progress, then the finished report. A read-only tool, so a host can open and refresh it freely.
  registerAppTool(
    server,
    "show_task_status",
    {
      title: "Show a sales report task",
      description: "Show a screen with the progress of a sales report task (started with generate_sales_report) and, once it is finished, the report. Pass the task id. The screen refreshes itself every few seconds. Use it whenever the user asks to open, see or watch a report's progress or its finished report on screen, and whenever they ask for the report itself once it is done; for a one-line status answered in words use get_report_status.",
      inputSchema: z.strictObject({ task_id: taskIdSchema.describe("The task id returned by generate_sales_report.") }),
      outputSchema: z.object({
        task_id: z.string(),
        status: z.enum(["working", "input_required", "completed", "failed", "cancelled"]),
        message: z.string(),
        state: z.string(),
        summary: z.looseObject({}).nullable(),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: UI.taskStatus } },
    },
    async ({ task_id }) => {
      const row = await visibleRun(data, caller, task_id);
      if (!row) return failure(NOT_A_TASK);
      const view = taskView(row as Row);
      const out = { task_id, status: view.status as "working", message: String(view.statusMessage ?? ""), state: String(row.status), summary: row.status === "published" ? ((row.summary as Record<string, unknown>) ?? null) : null };
      return { content: [{ type: "text", text: `Task ${task_id}: ${out.status}. ${out.message}` }], structuredContent: out };
    },
  );

  // --- the three task methods
  server.server.setRequestHandler("tasks/get", { params: z.looseObject({ taskId: z.string().max(100) }), result: z.looseObject({}) }, async ({ taskId }, ctx) => {
    requireTasks(ctx);
    return { resultType: "complete", ...taskView(await rowFor(taskId)) };
  });

  server.server.setRequestHandler(
    "tasks/update",
    { params: z.looseObject({ taskId: z.string().max(100) }), result: z.looseObject({}) },
    async ({ taskId }, ctx) => {
      requireTasks(ctx);
      // The SDK lifts inputResponses out of the params into the request context. They come from the client: untrusted.
      const inputResponses = (ctx.mcpReq.inputResponses ?? {}) as Record<string, unknown>;
      const row = await rowFor(taskId);
      // The question was asked to the person who started the task, so only they may answer it: same company (the row
      // is found under row-level security) and the same user. An admin can read the task but cannot answer for it.
      if (row.created_by !== caller.userId) throw new ProtocolError(ProtocolErrorCode.InvalidParams, "Only the person who started this task can answer it.");
      // Keys that are not outstanding are ignored, as the spec says: a late or repeated answer changes nothing.
      if (row.status === "awaiting_confirmation" && "confirm" in inputResponses) {
        const answer = z.object({ action: z.string().max(20), content: z.object({ confirm: z.boolean().optional() }).loose().optional() }).safeParse(inputResponses.confirm).data;
        const accepted = answer?.action === "accept" && answer.content?.confirm === true;
        const payload: ConfirmPayload = { userId: caller.userId, answer: accepted ? "accept" : "decline", requestId: crypto.randomUUID() };
        try {
          await (await workflow.get(taskId)).sendEvent({ type: CONFIRM_EVENT, payload });
        } catch {
          throw new ProtocolError(ProtocolErrorCode.InternalError, "The answer could not be delivered. Check the task and answer again.");
        }
      }
      return { resultType: "complete" };
    },
  );

  server.server.setRequestHandler("tasks/cancel", { params: z.looseObject({ taskId: z.string().max(100) }), result: z.looseObject({}) }, async ({ taskId }, ctx) => {
    requireTasks(ctx);
    const row = await rowFor(taskId);
    // A person who may see the run may cancel it (its starter, or a company admin). Finished runs stay as they are.
    if (["running", "awaiting_confirmation", "awaiting_approval"].includes(String(row.status))) {
      try {
        await (await workflow.get(taskId)).terminate(); // stops the Workflow instance itself, wherever it is waiting
      } catch {
        // already ended: the row update below is still the record
      }
      const who = isAdmin(caller) && row.created_by !== caller.userId ? "a company admin" : "the person who started it";
      await data.run((db) =>
        db.query(
          "update reports set status = 'cancelled', error = $3, current_step = 'cancelled', updated_at = now() where org_id = $1 and report_id = $2 and status in ('running', 'awaiting_confirmation', 'awaiting_approval')",
          [caller.orgId, taskId, `Cancelled by ${who}.`],
        ),
      );
    }
    return { resultType: "complete" };
  });
}
