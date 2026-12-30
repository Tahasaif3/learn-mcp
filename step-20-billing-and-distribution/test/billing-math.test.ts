import { describe, expect, it } from "vitest";
import {
  PLANS,
  TOOL_COST,
  costOf,
  costSentence,
  decide,
  importUnits,
  limitMessage,
  needsCostConfirmation,
  periodOf,
  resetsOn,
  usageFor,
  type Usage,
} from "../src/billing";
import { createCheckoutSession, interpretEvent, planForPrice, signStripeBody, verifyStripeSignature } from "../src/stripe";

// Pure tests: no database, no network. The plans, the cost of each tool, the month rollover, Stripe's signature and the events we act on.

const fresh = (calls = 0, heavy = 0): Usage => ({ period: "2026-12", calls, heavy });

describe("the plans and the month", () => {
  it("has three plans that grow with the price", () => {
    expect(PLANS.free.price_usd).toBe(0);
    expect(PLANS.pro.calls).toBeGreaterThan(PLANS.free.calls);
    expect(PLANS.team.calls).toBeGreaterThan(PLANS.pro.calls);
    expect(PLANS.team.heavy).toBeGreaterThan(PLANS.pro.heavy);
  });

  it("names the month in UTC and says when it starts again, across a year end", () => {
    expect(periodOf(new Date("2026-12-31T23:59:59Z"))).toBe("2026-12");
    expect(periodOf(new Date("2027-01-01T00:00:00Z"))).toBe("2027-01");
    expect(resetsOn("2026-12")).toBe("2027-01-01");
    expect(resetsOn("2026-03")).toBe("2026-04-01");
  });

  it("starts a fresh month by comparing the stored month with today's, with no alarm", () => {
    const stored = fresh(400, 15);
    expect(usageFor(stored, new Date("2026-12-30T10:00:00Z"))).toEqual(stored);
    expect(usageFor(stored, new Date("2027-01-02T10:00:00Z"))).toEqual({ period: "2027-01", calls: 0, heavy: 0 });
    expect(usageFor(null, new Date("2026-12-30T10:00:00Z"))).toEqual({ period: "2026-12", calls: 0, heavy: 0 });
  });
});

describe("what each call costs", () => {
  it("counts an ordinary tool as one call and the two plan tools as free of charge", () => {
    expect(costOf("list_orders")).toEqual({ calls: 1, heavy: 0 });
    expect(costOf("get_kpi_summary")).toEqual({ calls: 1, heavy: 0 });
    expect(costOf("get_my_plan")).toEqual({ calls: 0, heavy: 0 });
    expect(costOf("upgrade_plan")).toEqual({ calls: 0, heavy: 0 });
  });

  it("refuses a tool that is not in the table (null), including names that exist on every object", () => {
    expect(costOf("a_tool_nobody_wrote")).toBeNull();
    expect(costOf("constructor")).toBeNull();
    expect(costOf("__proto__")).toBeNull();
    expect(costOf("toString")).toBeNull();
  });

  it("counts a report as one heavy unit for each month it covers", () => {
    expect(costOf("start_sales_report", {})).toEqual({ calls: 1, heavy: 12 });
    expect(costOf("start_sales_report", { years: 1 })).toEqual({ calls: 1, heavy: 12 });
    expect(costOf("generate_sales_report", { years: 3 })).toEqual({ calls: 1, heavy: 36 });
    // A strange value never makes the cost smaller than a year.
    expect(costOf("start_sales_report", { years: -5 })).toEqual({ calls: 1, heavy: 12 });
    expect(costOf("start_sales_report", { years: "3" })).toEqual({ calls: 1, heavy: 12 });
  });

  it("counts an import as one heavy unit for each 100 rows, rounded up, and never less than one", () => {
    const csv = (rows: number) => ["order_ref,customer_id", ...Array.from({ length: rows }, (_, i) => `r${i},1`)].join("\n");
    expect(importUnits({ csv: csv(1) })).toBe(1);
    expect(importUnits({ csv: csv(100) })).toBe(1);
    expect(importUnits({ csv: csv(101) })).toBe(2);
    expect(importUnits({ csv: csv(350) })).toBe(4);
    expect(importUnits({ csv: "" })).toBe(1);
    expect(importUnits({})).toBe(1);
    expect(costOf("bulk_import_orders", { csv: csv(250) })).toEqual({ calls: 1, heavy: 3 });
  });

  it("counts the two Workers AI tools as one heavy unit each", () => {
    expect(costOf("search_sales_policy")).toEqual({ calls: 1, heavy: 1 });
    expect(costOf("find_products")).toEqual({ calls: 1, heavy: 1 });
  });

  it("has an entry for every tool in the scope table, so no tool can be added as free of charge by mistake", async () => {
    const { TOOL_SCOPE } = await import("../src/scopes");
    const missing = Object.keys(TOOL_SCOPE).filter((t) => !(t in TOOL_COST));
    expect(missing).toEqual([]);
  });
});

