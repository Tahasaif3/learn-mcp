import { env } from "cloudflare:workers";
import { runInDurableObject } from "cloudflare:test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { periodOf, resetsOn, TOOL_COST } from "../src/billing";
import type { CompanyBilling } from "../src/company-billing";
import { forTenant, withDb } from "../src/db";
import { planStillCovers } from "../src/plan-guard";
import { removeCompanies, seedCompany } from "../src/seed";
import { signStripeBody } from "../src/stripe";
import { makeEnvelope } from "../src/tenant";
import { companyBillingFor } from "../src/user-state-client";
import { client, send, signIn, type TestUser } from "./helpers";

// Billing attack tests (Step 20), against the real Neon branch, the real Durable Objects and signed webhook requests. Stripe is never called:
// a test writes the "this session was made for this company" record itself, which is exactly what upgrade_plan does when it makes a session.

const bindings = env as unknown as {
  DB: D1Database;
  DATABASE_URL: string;
  CONNECTOR_DATABASE_URL: string;
  COMPANY_BILLING: DurableObjectNamespace<CompanyBilling>;
  STRIPE_WEBHOOK_SECRET: string;
  STRIPE_PRICE_PRO: string;
  STRIPE_PRICE_TEAM: string;
  SALES_REPORT: Workflow<import("../src/reports").ReportParams>;
};
const companies: string[] = [];

type Result = { result: { isError?: boolean; content: { text: string }[]; structuredContent?: any; _meta?: any } }; // eslint-disable-line @typescript-eslint/no-explicit-any
const call = (u: TestUser, name: string, args: Record<string, unknown> = {}) => client(u).call(name, args) as Promise<Result>;
const text = (r: Result) => r.result.content[0]!.text;
const owner = <T>(work: Parameters<typeof withDb<T>>[1]) => withDb(bindings.DATABASE_URL, work);
const stubOf = (u: { orgId: string }) => companyBillingFor(bindings.COMPANY_BILLING, u);

async function newCompany(): Promise<TestUser> {
  const u = await signIn();
  companies.push(u.orgId);
  return u;
}
async function joinAs(o: TestUser, role: "admin" | "member"): Promise<TestUser> {
  const user = await signIn();
  await bindings.DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, ?4, ?5)").bind(crypto.randomUUID(), o.orgId, user.userId, role, new Date().toISOString()).run();
  return signIn(user.email, o.orgId);
}

/** What upgrade_plan writes when it makes a Checkout session: the session, the company it was made for, the plan. */
const recordSession = (u: TestUser, sessionId: string, plan: "pro" | "team") =>
  owner((db) => db.query("insert into billing_checkouts (session_id, org_id, plan, created_by) values ($1, $2, $3, $4)", [sessionId, u.orgId, plan, u.userId]));

let eventNo = 0;
const event = (type: string, object: Record<string, unknown>, created: number, id = `evt_test_${Date.now()}_${eventNo++}`) => ({ id, type, created, livemode: false, data: { object } });
const completed = (sessionId: string, subscriptionId: string, created: number, metadata: Record<string, string> = {}, id?: string) =>
  event("checkout.session.completed", { id: sessionId, customer: `cus_${subscriptionId}`, subscription: subscriptionId, metadata }, created, id);

/** Posts an event to the webhook, signed the way Stripe signs (or not, or wrongly, when a test says so). */
async function post(body: unknown, options: { secret?: string; timestamp?: number; header?: string | null } = {}) {
  const raw = JSON.stringify(body);
  const header = options.header !== undefined ? options.header : await signStripeBody(raw, options.secret ?? bindings.STRIPE_WEBHOOK_SECRET, options.timestamp ?? Math.floor(Date.now() / 1000));
  const res = await send("/stripe/webhook", { method: "POST", headers: { "content-type": "application/json", ...(header ? { "stripe-signature": header } : {}) }, body: raw });
  return { status: res.status, body: (await res.json()) as { applied?: boolean; reason?: string; error?: string } };
}
const planRow = (u: TestUser) => owner(async (db) => (await db.query("select plan, status, stripe_subscription_id from company_plans where org_id = $1", [u.orgId])).rows[0] as { plan: string; status: string; stripe_subscription_id: string } | undefined);
const eventCount = (id: string) => owner(async (db) => Number((await db.query("select count(*)::int as n from stripe_events where event_id = $1", [id])).rows[0].n));
const setUsage = (u: TestUser, calls: number, heavy: number) =>
  runInDurableObject(stubOf(u), async (_instance, state) => {
    await state.storage.put("usage", { period: periodOf(new Date()), calls, heavy });
  });
