// One object per company (Step 20), named org:<orgId> from the VERIFIED company, never from tool input. It holds two things:
//   1. the company's plan as it last heard it (Neon is the source of truth; this is a copy that the webhook and the Worker keep fresh), and
//   2. the usage of the current month: calls and heavy calls.
// It is the one place that counts, and a Durable Object runs one request at a time, so twenty calls at once cannot pass a limit:
// the twentieth waits for the nineteenth to be counted.
import { DurableObject } from "cloudflare:workers";
import { readPlan } from "./billing-store";
import type { RouterEnv } from "./router";
import { PLANS, decide, isPlanName, usageFor, type Cost, type Decision, type PlanName, type Usage } from "./billing";

export type PlanStatus = "active" | "past_due" | "canceled";

/** How old the copy of the plan may get before the Worker reads Neon again. A missed push from the webhook heals within this time. */
export const PLAN_COPY_MAX_AGE_MS = 5 * 60 * 1000;

type StoredPlan = { plan: PlanName; status: PlanStatus; version: number; syncedAt: number };

export type BillingSnapshot = { plan: PlanName; status: PlanStatus; usage: Usage; known: boolean };

export type ConsumeResult = { needs_plan: true } | { needs_plan?: false; decision: Decision; plan: PlanName; status: PlanStatus };

export class CompanyBilling extends DurableObject<Env> {
  private async plan(): Promise<StoredPlan | null> {
    const p = await this.ctx.storage.get<StoredPlan>("plan");
    return p && isPlanName(p.plan) ? p : null;
  }

  /**
   * Remembers the plan. `version` is when Neon last changed the company's plan (its updated_at in milliseconds, 0 for "no row yet, Free").
   * An update with an older version than the one already held is ignored, so a slow read of Neon can never undo a newer webhook push.
   */
  async setPlan(plan: PlanName, status: PlanStatus, version: number, now: number = Date.now()): Promise<{ plan: PlanName; status: PlanStatus }> {
    const held = await this.plan();
    if (held && version < held.version) {
      // The copy is newer than what was offered: keep it, but it is still fresh.
      await this.ctx.storage.put("plan", { ...held, syncedAt: now });
      return { plan: held.plan, status: held.status };
    }
    await this.ctx.storage.put("plan", { plan, status, version, syncedAt: now } satisfies StoredPlan);
    return { plan, status };
  }

  /**
   * Makes sure this object holds a plan copy that is not too old, reading Neon when it does not. The read happens INSIDE the object, behind
   * blockConcurrencyWhile, so twenty calls arriving together cause one read, not twenty. `orgId` is the verified company; the object also
   * refuses a company that is not the one it is named for.
   */
  async ensureFresh(orgId: string, force = false): Promise<void> {
    if (!force && (await this.isFresh())) return;
    const name = this.ctx.id.name;
    if (name !== undefined && name !== `org:${orgId}`) throw new Error("This billing object belongs to another company.");
    await this.ctx.blockConcurrencyWhile(async () => {
      // Another call may have synced while this one waited for the gate.
      if (!force && (await this.isFresh())) return;
      const row = await readPlan(this.env as unknown as RouterEnv, orgId);
      await this.setPlan(row.plan, row.status, row.version);
    });
  }

  /** True when a plan copy is held and is not older than five minutes. */
  async isFresh(now: number = Date.now()): Promise<boolean> {
    const held = await this.plan();
    return held !== null && now - held.syncedAt <= PLAN_COPY_MAX_AGE_MS;
  }

  /** What the company is on and has used this month. `known` is false when no plan copy has been stored yet. */
  async snapshot(now: number = Date.now()): Promise<BillingSnapshot> {
    const held = await this.plan();
    const usage = usageFor(await this.ctx.storage.get<Usage>("usage"), new Date(now));
    return { plan: held?.plan ?? "free", status: held?.status ?? "active", usage, known: held !== null };
  }

  /**
   * Counts a call that costs `cost`, or refuses it. When there is no copy of the plan, or it is older than five minutes, it says
   * `needs_plan` and counts nothing: the Worker reads Neon, calls setPlan and asks again. Nothing is counted for a refused call.
   */
  async consume(cost: Cost, now: number = Date.now()): Promise<ConsumeResult> {
    const held = await this.plan();
    if (!held || now - held.syncedAt > PLAN_COPY_MAX_AGE_MS) return { needs_plan: true };
    const usage = usageFor(await this.ctx.storage.get<Usage>("usage"), new Date(now));
    const decision = decide(held.plan, usage, cost);
    if (decision.allowed) await this.ctx.storage.put("usage", decision.usage);
    return { decision, plan: held.plan, status: held.status };
  }

  /**
   * Checks, without counting, whether the company's CURRENT plan still has room for work that is about to run. Background work asks this
   * right before its consequential step, because the plan may have changed since the call that started it (a cancellation, a downgrade).
   * The work was already counted when it was asked for, so this only asks whether the usage fits the plan the company is on now.
   */
  async stillAllowed(now: number = Date.now()): Promise<{ allowed: boolean; plan: PlanName; known: boolean; reason?: "over_plan" }> {
    const held = await this.plan();
    if (!held) return { allowed: false, plan: "free", known: false };
    const usage = usageFor(await this.ctx.storage.get<Usage>("usage"), new Date(now));
    // Not decide(): that lets a call that costs nothing through. This asks the other question: is the usage ALREADY above what this plan allows?
    const limits = PLANS[held.plan];
    const over = usage.calls > limits.calls || usage.heavy > limits.heavy;
    return over ? { allowed: false, plan: held.plan, known: true, reason: "over_plan" } : { allowed: true, plan: held.plan, known: true };
  }
}