describe("deciding whether a call fits", () => {
  it("lets a call in and returns the new counters without changing the old ones", () => {
    const before = fresh(10, 2);
    const d = decide("free", before, { calls: 1, heavy: 1 });
    expect(d).toEqual({ allowed: true, usage: { period: "2026-12", calls: 11, heavy: 3 } });
    expect(before).toEqual(fresh(10, 2));
  });

  it("allows the very last call of the month and refuses the next one", () => {
    expect(decide("free", fresh(PLANS.free.calls - 1, 0), { calls: 1, heavy: 0 }).allowed).toBe(true);
    const d = decide("free", fresh(PLANS.free.calls, 0), { calls: 1, heavy: 0 });
    expect(d).toMatchObject({ allowed: false, meter: "calls", used: 500, limit: 500, resets_on: "2027-01-01" });
  });

  it("refuses a heavy call that would pass the heavy limit, even when ordinary calls are left", () => {
    const d = decide("free", fresh(5, 15), { calls: 1, heavy: 12 });
    expect(d).toMatchObject({ allowed: false, meter: "heavy", used: 15, limit: 20, asked: 12 });
    // A smaller heavy call still fits.
    expect(decide("free", fresh(5, 15), { calls: 1, heavy: 5 }).allowed).toBe(true);
  });

  it("never refuses a call that costs nothing, even with every meter full", () => {
    expect(decide("free", fresh(500, 20), { calls: 0, heavy: 0 }).allowed).toBe(true);
  });

  it("the same usage is allowed on a bigger plan: limits are per plan", () => {
    const usage = fresh(500, 20);
    expect(decide("free", usage, { calls: 1, heavy: 0 }).allowed).toBe(false);
    expect(decide("pro", usage, { calls: 1, heavy: 0 }).allowed).toBe(true);
  });
});

describe("asking before a costly call", () => {
  it("asks for a heavy call that uses a tenth of the monthly heavy limit or more, and never for one unit", () => {
    // Free: a tenth of 20 is 2.
    expect(needsCostConfirmation("free", { calls: 1, heavy: 1 })).toBe(false);
    expect(needsCostConfirmation("free", { calls: 1, heavy: 2 })).toBe(true);
    expect(needsCostConfirmation("free", { calls: 1, heavy: 12 })).toBe(true);
    // Pro: a tenth of 300 is 30, so a year-long report does not ask but a three-year one does.
    expect(needsCostConfirmation("pro", { calls: 1, heavy: 12 })).toBe(false);
    expect(needsCostConfirmation("pro", { calls: 1, heavy: 36 })).toBe(true);
    expect(needsCostConfirmation("team", { calls: 1, heavy: 36 })).toBe(false);
  });

  it("says in plain words how much the call uses and how much would be left", () => {
    expect(costSentence("free", fresh(10, 3), { calls: 1, heavy: 12 })).toBe(
      "This uses 12 of your 20 heavy calls this month on the Free plan. You have used 3 so far, so 5 would be left.",
    );
  });
});