const sub = () => `sub_${crypto.randomUUID().slice(0, 12)}`;

let a: TestUser; // owner of company A
let b: TestUser; // owner of company B

beforeAll(async () => {
  a = await newCompany();
  b = await newCompany();
  await owner((db) => seedCompany(db, a.orgId));
}, 300_000);
afterAll(async () => {
  await owner(async (db) => {
    for (const t of ["stripe_events", "billing_checkouts", "company_plans"]) await db.query(`delete from ${t} where org_id = any($1::text[])`, [companies]);
  });
  await owner((db) => removeCompanies(db, companies));
}, 300_000);

describe("the plan and the limit", () => {
  it("a new company is on the Free plan, and get_my_plan says so without counting itself", async () => {
    const u = await newCompany();
    const r = await call(u, "get_my_plan");
    expect(r.result.structuredContent).toMatchObject({ plan: "free", status: "active", calls: { used: 0, limit: 500 }, heavy: { used: 0, limit: 20 }, period: periodOf(new Date()), resets_on: resetsOn(periodOf(new Date())), can_upgrade: true });
    expect((await call(u, "get_my_plan")).result.structuredContent.calls.used).toBe(0);
  });

  it("allows the last call of the month, refuses the next with a plain message, and keeps get_my_plan working", async () => {
    const u = await newCompany();
    await setUsage(u, 499, 0);
    expect((await call(u, "list_my_companies")).result.isError).toBeFalsy();
    const refused = await call(u, "list_my_companies");
    expect(refused.result.isError).toBe(true);
    expect(refused.result._meta).toMatchObject({ usageLimitReached: true, meter: "calls" });
    expect(text(refused)).toContain("500 of its 500 calls");
    expect(text(refused)).toContain(resetsOn(periodOf(new Date())));
    expect(text(refused)).toContain("Nothing was changed");
    // The two plan tools are never counted, so a company at its limit can still see why.
    expect((await call(u, "get_my_plan")).result.structuredContent.calls).toMatchObject({ used: 500, percent: 100 });
  });

  it("tells a plain member who to ask, and an owner how to upgrade", async () => {
    const o = await newCompany();
    const m = await joinAs(o, "member");
    await setUsage(o, 500, 0);
    expect(text(await call(m, "list_my_companies"))).toContain("Ask a company owner or admin");
    expect(text(await call(o, "list_my_companies"))).toContain("ask me to upgrade the plan");
  });

  it("every published tool has a price in the table, so none can run unmetered", async () => {
    const tools = ((await client(a).rpc("tools/list")).result.tools as { name: string }[]).map((t) => t.name);
    expect(tools.filter((t) => !(t in TOOL_COST))).toEqual([]);
  });
});

