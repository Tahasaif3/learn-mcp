// The plan guard (Step 20): in front of EVERY tool, in one place, so a tool added later cannot forget it. For each call it
//   1. looks up what the call costs in the table in billing.ts (a tool that is not in the table is refused: fail closed),
//   2. for a big heavy call, asks the person first and says how much of the month's limit it uses (form-mode elicitation, with a plain
//      two-call fallback for clients that cannot elicit),
//   3. counts the call in the COMPANY's Durable Object, which refuses it if the plan's limit is used up.
// It is registered after confirmTools, so it runs after the scope check, the rate limits and the destructive-action confirmation. A call that
// is refused or still waiting to be confirmed earlier is never counted, and a call counted here is one that goes on to run.
import { acceptedContent, inputRequired, type McpServer, type RequestStateCodec, type ServerContext } from "@modelcontextprotocol/server";
import { z } from "zod";
import { costOf, costSentence, decide, limitMessage, needsCostConfirmation, type Cost } from "./billing";
import type { CompanyBilling } from "./company-billing";
import { CONFIRM_TTL_SECONDS, CONFIRMED_TOOLS, KIND, clientDeclaresElicitation, digest, type State } from "./confirm";
import type { RouterEnv } from "./router";
import { isAdmin, type TenantContext } from "./tenant";
import { companyBillingFor } from "./user-state-client";

/** Makes sure the company's Durable Object holds a plan copy that is not too old, reading Neon when it does not. */
export async function refreshPlan(stub: DurableObjectStub<CompanyBilling>, env: RouterEnv, orgId: string, force = false): Promise<void> {
  void env; // the object reads Neon itself, once, behind its own gate
  await stub.ensureFresh(orgId, force);
}

/** Tools whose cost can be large enough to ask first. The tools in confirm.ts already ask, in their own way, so they are left out. */
// Empty for now: a purchase order costs one heavy unit, far below a tenth of any plan. The mechanism stays, tested, for a tool that costs more.
const COST_CONFIRMED = new Set<string>();

const answer = z.object({ confirmation: z.string().max(100) });
const PHRASE = "RUN";
const tokenField = z.string().max(2000).optional().describe("Only for the second call, when the first call asked for a confirmation and the person agreed: the confirmation_token it gave, unchanged.");
const failure = (text: string) => ({ isError: true as const, content: [{ type: "text" as const, text }] });
const NOTHING = " Nothing was changed and nothing was counted.";

/**
 * For background work (a queued import, a running report): does the company's plan, AS IT IS NOW, still cover the work? The call that started it was
 * counted when it was made, so this only asks whether the usage fits the plan the company is on today. After a cancellation the company is on Free,
 * and work that was only affordable on a paid plan stops here, with a reason, at its next check. Neon is read fresh, never the Durable Object's older copy.
 */
export async function planStillCovers(env: RouterEnv & { COMPANY_BILLING: DurableObjectNamespace<CompanyBilling> }, orgId: string): Promise<{ ok: true } | { ok: false; reason: string }> {
  const stub = companyBillingFor(env.COMPANY_BILLING, { orgId });
  await refreshPlan(stub, env, orgId, true);
  const r = await stub.stillAllowed();
  if (r.allowed) return { ok: true };
  return { ok: false, reason: `The company's plan is now ${r.plan}, and this month's usage is more than that plan allows, so the work was stopped. Nothing more was done.` };
}

export type PlanGuardOptions = { upgradePrompts: boolean };

type Handler = (args: Record<string, unknown>, ctx: ServerContext) => unknown;
type Register = (name: string, config: { inputSchema?: unknown }, handler: Handler) => unknown;

