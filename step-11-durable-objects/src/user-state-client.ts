import type { McpServer } from "@modelcontextprotocol/server";
import type { UserState } from "./user-state";
import { RATE_LIMIT, type RateResult } from "./user-state";
import { tenantObjectName, type TenantContext } from "./tenant";

/** The caller's own UserState object. The name comes only from the verified company and user, never from tool input. */
export function userStateFor(
  namespace: DurableObjectNamespace<UserState>,
  ctx: Pick<TenantContext, "orgId" | "userId">,
): DurableObjectStub<UserState> {
  return namespace.get(namespace.idFromName(tenantObjectName(ctx)));
}

/** The error the model gets when the limit is reached: what happened, how long to wait, and that reading still works. */
export function rateLimitFailure(r: Extract<RateResult, { allowed: false }>) {
  return {
    isError: true as const,
    content: [
      {
        type: "text" as const,
        text: `Rate limit reached: at most ${RATE_LIMIT} write calls per minute for each user. Wait ${r.retryAfterSeconds} second(s) and try again (after ${r.retryAt}). Tools that only read, such as view_draft, still work.`,
      },
    ],
    _meta: { retryAfterSeconds: r.retryAfterSeconds },
  };
}

type Handler = (...args: unknown[]) => unknown;
type Register = (name: string, config: { annotations?: { readOnlyHint?: boolean } }, handler: Handler) => unknown;

/**
 * Puts the rate limit in front of EVERY write tool, in one place, so a tool added later cannot forget it.
 * A tool is a write tool unless it says readOnlyHint: true. Call this before registering any tool.
 */
export function limitWriteTools(server: McpServer, state: Pick<DurableObjectStub<UserState>, "takeRateLimit">): void {
  // registerTool is generic over each tool's input and output schemas. The wrapper only forwards its arguments,
  // so it is typed loosely here and the real registerTool still checks every tool at its own call site.
  const register = server.registerTool.bind(server) as unknown as Register;
  (server as unknown as { registerTool: Register }).registerTool = (name, config, handler) => {
    if (config.annotations?.readOnlyHint === true) return register(name, config, handler);
    return register(name, config, async (...args: unknown[]) => {
      const limit = await state.takeRateLimit();
      if (!limit.allowed) return rateLimitFailure(limit);
      return handler(...args);
    });
  };
}