describe("usage belongs to one company", () => {
  it("one company's usage never counts against another's", async () => {
    const x = await newCompany();
    const y = await newCompany();
    await setUsage(x, 500, 20);
    expect((await call(x, "list_my_companies")).result.isError).toBe(true);
    expect((await call(y, "list_my_companies")).result.isError).toBeFalsy();
    expect((await call(y, "get_my_plan")).result.structuredContent).toMatchObject({ calls: { used: 1 }, heavy: { used: 0 } });
    expect((await call(x, "get_my_plan")).result.structuredContent).toMatchObject({ calls: { used: 500 }, heavy: { used: 20 } });
  });

  it("twenty calls at the same moment cannot pass the limit", async () => {
    const u = await newCompany();
    await stubOf(u).setPlan("free", "active", 0);
    await setUsage(u, 490, 0);
    const results = await Promise.all(Array.from({ length: 20 }, () => stubOf(u).consume({ calls: 1, heavy: 0 })));
    const allowed = results.filter((r) => !r.needs_plan && r.decision.allowed).length;
    expect(allowed).toBe(10);
    expect((await stubOf(u).snapshot()).usage.calls).toBe(500);
  });

  it("the object is named from the company alone (org:<orgId>), so two companies never share one", async () => {
    const x = await newCompany();
    const y = await newCompany();
    expect(bindings.COMPANY_BILLING.idFromName(`org:${x.orgId}`).toString()).toBe(stubOf(x).id.toString());
    expect(stubOf(x).id.toString()).not.toBe(stubOf(y).id.toString());
  });

  it("row-level security hides one company's checkouts, events and plan from another", async () => {
    const x = await newCompany();
    const y = await newCompany();
    const session = `cs_test_${crypto.randomUUID().slice(0, 10)}`;
    await recordSession(x, session, "pro");
    const seenByY = await forTenant(bindings.CONNECTOR_DATABASE_URL, y.orgId, async (db) => ({
      checkouts: (await db.query("select * from billing_checkouts")).rows.length,
      plans: (await db.query("select * from company_plans")).rows.length,
      events: (await db.query("select * from stripe_events")).rows.length,
    }));
    expect(seenByY).toEqual({ checkouts: 0, plans: 0, events: 0 });
    // Y cannot write a row for X either.
    await expect(forTenant(bindings.CONNECTOR_DATABASE_URL, y.orgId, (db) => db.query("insert into company_plans (org_id, plan) values ($1, 'team')", [x.orgId]))).rejects.toThrow();
  });
});

describe("only an owner or admin can start an upgrade", () => {
  it("refuses a plain member, and records no checkout", async () => {
    const o = await newCompany();
    const m = await joinAs(o, "member");
    const r = await call(m, "upgrade_plan", { plan: "pro" });
    expect(r.result.isError).toBe(true);
    expect(text(r)).toContain("403");
    expect(await owner(async (db) => Number((await db.query("select count(*)::int as n from billing_checkouts where org_id = $1", [o.orgId])).rows[0].n))).toBe(0);
  });

  it("refuses a person who was an admin when the token was made but is a member now", async () => {
    const o = await newCompany();
    const ad = await joinAs(o, "admin");
    await bindings.DB.prepare("UPDATE member SET role = 'member' WHERE organizationId = ?1 AND userId = ?2").bind(o.orgId, ad.userId).run();
    expect(text(await call(ad, "upgrade_plan", { plan: "team" }))).toContain("403");
  });

  it("takes no company or person as input, and never changes the plan itself", async () => {
    const tools = (await client(a).rpc("tools/list")).result.tools as { name: string; inputSchema: { properties?: object } }[];
    const up = tools.find((t) => t.name === "upgrade_plan")!;
    expect(Object.keys(up.inputSchema.properties ?? {})).toEqual(["plan"]);
    expect(await planRow(a)).toBeUndefined();
  });
});