export function limitPlan(
  server: McpServer,
  caller: TenantContext,
  stub: DurableObjectStub<CompanyBilling>,
  env: RouterEnv,
  codec: RequestStateCodec<State>,
  options: PlanGuardOptions,
): void {
  const register = server.registerTool.bind(server) as unknown as Register;
  (server as unknown as { registerTool: Register }).registerTool = (name, config, handler) => {
    const asksFirst = COST_CONFIRMED.has(name) && !CONFIRMED_TOOLS.includes(name);
    const schema = config.inputSchema as z.ZodObject | undefined;
    const withToken = asksFirst && schema ? { ...config, inputSchema: schema.extend({ confirmation_token: tokenField }) } : config;

    return register(name, withToken, async (input, ctx) => {
      const { confirmation_token: token, ...args } = input as Record<string, unknown> & { confirmation_token?: string };
      const cost: Cost | null = costOf(name, args);
      // Fail closed: a tool nobody priced does not run. A test keeps the table and the published tools equal.
      if (!cost) return failure(`This tool is not set up for billing, so it was not run.${NOTHING}`);
      if (cost.calls === 0 && cost.heavy === 0) return handler(args, ctx);

      await refreshPlan(stub, env, caller.orgId);
      const snap = await stub.snapshot();

      // A call that cannot fit is refused at once, without asking the person to confirm something that would be refused anyway.
      const early = decide(snap.plan, snap.usage, cost);
      if (!early.allowed) {
        return { ...failure(limitMessage(snap.plan, early, { canUpgrade: isAdmin(caller), upgradePrompts: options.upgradePrompts })), _meta: { usageLimitReached: true, meter: early.meter } };
      }

      if (asksFirst && needsCostConfirmation(snap.plan, cost)) {
        const confirmed = await checkCostConfirmation(name, args, token, ctx, codec);
        if (confirmed === "ask") return askAboutCost(name, args, ctx, codec, costSentence(snap.plan, snap.usage, cost), clientDeclaresElicitation(ctx));
        if (confirmed !== "yes") return failure(`${confirmed}${NOTHING}`);
      }

      let result = await stub.consume(cost);
      if (result.needs_plan) {
        // The copy went stale between the two calls: read Neon once more and ask again.
        await refreshPlan(stub, env, caller.orgId, true);
        result = await stub.consume(cost);
      }
      if (result.needs_plan) return failure(`Your plan could not be read just now, so the call was not run. Try again in a moment.${NOTHING}`);
      if (!result.decision.allowed) {
        return { ...failure(limitMessage(result.plan, result.decision, { canUpgrade: isAdmin(caller), upgradePrompts: options.upgradePrompts })), _meta: { usageLimitReached: true, meter: result.decision.meter } };
      }
      return handler(args, ctx);
    });
  };
}

type Verdict = "yes" | "ask" | string;

/** Reads the answer to an earlier "do you want to spend this?" question. "yes" proceeds, "ask" means there is no answer yet, anything else is the reason to refuse. */
async function checkCostConfirmation(name: string, args: Record<string, unknown>, token: string | undefined, ctx: ServerContext, codec: RequestStateCodec<State>): Promise<Verdict> {
  const sum = await digest(name, args);
  const state = ctx.mcpReq.requestState<State | string | undefined>();
  if (state !== undefined) {
    if (typeof state !== "object" || state.kind !== KIND.cost || state.tool !== name || state.args !== sum) return "That confirmation was for a different request, so it was not used.";
    const typed = acceptedContent(ctx.mcpReq.inputResponses, "confirm", answer);
    if (!typed) return "The confirmation was declined or not given. Call the tool again to be asked again.";
    return typed.confirmation.trim().toUpperCase() === PHRASE ? "yes" : `What was typed does not match "${PHRASE}".`;
  }
  if (token !== undefined) {
    let sealed: State;
    try {
      sealed = await codec.verify(token, ctx);
    } catch {
      return `That confirmation token is not valid: it is missing a part, was changed, has expired (${CONFIRM_TTL_SECONDS / 60} minutes), or belongs to someone else. Call the tool again without a token to start over.`;
    }
    if (sealed.kind !== KIND.cost || sealed.tool !== name || sealed.args !== sum) return "That confirmation token was for a different request, so it was not used.";
    return "yes";
  }
  return "ask";
}

async function askAboutCost(name: string, args: Record<string, unknown>, ctx: ServerContext, codec: RequestStateCodec<State>, sentence: string, canElicit: boolean) {
  const sum = await digest(name, args);
  if (canElicit) {
    return inputRequired({
      inputRequests: {
        confirm: inputRequired.elicit({
          message: `${sentence} To go ahead, type: ${PHRASE}`,
          requestedSchema: answer.extend({ confirmation: z.string().max(100).describe(`Type ${PHRASE} to confirm`) }),
        }),
      },
      requestState: await codec.mint({ tool: name, args: sum, kind: KIND.cost }, ctx),
    });
  }
  const sealed = await codec.mint({ tool: name, args: sum, kind: KIND.cost }, ctx);
  return {
    ...failure(`Confirmation needed before this runs. ${sentence}${NOTHING} Show this to the person and ask if they want it. Only if they say yes, call ${name} again with exactly the same arguments plus confirmation_token set to: ${sealed}  (it works for ${CONFIRM_TTL_SECONDS / 60} minutes, for this person only).`),
    _meta: { confirmationRequired: true },
  };
}