describe("the message of a refused call", () => {
  const d = decide("free", fresh(500, 0), { calls: 1, heavy: 0 });
  if (d.allowed) throw new Error("setup");

  it("tells an owner or admin how to upgrade, and a member who to ask", () => {
    expect(limitMessage("free", d, { canUpgrade: true, upgradePrompts: true })).toContain("ask me to upgrade the plan");
    expect(limitMessage("free", d, { canUpgrade: false, upgradePrompts: true })).toContain("Ask a company owner or admin");
  });

  it("says when the count starts again and that nothing changed", () => {
    const m = limitMessage("free", d, { canUpgrade: true, upgradePrompts: true });
    expect(m).toContain("2027-01-01");
    expect(m).toContain("Nothing was changed");
    expect(m).toContain("500 of its 500 calls");
  });

  it("with upgrade prompts off (a ChatGPT listing) keeps the limit but never mentions an upgrade, a plan to buy or a payment", () => {
    const m = limitMessage("free", d, { canUpgrade: true, upgradePrompts: false });
    expect(m).not.toMatch(/upgrade|bigger plan|payment|buy|price|checkout/i);
    expect(m).toContain("2027-01-01");
  });

  it("does not send the largest plan to a bigger one that does not exist", () => {
    const t = decide("team", fresh(PLANS.team.calls, 0), { calls: 1, heavy: 0 });
    if (t.allowed) throw new Error("setup");
    expect(limitMessage("team", t, { canUpgrade: true, upgradePrompts: true })).toContain("largest plan");
  });
});

describe("Stripe's signature", () => {
  const secret = "whsec_test_secret_value";
  const body = JSON.stringify({ id: "evt_1", hello: "world" });
  const now = 1_800_000_000;

  it("accepts a body signed the way Stripe signs it", async () => {
    const header = await signStripeBody(body, secret, now);
    expect(await verifyStripeSignature(body, header, secret, now)).toBe(true);
  });

  it("refuses a changed body, a wrong secret, a missing secret and a missing header", async () => {
    const header = await signStripeBody(body, secret, now);
    expect(await verifyStripeSignature(body + " ", header, secret, now)).toBe(false);
    expect(await verifyStripeSignature(body, header, "whsec_other", now)).toBe(false);
    expect(await verifyStripeSignature(body, header, undefined, now)).toBe(false);
    expect(await verifyStripeSignature(body, header, "", now)).toBe(false);
    expect(await verifyStripeSignature(body, null, secret, now)).toBe(false);
  });

  it("refuses a timestamp more than five minutes from now, in either direction", async () => {
    const old = await signStripeBody(body, secret, now - 301);
    const future = await signStripeBody(body, secret, now + 301);
    const edge = await signStripeBody(body, secret, now - 300);
    expect(await verifyStripeSignature(body, old, secret, now)).toBe(false);
    expect(await verifyStripeSignature(body, future, secret, now)).toBe(false);
    expect(await verifyStripeSignature(body, edge, secret, now)).toBe(true);
  });

  it("refuses a timestamp that was swapped after signing", async () => {
    const header = await signStripeBody(body, secret, now - 10);
    expect(await verifyStripeSignature(body, header.replace(`t=${now - 10}`, `t=${now}`), secret, now)).toBe(false);
  });

  it("refuses broken headers, and accepts one good signature among several", async () => {
    for (const bad of ["", "garbage", "t=abc,v1=00", `t=${now}`, `t=${now},v1=nothex`, `v1=${"0".repeat(64)}`, `t=${now},v1=`]) {
      expect(await verifyStripeSignature(body, bad, secret, now), bad).toBe(false);
    }
    const good = await signStripeBody(body, secret, now);
    const withExtra = `${good},v1=${"0".repeat(64)},v0=${"1".repeat(64)}`;
    expect(await verifyStripeSignature(body, withExtra, secret, now)).toBe(true);
  });
});

