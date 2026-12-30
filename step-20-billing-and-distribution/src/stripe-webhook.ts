// POST /stripe/webhook (Step 20). Stripe calls this itself, with no signed-in person, so what it sends is trusted only after the signature
// is proven. It then does three things, in this order: verify, find the company from OUR OWN records, apply the event once.
import { applyStripeChange } from "./billing-store";
import { companyBillingFor } from "./user-state-client";
import { interpretEvent, verifyStripeSignature } from "./stripe";
import type { BillingEnv } from "./billing-tools";

type WebhookEnv = BillingEnv & { STRIPE_WEBHOOK_SECRET?: string; COMPANY_BILLING: DurableObjectNamespace<import("./company-billing").CompanyBilling> };

const reply = (status: number, body: Record<string, unknown>) => Response.json(body, { status });

export async function handleStripeWebhook(request: Request, env: WebhookEnv, nowSeconds: number = Math.floor(Date.now() / 1000)): Promise<Response> {
  if (request.method !== "POST") return reply(405, { error: "POST only" });
  // No secret, no webhook: it never runs unverified because someone forgot to set it.
  if (!env.STRIPE_WEBHOOK_SECRET) return reply(503, { error: "webhook not configured" });
  if (!env.STRIPE_SECRET_KEY?.startsWith("sk_test_")) return reply(503, { error: "test mode only" });

  const raw = await request.text(); // the exact bytes Stripe signed
  if (raw.length > 512 * 1024) return reply(413, { error: "too large" });
  if (!(await verifyStripeSignature(raw, request.headers.get("stripe-signature"), env.STRIPE_WEBHOOK_SECRET, nowSeconds))) return reply(400, { error: "bad signature" });

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return reply(400, { error: "not json" });
  }
  const change = interpretEvent(parsed);
  if (change.kind === "refused") return reply(400, { error: change.reason });
  if (change.kind === "ignored") return reply(200, { received: true, applied: false });

  let result;
  try {
    result = await applyStripeChange(env, change, { pro: env.STRIPE_PRICE_PRO, team: env.STRIPE_PRICE_TEAM });
  } catch {
    // Not applied (the whole transaction rolled back, the event id included), so Stripe's retry will try again.
    return reply(500, { error: "could not apply" });
  }
  if (result.applied) {
    // Push the new plan to the company's Durable Object. If this fails the copy heals itself within five minutes by reading Neon.
    try {
      await companyBillingFor(env.COMPANY_BILLING, { orgId: result.orgId }).setPlan(result.plan.plan, result.plan.status, result.plan.version);
    } catch {
      /* the copy is refreshed from Neon on its next read */
    }
  }
  return reply(200, { received: true, applied: result.applied, ...(result.applied ? {} : { reason: result.reason }) });
}
