import { env } from "cloudflare:workers";
import { introspectWorkflowInstance } from "cloudflare:test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { forTenant, withDb } from "../src/db";
import { APPROVAL_EVENT, summarize, type ApprovalPayload, type ReportParams } from "../src/reports";
import { removeCompanies, seedCompany } from "../src/seed";
import { makeEnvelope } from "../src/tenant";
import { client, givePlan, signIn, type TestUser } from "./helpers";

// The year-end sales report as a durable job. The tool tests use the real Workflows engine end to end. The Workflow
// tests start an instance themselves and use the test introspector to wait for a step, to send or fake the approval,
// to make a step fail, or to make the wait time out.

const bindings = env as unknown as { DB: D1Database; DATABASE_URL: string; CONNECTOR_DATABASE_URL: string; SALES_REPORT: Workflow<ReportParams> };
const companies: string[] = [];

type Result = { result: { isError?: boolean; content: { text: string }[]; structuredContent?: any } }; // eslint-disable-line @typescript-eslint/no-explicit-any
const call = (u: TestUser, name: string, args: Record<string, unknown> = {}) => client(u).call(name, args) as Promise<Result>;
const text = (r: Result) => r.result.content[0]!.text;
const sql = <T>(u: { orgId: string }, work: Parameters<typeof forTenant<T>>[2]) => forTenant(bindings.CONNECTOR_DATABASE_URL, u.orgId, work);
const rowOf = (u: TestUser, id: string) => sql(u, async (db) => (await db.query("select * from reports where report_id = $1", [id])).rows[0]);

async function companyWithData(): Promise<TestUser> {
  const u = await signIn();
  companies.push(u.orgId);
  await givePlan(u.orgId, "team"); // these tests start many reports; the Free plan allows 20 heavy calls a month
  await withDb(bindings.DATABASE_URL, (db) => seedCompany(db, u.orgId));
  return u;
}
/** A second person in the company, with the given role. */
async function joinAs(owner: TestUser, role: "admin" | "member"): Promise<TestUser> {
  const user = await signIn();
  await bindings.DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, ?4, ?5)").bind(crypto.randomUUID(), owner.orgId, user.userId, role, new Date().toISOString()).run();
  return signIn(user.email, owner.orgId);
}
const setRole = (u: TestUser, role: string) => bindings.DB.prepare("UPDATE member SET role = ?3 WHERE organizationId = ?1 AND userId = ?2").bind(u.orgId, u.userId, role).run();
const removeFromCompany = (u: TestUser) => bindings.DB.prepare("DELETE FROM member WHERE organizationId = ?1 AND userId = ?2").bind(u.orgId, u.userId).run();

/** Records a run the way the tool does and starts the Workflow, so a test can watch the instance. */
async function startRun(starter: TestUser, year: number | null = null) {
  const id = crypto.randomUUID();
  await sql(starter, (db) => db.query("insert into reports (org_id, report_id, created_by, report_year) values ($1, $2, $3, $4)", [starter.orgId, id, starter.userId, year]));
  return { id, create: () => bindings.SALES_REPORT.create({ id, params: { envelope: makeEnvelope(starter), reportId: id, year } }) };
}
const approval = (approver: TestUser): { type: string; payload: ApprovalPayload } => ({ type: APPROVAL_EVENT, payload: { approverId: approver.userId, requestId: crypto.randomUUID() } });

async function until<T>(read: () => Promise<T>, done: (v: T) => boolean, seconds = 60): Promise<T> {
  let v = await read();
  for (let i = 0; i < seconds && !done(v); i++) {
    await new Promise((r) => setTimeout(r, 1000));
    v = await read();
  }
  return v;
}
const status = async (u: TestUser, id: string) => (await call(u, "get_report_status", { run_id: id })).result.structuredContent;

let owner: TestUser; // owner of company A
let admin: TestUser; // an admin of company A
let member: TestUser; // a member of company A
let member2: TestUser; // another member of company A
let other: TestUser; // owner of company B