describe("the webhook", () => {
  it("only the webhook changes the plan: a paid session upgrades its company, and get_my_plan and the limit follow", async () => {
    const u = await newCompany();
    await setUsage(u, 500, 0);
    expect((await call(u, "list_my_companies")).result.isError).toBe(true);
    const session = `cs_test_${crypto.randomUUID().slice(0, 10)}`;
    await recordSession(u, session, "pro");
    // The session exists but nobody has paid: still Free, still refused.
    expect((await call(u, "get_my_plan")).result.structuredContent.plan).toBe("free");
    const r = await post(completed(session, sub(), 1_900_000_000));
    expect(r).toMatchObject({ status: 200, body: { applied: true } });
    expect(await planRow(u)).toMatchObject({ plan: "pro", status: "active" });
    expect((await call(u, "get_my_plan")).result.structuredContent).toMatchObject({ plan: "pro", calls: { used: 500, limit: 10000 } });
    expect((await call(u, "list_my_companies")).result.isError).toBeFalsy();
  });

  it("a session made for company A cannot change company B, even when its metadata names B", async () => {
    const x = await newCompany();
    const y = await newCompany();
    const session = `cs_test_${crypto.randomUUID().slice(0, 10)}`;
    await recordSession(x, session, "team");
    const r = await post(completed(session, sub(), 1_900_000_000, { org_id: y.orgId, orgId: y.orgId, company: y.orgId }));
    expect(r.body.applied).toBe(true);
    expect(await planRow(x)).toMatchObject({ plan: "team" });
    expect(await planRow(y)).toBeUndefined();
    expect((await call(y, "get_my_plan")).result.structuredContent.plan).toBe("free");
  });

  it("a session this server never made changes nothing", async () => {
    const r = await post(completed(`cs_test_unknown_${crypto.randomUUID().slice(0, 8)}`, sub(), 1_900_000_000));
    expect(r).toMatchObject({ status: 200, body: { applied: false, reason: "unknown_company" } });
  });

  it("the same event delivered twice, even at the same moment, applies once", async () => {
    const u = await newCompany();
    const session = `cs_test_${crypto.randomUUID().slice(0, 10)}`;
    await recordSession(u, session, "pro");
    const ev = completed(session, sub(), 1_900_000_000, {}, `evt_dup_${crypto.randomUUID().slice(0, 8)}`);
    const both = await Promise.all([post(ev), post(ev)]);
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    expect(both.filter((r) => r.body.applied === true)).toHaveLength(1);
    expect(both.filter((r) => r.body.reason === "duplicate")).toHaveLength(1);
    expect(await eventCount(ev.id)).toBe(1);
    expect((await post(ev)).body).toMatchObject({ applied: false, reason: "duplicate" });
  });

  it("an older event that arrives after a newer one does not undo it", async () => {
    const u = await newCompany();
    const session = `cs_test_${crypto.randomUUID().slice(0, 10)}`;
    const subscription = sub();
    await recordSession(u, session, "team");
    await post(completed(session, subscription, 1_900_000_000));
    expect(await planRow(u)).toMatchObject({ plan: "team" });
    // The subscription ends at time 3000...
    const ended = await post(event("customer.subscription.deleted", { id: subscription, status: "canceled" }, 1_900_003_000));
    expect(ended.body.applied).toBe(true);
    expect(await planRow(u)).toMatchObject({ plan: "free", status: "canceled" });
    // ...and an update made at time 2000 arrives late. It must not bring the plan back.
    const late = await post(event("customer.subscription.updated", { id: subscription, status: "active", items: { data: [{ price: { id: bindings.STRIPE_PRICE_TEAM } }] } }, 1_900_002_000));
    expect(late.body).toMatchObject({ applied: false, reason: "stale" });
    expect(await planRow(u)).toMatchObject({ plan: "free", status: "canceled" });
    expect((await call(u, "get_my_plan")).result.structuredContent.plan).toBe("free");
  });

  it("a failed payment keeps the plan and its limits but shows the status", async () => {
    const u = await newCompany();
    const session = `cs_test_${crypto.randomUUID().slice(0, 10)}`;
    const subscription = sub();
    await recordSession(u, session, "pro");
    await post(completed(session, subscription, 1_900_000_000));
    expect((await post(event("invoice.payment_failed", { subscription }, 1_900_000_100))).body.applied).toBe(true);
    expect(await planRow(u)).toMatchObject({ plan: "pro", status: "past_due" });
    expect((await call(u, "get_my_plan")).result.structuredContent).toMatchObject({ plan: "pro", status: "past_due", calls: { limit: 10000 } });
  });

  it("refuses an unsigned request, a wrong secret, a changed body, an old timestamp and a live-mode event", async () => {
    const u = await newCompany();
    const session = `cs_test_${crypto.randomUUID().slice(0, 10)}`;
    await recordSession(u, session, "pro");
    const ev = completed(session, sub(), 1_900_000_000);
    const now = Math.floor(Date.now() / 1000);
    expect((await post(ev, { header: null })).status).toBe(400);
    expect((await post(ev, { secret: "whsec_not_the_secret" })).status).toBe(400);
    expect((await post(ev, { timestamp: now - 3600 })).status).toBe(400);
    const signedFor = await signStripeBody(JSON.stringify(ev), bindings.STRIPE_WEBHOOK_SECRET, now);
    expect((await post({ ...ev, id: "evt_changed_after_signing" }, { header: signedFor })).status).toBe(400);
    expect((await post({ ...ev, livemode: true })).status).toBe(400);
    expect((await send("/stripe/webhook")).status).toBe(405);
    // None of those changed anything.
    expect(await planRow(u)).toBeUndefined();
    expect(await eventCount(ev.id)).toBe(0);
  });
});

