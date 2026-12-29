import type { McpServer } from "@modelcontextprotocol/server";
import { tracing } from "cloudflare:workers";
import { classify } from "./audit";
import { describeError } from "./redact";
import type { TenantContext } from "./tenant";

// What the server tells the person who runs it: one structured log line for every tool call, and spans around the
// slow things a call touches (the database, a queue, a Workflow). Neither holds a tool's arguments, its result, a name,
// an email or a secret: only ids, our own tool names and fixed words, so they can be searched and counted safely.

type Attributes = Record<string, string | number | boolean | undefined>;

/**
 * Runs `work` inside a span named `name`, so it shows up in a trace under the tool call that caused it.
 * `enterSpan` ends the span by itself when the promise settles. An error is recorded with its message redacted
 * (a database error can carry a host name or a user name), then thrown on, so a span never changes what the caller sees.
 */
export function withSpan<T>(name: string, attributes: Attributes, work: () => Promise<T>): Promise<T> {
  if (typeof tracing?.enterSpan !== "function") return work(); // a runtime without tracing: the work still runs
  return tracing.enterSpan(name, async (span) => {
    span.setAttributes(attributes);
    try {
      return await work();
    } catch (err) {
      span.recordException({ name: err instanceof Error ? err.name : "Error", message: describeError(err) });
      span.setStatus({ code: "error" });
      throw err;
    }
  });
}

type Handler = (...args: unknown[]) => unknown;
type Register = (name: string, config: unknown, handler: Handler) => unknown;

/**
 * Logs one JSON line for every tool call, and puts the call in a span of its own, in one place, so a tool added later is
 * logged too. Call it FIRST (before the audit log and the guards), so it also sees the calls they refuse, and so its span
 * is the parent of every database, queue and Workflow span that the call causes. `requestId` is the same one the audit
 * log row carries, so a log line and its audit row can be matched.
 *
 * The line: { event, tool, org_id, user_id, request_id, duration_ms, result, reason, error_type }.
 * `result` and `reason` come from the same fixed list as the audit log. `error_type` is the class name of a thrown
 * error, never its message.
 */
export function logTools(server: McpServer, caller: TenantContext, requestId: string): void {
  const register = server.registerTool.bind(server) as unknown as Register;
  (server as unknown as { registerTool: Register }).registerTool = (name, config, handler) =>
    register(name, config, (...args: unknown[]) =>
      withSpan(`tool ${name}`, { "mcp.tool": name, "tenant.org_id": caller.orgId, "tenant.user_id": caller.userId, "request.id": requestId }, async () => {
        const started = Date.now();
        const line = (extra: Record<string, unknown>) =>
          console.log(JSON.stringify({ event: "tool_call", tool: name, org_id: caller.orgId, user_id: caller.userId, request_id: requestId, duration_ms: Date.now() - started, ...extra }));
        try {
          const res = await handler(...args);
          const outcome = classify(res);
          tracing?.getActiveSpan?.()?.setAttributes({ "tool.result": outcome.result, "tool.reason": outcome.reason ?? undefined });
          line({ result: outcome.result, reason: outcome.reason });
          return res;
        } catch (err) {
          line({ result: "error", reason: "failed", error_type: err instanceof Error ? err.name : "Error" });
          throw err;
        }
      }),
    );
}
