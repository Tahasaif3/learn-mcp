import type { McpServer } from "@modelcontextprotocol/server";
import type { TenantData } from "./router";
import type { TenantContext } from "./tenant";

// An audit log of tool calls: who, which tool, when, and what came of it (migration 0013).
// It holds no arguments, no results and no names, only ids, our own tool name and a fixed word for the outcome.

export type Result = "ok" | "refused" | "error" | "rate_limited" | "needs_confirmation";
export type Reason = "scope" | "role" | "validation" | "limit" | "confirmation" | "failed";
export type Outcome = { result: Result; reason: Reason | null };

type ToolResult = { isError?: boolean; resultType?: string; content?: { text?: string }[] } | undefined;

/** Turns what a tool answered into one of the fixed outcomes. It looks at the start of our own refusal wording, never at data. */
export function classify(res: unknown): Outcome {
  const r = res as ToolResult;
  if (r?.resultType === "input_required") return { result: "needs_confirmation", reason: "confirmation" };
  if (!r?.isError) return { result: "ok", reason: null };
  const text = r.content?.[0]?.text ?? "";
  if (text.startsWith("403 Forbidden: this connection was not granted")) return { result: "refused", reason: "scope" };
  if (text.startsWith("403 Forbidden")) return { result: "refused", reason: "role" };
  if (text.startsWith("Rate limit reached")) return { result: "rate_limited", reason: "limit" };
  if (text.startsWith("Confirmation needed")) return { result: "needs_confirmation", reason: "confirmation" };
  if (text.startsWith("Input validation error") || /^MCP error -32602/.test(text)) return { result: "error", reason: "validation" };
  return { result: "error", reason: "failed" };
}

type Handler = (...args: unknown[]) => unknown;
type Register = (name: string, config: unknown, handler: Handler) => unknown;

/**
 * Records every tool call after it has been answered, in one place, so a tool added later is logged too. The write
 * happens after the response (waitUntil), so the log adds no wait to a call, and a failure to write is a warning
 * with no detail, never an error for the person. Call it FIRST, so it also sees the calls the scope check, the rate
 * limit and the confirmation refuse.
 */
export function auditTools(server: McpServer, caller: TenantContext, data: TenantData, requestId: string, waitUntil: (p: Promise<unknown>) => void): void {
  const register = server.registerTool.bind(server) as unknown as Register;
  const record = (tool: string, outcome: Outcome) =>
    waitUntil(
      data
        .run((db) =>
          db.query("insert into audit_log (org_id, user_id, tool, result, reason, request_id) values ($1, $2, $3, $4, $5, $6)", [
            caller.orgId,
            caller.userId,
            tool,
            outcome.result,
            outcome.reason,
            requestId,
          ]),
        )
        .catch(() => console.warn("audit log write failed")),
    );

  (server as unknown as { registerTool: Register }).registerTool = (name, config, handler) =>
    register(name, config, async (...args: unknown[]) => {
      try {
        const res = await handler(...args);
        record(name, classify(res));
        return res;
      } catch (err) {
        record(name, { result: "error", reason: "failed" });
        throw err;
      }
    });
}