describe("the Stripe events we act on", () => {
  const event = (type: string, object: unknown, extra: Record<string, unknown> = {}) => ({
    id: "evt_100", type, created: 1_800_000_000, livemode: false, data: { object }, ...extra,
  });

  it("reads a completed Checkout into the session and the subscription, and never names a company", () => {
    const c = interpretEvent(event("checkout.session.completed", { id: "cs_test_1", customer: "cus_1", subscription: "sub_1", metadata: { org_id: "org-b" } }));
    expect(c).toEqual({ kind: "checkout_completed", eventId: "evt_100", created: 1_800_000_000, sessionId: "cs_test_1", customerId: "cus_1", subscriptionId: "sub_1" });
    expect(JSON.stringify(c)).not.toContain("org-b");
  });

  it("reads a subscription update with its status and price, and a deletion", () => {
    const u = interpretEvent(event("customer.subscription.updated", { id: "sub_1", status: "active", items: { data: [{ price: { id: "price_pro" } }] } }));
    expect(u).toMatchObject({ kind: "subscription_updated", subscriptionId: "sub_1", status: "active", priceId: "price_pro" });
    expect(interpretEvent(event("customer.subscription.deleted", { id: "sub_1", status: "canceled" }))).toMatchObject({ kind: "subscription_deleted", subscriptionId: "sub_1" });
  });

  it("reads a failed payment by its subscription, and ignores a failed payment that has none", () => {
    expect(interpretEvent(event("invoice.payment_failed", { subscription: "sub_1" }))).toMatchObject({ kind: "payment_failed", subscriptionId: "sub_1" });
    expect(interpretEvent(event("invoice.payment_failed", { subscription: null }))).toMatchObject({ kind: "ignored" });
  });

  it("refuses a live-mode event whatever it says, and a malformed one", () => {
    expect(interpretEvent(event("checkout.session.completed", { id: "cs_live" }, { livemode: true }))).toEqual({ kind: "refused", reason: "live_mode" });
    expect(interpretEvent({ nonsense: true })).toEqual({ kind: "refused", reason: "malformed" });
    expect(interpretEvent(null)).toEqual({ kind: "refused", reason: "malformed" });
    expect(interpretEvent(event("checkout.session.completed", { no: "id" }))).toEqual({ kind: "refused", reason: "malformed" });
  });

  it("ignores an event type it does not act on", () => {
    expect(interpretEvent(event("charge.refunded", { id: "ch_1" }))).toEqual({ kind: "ignored", eventId: "evt_100", type: "charge.refunded" });
  });

  it("maps a price to a plan only for the two configured prices, and never guesses", () => {
    const prices = { pro: "price_pro", team: "price_team" };
    expect(planForPrice("price_pro", prices)).toBe("pro");
    expect(planForPrice("price_team", prices)).toBe("team");
    expect(planForPrice("price_other", prices)).toBeNull();
    expect(planForPrice(null, prices)).toBeNull();
    expect(planForPrice("price_pro", {})).toBeNull();
  });
});

describe("making a Checkout session", () => {
  const input = { priceId: "price_pro", successUrl: "https://x.example/billing/done", cancelUrl: "https://x.example/billing/cancelled", clientReferenceId: "ref" };

  it("refuses a key that is not a test key, and a missing key, before any request is made", async () => {
    let calls = 0;
    const fetcher = (async () => { calls++; return new Response("{}"); }) as unknown as typeof fetch;
    expect(await createCheckoutSession(fetcher, "sk_live_abc", input)).toMatchObject({ ok: false });
    expect(await createCheckoutSession(fetcher, undefined, input)).toMatchObject({ ok: false });
    expect(calls).toBe(0);
  });

  it("asks Stripe for a subscription Checkout with the price, and returns Stripe's page address", async () => {
    let seen: { url: string; body: string; auth: string } | null = null;
    const fetcher = (async (url: string, init: RequestInit) => {
      seen = { url, body: String(init.body), auth: String((init.headers as Record<string, string>).authorization) };
      return Response.json({ id: "cs_test_9", url: "https://checkout.stripe.com/c/pay/cs_test_9" });
    }) as unknown as typeof fetch;
    const r = await createCheckoutSession(fetcher, "sk_test_abc", input);
    expect(r).toEqual({ ok: true, id: "cs_test_9", url: "https://checkout.stripe.com/c/pay/cs_test_9" });
    expect(seen!.url).toBe("https://api.stripe.com/v1/checkout/sessions");
    expect(seen!.auth).toBe("Bearer sk_test_abc");
    const form = new URLSearchParams(seen!.body);
    expect(form.get("mode")).toBe("subscription");
    expect(form.get("line_items[0][price]")).toBe("price_pro");
    // The request holds no card field of any kind: the card is typed on Stripe's page.
    expect([...form.keys()].join(" ")).not.toMatch(/card|number|cvc|exp/i);
  });

  it("returns a plain error, and no session, when Stripe refuses, fails or answers oddly", async () => {
    const refuse = (async () => new Response("{}", { status: 400 })) as unknown as typeof fetch;
    const odd = (async () => Response.json({ id: "cs_1" })) as unknown as typeof fetch;
    const down = (async () => { throw new Error("network"); }) as unknown as typeof fetch;
    for (const f of [refuse, odd, down]) expect(await createCheckoutSession(f, "sk_test_abc", input)).toMatchObject({ ok: false });
  });
});
