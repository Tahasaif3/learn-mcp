// Everything the Worker reads and writes about plans in Neon (Step 20). Plans are a fact about a COMPANY, not about the company's data,
// so they always live in the shared database, whichever database holds the company's orders (the same place the router reads `tenants`).
// Neon is the source of truth; the company's Durable Object holds a copy.
import { connectionFor, type RouterEnv } from "./router";
import { forTenant, withDb } from "./db";
import { isPlanName, type PlanName } from "./billing";
import { planForPrice, type StripeChange } from "./stripe";
import type { PlanStatus } from "./company-billing";

export type PlanRow = { plan: PlanName; status: PlanStatus; version: number };

/** No row means the Free plan, at version 0 (older than any real change). */
export const FREE: PlanRow = { plan: "free", status: "active", version: 0 };

/** The company's plan. `orgId` comes from the verified token (or, in the webhook, from our own records), never from a request body. */
export async function readPlan(env: RouterEnv, orgId: string): Promise<PlanRow> {
  return forTenant(connectionFor(env, "HYPERDRIVE"), orgId, async (db) => {
    const { rows } = await db.query<{ plan: string; status: string; version: string }>(
      "select plan, status, (extract(epoch from updated_at) * 1000)::bigint as version from company_plans where org_id = $1",
      [orgId],
    );
    const r = rows[0];
    if (!r || !isPlanName(r.plan)) return FREE;
    return { plan: r.plan, status: (r.status as PlanStatus) ?? "active", version: Number(r.version) };
  });
}

/** Writes down which company a Checkout session was made for, at the moment the server makes it. The webhook trusts only this record. */
export async function recordCheckout(env: RouterEnv, ctx: { orgId: string; userId: string }, sessionId: string, plan: Exclude<PlanName, "free">): Promise<void> {
  await forTenant(connectionFor(env, "HYPERDRIVE"), ctx.orgId, async (db) => {
    await db.query("insert into billing_checkouts (session_id, org_id, plan, created_by) values ($1, $2, $3, $4)", [sessionId, ctx.orgId, plan, ctx.userId]);
  });
}

export type ApplyResult =
  | { applied: true; orgId: string; plan: PlanRow }
  | { applied: false; reason: "duplicate" | "stale" | "unknown_company" | "unchanged"; orgId?: string };

type Prices = { pro?: string; team?: string };

// What Stripe's subscription status means for us. A status we do not know, or "incomplete", changes nothing.
const statusFor = (stripe: string): { status: PlanStatus; free: boolean } | null => {
  if (stripe === "active" || stripe === "trialing") return { status: "active", free: false };
  if (stripe === "past_due" || stripe === "unpaid") return { status: "past_due", free: false };
  if (stripe === "canceled" || stripe === "incomplete_expired") return { status: "canceled", free: true };
  return null;
};

/**
 * Applies one Stripe event. The company is found ONLY from our own records (the session we recorded, or the subscription we stored),
 * through two functions that return nothing but a company id; metadata on the event is never read. Then, inside one transaction for
 * that company: the event id is stored once (a repeat does nothing), and the plan changes only if no newer event has been applied.
 */
export async function applyStripeChange(env: RouterEnv, change: StripeChange, prices: Prices): Promise<ApplyResult> {
  if (change.kind === "ignored" || change.kind === "refused") return { applied: false, reason: "unchanged" };
  const shared = connectionFor(env, "HYPERDRIVE");

  // The webhook has no signed-in person, so row-level security would hide every row. These two functions are the one narrow way in.
  const orgId = await withDb(shared, async (db) => {
    if (change.kind === "checkout_completed") {
      const { rows } = await db.query<{ org: string | null }>("select billing_company_for_session($1) as org", [change.sessionId]);
      return rows[0]?.org ?? null;
    }
    const { rows } = await db.query<{ org: string | null }>("select billing_company_for_subscription($1) as org", [change.subscriptionId]);
    return rows[0]?.org ?? null;
  });
  if (!orgId) return { applied: false, reason: "unknown_company" };

  return forTenant(shared, orgId, async (db): Promise<ApplyResult> => {
    // Stripe delivers at least once. The primary key makes the second delivery a no-op, even when two arrive at the same moment.
    const stored = await db.query(
      "insert into stripe_events (event_id, org_id, type, stripe_created_at, applied) values ($1, $2, $3, to_timestamp($4), true) on conflict (event_id) do nothing returning event_id",
      [change.eventId, orgId, change.kind, change.created],
    );
    if (stored.rowCount === 0) return { applied: false, reason: "duplicate", orgId };

    const markNotApplied = () => db.query("update stripe_events set applied = false where event_id = $1", [change.eventId]);
    const version = "(extract(epoch from updated_at) * 1000)::bigint";

    if (change.kind === "checkout_completed") {
      const { rows: asked } = await db.query<{ plan: string }>("select plan from billing_checkouts where session_id = $1", [change.sessionId]);
      const plan = asked[0]?.plan;
      if (!plan || !isPlanName(plan)) {
        await markNotApplied();
        return { applied: false, reason: "unchanged", orgId };
      }
      // An upsert that only wins when no NEWER event has been applied to this company.
      const { rows } = await db.query<{ plan: string; status: string; version: string }>(
        `insert into company_plans (org_id, plan, status, stripe_customer_id, stripe_subscription_id, last_event_at, updated_at)
         values ($1, $2, 'active', $3, $4, to_timestamp($5), clock_timestamp())
         on conflict (org_id) do update set plan = excluded.plan, status = 'active',
           stripe_customer_id = coalesce(excluded.stripe_customer_id, company_plans.stripe_customer_id),
           stripe_subscription_id = coalesce(excluded.stripe_subscription_id, company_plans.stripe_subscription_id),
           last_event_at = excluded.last_event_at, updated_at = clock_timestamp()
         where company_plans.last_event_at is null or company_plans.last_event_at <= excluded.last_event_at
         returning plan, status, ${version} as version`,
        [orgId, plan, change.customerId, change.subscriptionId, change.created],
      );
      if (!rows[0]) {
        await markNotApplied();
        return { applied: false, reason: "stale", orgId };
      }
      return { applied: true, orgId, plan: { plan: rows[0].plan as PlanName, status: rows[0].status as PlanStatus, version: Number(rows[0].version) } };
    }

    // The other three events change a company that already has a row (it was found through its subscription).
    let plan: PlanName | null = null;
    let status: PlanStatus | null = null;
    if (change.kind === "subscription_updated") {
      const s = statusFor(change.status);
      if (!s) {
        await markNotApplied();
        return { applied: false, reason: "unchanged", orgId };
      }
      status = s.status;
      plan = s.free ? "free" : planForPrice(change.priceId, prices);
    } else if (change.kind === "subscription_deleted") {
      status = "canceled";
      plan = "free";
    } else {
      status = "past_due"; // payment_failed: the limits stay while Stripe retries the payment
    }
    const { rows } = await db.query<{ plan: string; status: string; version: string }>(
      `update company_plans set plan = coalesce($2, plan), status = $3, last_event_at = to_timestamp($4), updated_at = clock_timestamp()
       where org_id = $1 and (last_event_at is null or last_event_at <= to_timestamp($4))
       returning plan, status, ${version} as version`,
      [orgId, plan, status, change.created],
    );
    if (!rows[0]) {
      await markNotApplied();
      return { applied: false, reason: "stale", orgId };
    }
    return { applied: true, orgId, plan: { plan: rows[0].plan as PlanName, status: rows[0].status as PlanStatus, version: Number(rows[0].version) } };
  });
}