beforeAll(async () => {
  owner = await companyWithData();
  other = await companyWithData();
  [admin, member, member2] = [await joinAs(owner, "admin"), await joinAs(owner, "member"), await joinAs(owner, "member")];
}, 180_000);

afterAll(async () => {
  await withDb(bindings.DATABASE_URL, (db) => removeCompanies(db, companies));
});

describe("summarize", () => {
  it("adds up pages by month, product and customer, and is the same however the rows are split", () => {
    const rows = [
      { month: "2026-01", product_id: 1, customer_id: 1, amount: 10.5 },
      { month: "2026-01", product_id: 2, customer_id: 1, amount: 4.25 },
      { month: "2026-02", product_id: 1, customer_id: 2, amount: 5 },
    ];
    const whole = summarize(2026, [{ rows, orders: 3, lastOrderId: 3 }], false);
    const split = summarize(2026, [{ rows: rows.slice(0, 1), orders: 1, lastOrderId: 1 }, { rows: rows.slice(1), orders: 2, lastOrderId: 3 }], false);
    expect(split).toEqual(whole);
    expect(whole).toMatchObject({ orders: 3, revenue: 19.75, by_month: [{ month: "2026-01", revenue: 14.75 }, { month: "2026-02", revenue: 5 }] });
    expect(whole.products.get(1)).toBe(15.5);
  });
});

describe("the tools, end to end on the real engine", () => {
  it("builds the report, waits for approval, and publishes it when an admin approves", async () => {
    const start = await call(member, "start_sales_report");
    expect(start.result.isError).toBeFalsy();
    const id = start.result.structuredContent.run_id as string;

    const built = await until(() => status(member, id), (s) => s.state !== "running", 90);
    expect(built.state).toBe("awaiting_approval");
    expect(built.summary.orders).toBeGreaterThan(0);

    // The numbers match the database for that year, added up another way.
    const check = await sql(owner, async (db) =>
      (await db.query("select coalesce(sum(i.quantity * i.unit_price), 0)::float8 as r, count(distinct o.order_id)::int as n from orders o join order_items i on i.org_id = o.org_id and i.order_id = o.order_id where extract(year from o.ordered_on) = $1", [built.summary.year])).rows[0],
    );
    expect(built.summary.revenue).toBeCloseTo(check.r, 1);
    expect(built.summary.orders).toBe(check.n);
    expect(built.summary.by_month.length).toBeGreaterThan(0);

    const sent = await call(admin, "approve_report", { run_id: id });
    expect(sent.result.isError).toBeFalsy();
    const done = await until(() => status(admin, id), (s) => s.state !== "awaiting_approval", 60);
    expect(done.state).toBe("published");
    expect(done.published_at).not.toBeNull();
    expect((await rowOf(owner, id)).approved_by).toBe(admin.userId);
    expect(typeof done.approved_by).toBe("string"); // the model can say who approved it
    expect(done.approved_by).not.toBe(admin.userId); // a name, not the internal id

    // Approving a report that is already published sends nothing.
    const again = await call(admin, "approve_report", { run_id: id });
    expect(again.result.isError).toBe(true);
    expect(text(again)).toContain("published");
  }, 240_000);

  it("says to wait when the report is still running, and refuses members", async () => {
    const id = (await call(owner, "start_sales_report")).result.structuredContent.run_id as string;
    const early = await call(admin, "approve_report", { run_id: id });
    if (early.result.isError) expect(text(early)).toMatch(/running|waiting/); // it may already have been built on a fast run
    const memberTry = await call(member, "approve_report", { run_id: id });
    expect(memberTry.result.isError).toBe(true);
    expect(text(memberTry)).toContain("403");
  }, 120_000);

  it("shows a run only to its starter and to company admins, and never to another company", async () => {
    const id = (await call(member, "start_sales_report")).result.structuredContent.run_id as string;
    expect((await call(member, "get_report_status", { run_id: id })).result.isError).toBeFalsy(); // the starter
    expect((await call(admin, "get_report_status", { run_id: id })).result.isError).toBeFalsy(); // an admin of the company
    expect((await call(member2, "get_report_status", { run_id: id })).result.isError).toBe(true); // another member
    const b = await call(other, "get_report_status", { run_id: id });
    expect(b.result.isError).toBe(true); // another company
    expect(text(b)).toBe("Not found.");
    const bApprove = await call(other, "approve_report", { run_id: id });
    expect(bApprove.result.isError).toBe(true);
    expect(text(bApprove)).toBe("Not found.");
    await until(() => status(member, id), (s) => s.state !== "running", 90); // let it finish before the data is removed
  }, 180_000);

  it("takes no company or user id, and checks the run id", async () => {
    expect((await call(owner, "get_report_status", { run_id: "not-a-uuid" })).result.isError).toBe(true);
    expect((await call(owner, "get_report_status", { run_id: crypto.randomUUID() })).result.isError).toBe(true);
    const r = await call(owner, "start_sales_report", { org_id: other.orgId });
    expect(r.result.isError).toBe(true);
  });
});

