// The two plan tools (Step 20). get_my_plan only reads. upgrade_plan only STARTS a purchase: it makes a Stripe Checkout page and hands
// the address to the person. It never changes a plan: the plan changes when Stripe's webhook says the payment happened (stripe-webhook.ts).
import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import { inputRequired, type McpServer, type RequestStateCodec } from "@modelcontextprotocol/server";
import { z } from "zod";
import { PLANS, PLAN_NAMES, resetsOn, type PlanName } from "./billing";
import { recordCheckout } from "./billing-store";
import type { CompanyBilling } from "./company-billing";
import { KIND, clientDeclaresElicitation, digest, type State } from "./confirm";
import { refreshPlan } from "./plan-guard";
import type { RouterEnv } from "./router";
import { createCheckoutSession } from "./stripe";
import { isAdmin, type TenantContext } from "./tenant";
import { UI } from "./widgets";

const failure = (text: string) => ({ isError: true as const, content: [{ type: "text" as const, text }] });

export type BillingEnv = RouterEnv & {
  STRIPE_SECRET_KEY?: string;
  STRIPE_PRICE_PRO?: string;
  STRIPE_PRICE_TEAM?: string;
  BETTER_AUTH_URL: string;
};

const meter = z.object({ used: z.number(), limit: z.number(), percent: z.number() });
const pct = (used: number, limit: number) => Math.round((used / limit) * 1000) / 10;

export function registerBillingTools(
  server: McpServer,
  caller: TenantContext,
  stub: DurableObjectStub<CompanyBilling>,
  env: BillingEnv,
  codec: RequestStateCodec<State>,
  options: { upgradePrompts: boolean; fetcher?: typeof fetch },
): void {
  registerAppTool(
    server,
    "get_my_plan",
    {
      title: "My plan and usage",
      description:
        "Show which plan your company is on (Free, Pro or Team) and how much of this month's limits it has used: ordinary calls and heavy calls (reports, bulk imports and search by meaning). " +
        "Use it for questions like 'what plan are we on', 'how many calls do we have left', 'how much of our limit have we used' or 'when does our usage reset'. " +
        "It costs nothing and is never counted against the limit. It does not change anything: it has no checkout.",
      inputSchema: z.strictObject({}),
      outputSchema: z.object({
        plan: z.enum(PLAN_NAMES),
        status: z.string(),
        price_usd: z.number(),
        calls: meter,
        heavy: meter,
        period: z.string(),
        resets_on: z.string(),
        can_upgrade: z.boolean(),
        upgrade_prompts: z.boolean(),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: UI.planStatus } },
    },
    async () => {
      await refreshPlan(stub, env, caller.orgId);
      const s = await stub.snapshot();
      const p = PLANS[s.plan];
      const structured = {
        plan: s.plan,
        status: s.status,
        price_usd: p.price_usd,
        calls: { used: s.usage.calls, limit: p.calls, percent: pct(s.usage.calls, p.calls) },
        heavy: { used: s.usage.heavy, limit: p.heavy, percent: pct(s.usage.heavy, p.heavy) },
        period: s.usage.period,
        resets_on: resetsOn(s.usage.period),
        can_upgrade: isAdmin(caller),
        upgrade_prompts: options.upgradePrompts,
      };
      return {
        content: [
          {
            type: "text",
            text: `Your company is on the ${s.plan} plan (${s.status}). This month (${s.usage.period}) it has used ${s.usage.calls} of ${p.calls} calls and ${s.usage.heavy} of ${p.heavy} heavy calls. Usage starts again on ${structured.resets_on}.`,
          },
        ],
        structuredContent: structured,
      };
    },
  );

  // With upgrade prompts off (a ChatGPT listing) the tool is not published at all, so the model cannot offer it.
  if (!options.upgradePrompts) return;

  server.registerTool(
    "upgrade_plan",
    {
      title: "Upgrade the company plan",
      description:
        "Start an upgrade of your company's plan to Pro or Team. Only a company owner or admin can use it. It does not change the plan and it takes no payment itself: it opens a secure Stripe payment page " +
        "(test mode) where the person pays, and the plan changes only after Stripe confirms the payment. Use it when the person says they want to upgrade, or after a usage limit was reached and they agree to upgrade. " +
        "Then tell them to check get_my_plan.",
      inputSchema: z.strictObject({ plan: z.enum(["pro", "team"]).describe("The plan to upgrade to.") }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    },
    async ({ plan }, ctx) => {
      // The role is read from the database on every request. A member (or a removed admin) is refused here, whatever the model was told.
      if (!isAdmin(caller)) return failure("403 Forbidden: only a company owner or admin can change the plan. Ask one of them. Nothing was changed.");
      const target = plan as Exclude<PlanName, "free">;
      const sum = await digest("upgrade_plan", { plan });

      // Second round of the elicitation: the person came back from the payment page. No new session is made.
      const state = ctx.mcpReq.requestState<State | string | undefined>();
      if (state !== undefined) {
        if (typeof state !== "object" || state.kind !== KIND.upgrade || state.tool !== "upgrade_plan" || state.args !== sum) return failure("That upgrade step was for a different request, so it was not used. Nothing was changed.");
        return {
          content: [{ type: "text", text: "Thanks. The plan changes only once Stripe confirms the payment, usually within a few seconds. Call get_my_plan to see it. If it still says the old plan in a minute, the payment did not finish." }],
        };
      }

      const price = target === "pro" ? env.STRIPE_PRICE_PRO : env.STRIPE_PRICE_TEAM;
      if (!price) return failure("This plan is not set up for payment on this server yet. Nothing was changed.");
      const base = env.BETTER_AUTH_URL;
      const session = await createCheckoutSession(options.fetcher ?? fetch, env.STRIPE_SECRET_KEY, {
        priceId: price,
        successUrl: `${base}/billing/done`,
        cancelUrl: `${base}/billing/cancelled`,
        clientReferenceId: caller.orgId,
      });
      if (!session.ok) return failure(`${session.error} Nothing was changed.`);
      // Written down NOW, by the server, for this company. The webhook finds the company from this record and from nothing Stripe's event says.
      await recordCheckout(env, caller, session.id, target);

      const message = `Pay for the ${target === "pro" ? "Pro" : "Team"} plan ($${PLANS[target].price_usd} a month, Stripe test mode). The card is typed on Stripe's page, never in this chat.`;
      if (clientDeclaresElicitation(ctx)) {
        return inputRequired({
          inputRequests: { checkout: inputRequired.elicitUrl({ message, url: session.url }) },
          requestState: await codec.mint({ tool: "upgrade_plan", args: sum, kind: KIND.upgrade }, ctx),
        });
      }
      // A client that cannot open a payment page for us gets the plain link.
      return {
        content: [{ type: "text", text: `${message} Open this link to pay: ${session.url}  The plan changes only after Stripe confirms the payment. Then call get_my_plan.` }],
        structuredContent: { checkout_url: session.url },
      };
    },
  );
}
