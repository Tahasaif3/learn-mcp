import type { McpServer } from "@modelcontextprotocol/server";
import type { UserState } from "./user-state";
import type { CompanyBilling } from "./company-billing";
import { AI_LIMIT, RATE_LIMIT, READ_LIMIT, type RateResult } from "./user-state";
import { tenantObjectName, type TenantContext } from "./tenant";

/** The caller's own UserState object. The name comes only from the verified company and user, never from tool input. */
export function userStateFor(
  namespace: DurableObjectNamespace<UserState>,
  ctx: Pick<TenantContext, "orgId" | "userId">,
): DurableObjectStub<UserState> {
  return namespace.get(namespace.idFromName(tenantObjectName(ctx)));
}

/** The company's own billing object (Step 20): org:<orgId>, built from the verified company alone. Naming a Durable Object lives only in this file. */
export function companyBillingFor(namespace: DurableObjectNamespace<CompanyBilling>, ctx: Pick<TenantContext, "orgId">): DurableObjectStub<CompanyBilling> {
  return namespace.get(namespace.idFromName(tenantObjectName({ orgId: ctx.orgId, userId: "-" }, "company")));
}

/** The error the model gets when the limit is reached: what happened, how long to wait, and that reading still works. */
export function rateLimitFailure(r: Extract<RateResult, { allowed: false }>) {
  return {
    isError: true as const,
    content: [
      {
        type: "text" as const,
        text: `Rate limit reached: at most ${RATE_LIMIT} write calls per minute for each user. Wait ${r.retryAfterSeconds} second(s) and try again (after ${r.retryAt}). Tools that only read, such as show_po_draft, still work.`,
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

/** The tools that run Workers AI, so each call costs money and has its own, lower limit. This product has none; the mechanism stays for a tool that would. */
export const AI_TOOLS = new Set<string>();

const readLimitFailure = (r: Extract<RateResult, { allowed: false }>, limit: number, what: string) => ({
  isError: true as const,
  content: [
    {
      type: "text" as const,
      text: `Rate limit reached: at most ${limit} ${what} per minute for each user. Wait ${r.retryAfterSeconds} second(s) and try again (after ${r.retryAt}). Nothing was changed.`,
    },
  ],
  _meta: { retryAfterSeconds: r.retryAfterSeconds },
});

/**
 * The same idea for tools that only read: a higher limit for every one of them, and a lower one for the tools that run
 * Workers AI. Call it before registering any tool. Write tools are limited by limitWriteTools, so each call is counted once.
 */
export function limitReadTools(server: McpServer, state: Pick<DurableObjectStub<UserState>, "takeBucket">): void {
  const register = server.registerTool.bind(server) as unknown as Register;
  (server as unknown as { registerTool: Register }).registerTool = (name, config, handler) => {
    if (config.annotations?.readOnlyHint !== true) return register(name, config, handler);
    return register(name, config, async (...args: unknown[]) => {
      const reads = await state.takeBucket("reads", READ_LIMIT);
      if (!reads.allowed) return readLimitFailure(reads, READ_LIMIT, "read calls");
      if (AI_TOOLS.has(name)) {
        const ai = await state.takeBucket("ai", AI_LIMIT);
        if (!ai.allowed) return readLimitFailure(ai, AI_LIMIT, "searches by meaning");
      }
      return handler(...args);
    });
  };
}