describe("the Workflow", () => {
  it("publishes when an admin approves, and records who approved", async () => {
    const run = await startRun(member);
    const instance = await introspectWorkflowInstance(bindings.SALES_REPORT, run.id);
    try {
      await instance.modify(async (m) => m.mockEvent(approval(admin)));
      await run.create();
      await instance.waitForStatus("complete");
      expect(await instance.getOutput()).toMatchObject({ outcome: "published" });
      expect(await rowOf(owner, run.id)).toMatchObject({ status: "published", approved_by: admin.userId });
    } finally {
      await instance.dispose();
    }
  }, 120_000);

  it("refuses to publish when the approver was demoted after approving a built report", async () => {
    const approver = await joinAs(owner, "admin");
    const run = await startRun(member);
    const instance = await introspectWorkflowInstance(bindings.SALES_REPORT, run.id);
    try {
      await run.create();
      await instance.waitForStepResult({ name: "save-report" });
      expect((await rowOf(owner, run.id)).status).toBe("awaiting_approval");
      await setRole(approver, "member"); // demoted while the report waits
      await (await bindings.SALES_REPORT.get(run.id)).sendEvent(approval(approver));
      await instance.waitForStatus("complete");
      expect(await instance.getOutput()).toMatchObject({ outcome: "refused" });
      const row = await rowOf(owner, run.id);
      expect(row.status).toBe("refused");
      expect(row.refused_reason).toMatch(/no longer an admin/);
      expect(row.published_at).toBeNull();
      expect(row.approved_by).toBeNull();
    } finally {
      await instance.dispose();
    }
  }, 120_000);

  it("refuses to publish when the approver has left the company", async () => {
    const approver = await joinAs(owner, "admin");
    const run = await startRun(member);
    const instance = await introspectWorkflowInstance(bindings.SALES_REPORT, run.id);
    try {
      await run.create();
      await instance.waitForStepResult({ name: "save-report" });
      await removeFromCompany(approver);
      await (await bindings.SALES_REPORT.get(run.id)).sendEvent(approval(approver));
      await instance.waitForStatus("complete");
      expect(await rowOf(owner, run.id)).toMatchObject({ status: "refused" });
      expect((await rowOf(owner, run.id)).refused_reason).toMatch(/no longer a member/);
    } finally {
      await instance.dispose();
    }
  }, 120_000);

  it("refuses to publish when the person who started the report has left", async () => {
    const starter = await joinAs(owner, "member");
    const run = await startRun(starter);
    const instance = await introspectWorkflowInstance(bindings.SALES_REPORT, run.id);
    try {
      await run.create();
      await instance.waitForStepResult({ name: "save-report" });
      await removeFromCompany(starter);
      await (await bindings.SALES_REPORT.get(run.id)).sendEvent(approval(admin));
      await instance.waitForStatus("complete");
      const row = await rowOf(owner, run.id);
      expect(row.status).toBe("refused");
      expect(row.refused_reason).toMatch(/started the report is no longer a member/);
    } finally {
      await instance.dispose();
    }
  }, 120_000);

  it("refuses an approval that does not say who approved", async () => {
    const run = await startRun(member);
    const instance = await introspectWorkflowInstance(bindings.SALES_REPORT, run.id);
    try {
      await instance.modify(async (m) => m.mockEvent({ type: APPROVAL_EVENT, payload: { nothing: true } }));
      await run.create();
      await instance.waitForStatus("complete");
      expect(await rowOf(owner, run.id)).toMatchObject({ status: "refused" });
    } finally {
      await instance.dispose();
    }
  }, 120_000);

  it("expires when nobody approves in time, and the report stays unpublished", async () => {
    const run = await startRun(member);
    const instance = await introspectWorkflowInstance(bindings.SALES_REPORT, run.id);
    try {
      await instance.modify(async (m) => m.forceEventTimeout({ name: "wait-for-approval" }));
      await run.create();
      await instance.waitForStatus("complete");
      expect(await instance.getOutput()).toMatchObject({ outcome: "expired" });
      expect(await rowOf(owner, run.id)).toMatchObject({ status: "expired", published_at: null });
    } finally {
      await instance.dispose();
    }
  }, 120_000);

  it("retries a step that fails and carries on from there", async () => {
    const run = await startRun(member);
    const instance = await introspectWorkflowInstance(bindings.SALES_REPORT, run.id);
    try {
      await instance.modify(async (m) => {
        await m.disableRetryDelays();
        await m.mockStepError({ name: "read-page-1" }, new Error("Neon was asleep"), 2); // fails twice, the third try works
        await m.mockEvent(approval(admin));
      });
      await run.create();
      await instance.waitForStatus("complete");
      expect(await rowOf(owner, run.id)).toMatchObject({ status: "published" });
    } finally {
      await instance.dispose();
    }
  }, 120_000);

  it("says so in the report when a step keeps failing", async () => {
    const run = await startRun(member);
    const instance = await introspectWorkflowInstance(bindings.SALES_REPORT, run.id);
    try {
      await instance.modify(async (m) => {
        await m.disableRetryDelays();
        await m.mockStepError({ name: "read-page-1" }, new Error("Neon is down"), 10);
      });
      await run.create();
      await instance.waitForStatus("errored");
      const row = await rowOf(owner, run.id);
      expect(row.status).toBe("failed");
      expect(row.error).toMatch(/Neon is down/);
      const shown = await status(member, run.id);
      expect(shown.state).toBe("failed");
      expect(shown.error).toMatch(/Neon is down/);
    } finally {
      await instance.dispose();
    }
  }, 120_000);

  it("never reads or writes another company's rows", async () => {
    // Company B has orders too. Company A's report must add up A's orders only.
    const run = await startRun(owner);
    const instance = await introspectWorkflowInstance(bindings.SALES_REPORT, run.id);
    try {
      await instance.modify(async (m) => m.mockEvent(approval(owner)));
      await run.create();
      await instance.waitForStatus("complete");
      const row = await rowOf(owner, run.id);
      const total = await sql(owner, async (db) => (await db.query("select count(*)::int as n from orders where ordered_on >= make_date($1, 1, 1) and ordered_on < make_date($1 + 1, 1, 1)", [row.report_year])).rows[0].n);
      expect(row.summary.orders).toBe(total); // under RLS the count is A's only
      const seenByB = await sql(other, async (db) => (await db.query("select count(*)::int as n from reports where report_id = $1", [run.id])).rows[0].n);
      expect(seenByB).toBe(0);
    } finally {
      await instance.dispose();
    }
  }, 120_000);
});