describe("asking before a costly call", () => {
  it("asks for a whole year of report months, says how much of the limit it uses, and counts nothing until the person agrees", async () => {
    const u = await newCompany();
    const asked = await client(u).call("start_sales_report", { year: 2025 }, { confirm: false });
    expect(asked.result.isError).toBe(true);
    expect(asked.result.content[0].text).toContain("This uses 12 of your 20 heavy calls");
    expect(asked.result.content[0].text).toContain("confirmation_token");
    expect((await call(u, "get_my_plan")).result.structuredContent.heavy.used).toBe(0);
  });

  it("runs and counts it once the person agrees, and refuses a second one that would pass the heavy limit", async () => {
    const u = await newCompany();
    await owner((db) => seedCompany(db, u.orgId));
    const first = await call(u, "start_sales_report", { year: 2025 }); // the helper agrees for the person
    expect(first.result.isError).toBeFalsy();
    expect((await call(u, "get_my_plan")).result.structuredContent.heavy.used).toBe(12);
    const second = await call(u, "start_sales_report", { year: 2025 });
    expect(second.result.isError).toBe(true);
    expect(second.result._meta).toMatchObject({ usageLimitReached: true, meter: "heavy" });
    expect(text(second)).toContain("12 of its 20 heavy");
    // A report that can never fit is refused at once: no question, no token.
    const third = await client(u).call("start_sales_report", { year: 2024 }, { confirm: false });
    expect(third.result._meta).toMatchObject({ usageLimitReached: true, meter: "heavy" });
    expect(third.result.content[0].text).not.toContain("confirmation_token");
    // Ordinary calls still work: only the heavy meter is full.
    expect((await call(u, "list_my_companies")).result.isError).toBeFalsy();
  });

  it("a confirmation token from one person is no use to another", async () => {
    const o = await newCompany();
    const ad = await joinAs(o, "admin");
    const asked = await client(o).call("start_sales_report", { year: 2025 }, { confirm: false });
    const token = /confirmation_token set to: (\S+)/.exec(asked.result.content[0].text)![1];
    const stolen = await client(ad).rpc("tools/call", { name: "start_sales_report", arguments: { year: 2025, confirmation_token: token } });
    expect(stolen.result.isError).toBe(true);
    expect(stolen.result.content[0].text).toContain("not valid");
    expect((await call(o, "get_my_plan")).result.structuredContent.heavy.used).toBe(0);
  });
});

describe("a cancellation while work is queued", () => {
  it("stops a queued report at its next check, and records why", async () => {
    const u = await newCompany();
    // The company is on Team and has used 30 heavy units: fine on Team (3,000), too many for Free (20).
    const session = `cs_test_${crypto.randomUUID().slice(0, 10)}`;
    const subscription = sub();
    await recordSession(u, session, "team");
    await post(completed(session, subscription, 1_900_000_000));
    await setUsage(u, 10, 30);
    expect((await planStillCovers(env as never, u.orgId)).ok).toBe(true);

    // The report was asked for (and counted) while on Team. Then the subscription is cancelled before the Workflow gets to run.
    await post(event("customer.subscription.deleted", { id: subscription, status: "canceled" }, 1_900_001_000));
    const check = await planStillCovers(env as never, u.orgId);
    expect(check.ok).toBe(false);

    const id = crypto.randomUUID();
    await forTenant(bindings.CONNECTOR_DATABASE_URL, u.orgId, (db) => db.query("insert into reports (org_id, report_id, created_by, report_year) values ($1, $2, $3, $4)", [u.orgId, id, u.userId, 2025]));
    await bindings.SALES_REPORT.create({ id, params: { envelope: makeEnvelope(u), reportId: id, year: 2025 } });
    let row: { status: string; error: string | null } | undefined;
    for (let i = 0; i < 60; i++) {
      row = await forTenant(bindings.CONNECTOR_DATABASE_URL, u.orgId, async (db) => (await db.query("select status, error from reports where report_id = $1", [id])).rows[0]);
      if (row?.status === "cancelled") break;
      await new Promise((r) => setTimeout(r, 1000));
    }
    expect(row?.status).toBe("cancelled");
    expect(row?.error).toContain("plan is now free");
  });

  it("lets queued work go on when the usage still fits the plan the company is on now", async () => {
    const u = await newCompany();
    await setUsage(u, 10, 5);
    expect((await planStillCovers(env as never, u.orgId)).ok).toBe(true);
  });
});
