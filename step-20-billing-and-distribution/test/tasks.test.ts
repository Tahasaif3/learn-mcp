import { env } from "cloudflare:workers";
import { introspectWorkflowInstance } from "cloudflare:test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { forTenant, withDb } from "../src/db";
import { CONFIRM_EVENT, type ConfirmPayload, type ReportParams } from "../src/reports";
import { removeCompanies, seedCompany } from "../src/seed";
import { makeEnvelope } from "../src/tenant";
import { TASKS_EXTENSION } from "../src/tasks";
import { givePlan, send, signIn, type TestUser } from "./helpers";

// MCP Tasks over the Step 13 report Workflow. A task is a report run: the tests use the real Workflows engine, send
// the wire messages of the 2026-07-28 Tasks extension (the capability travels in each request's _meta) and check the
// authority rules: another company's task id learns nothing, only the starter answers, and a cancel really stops the run.

const bindings = env as unknown as { DB: D1Database; DATABASE_URL: string; CONNECTOR_DATABASE_URL: string; SALES_REPORT: Workflow<ReportParams> };
const companies: string[] = [];

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Reply = { result?: any; error?: { code: number; message: string; data?: any } };
// A request in the 2026-07-28 wire format: the protocol-version header, Mcp-Method and Mcp-Name headers (the tool name, or
// the task id), and the per-request _meta envelope that carries what the client supports. Only such a request can use Tasks.
let wireId = 1000;
async function wire(u: TestUser, method: string, params: Record<string, unknown>, tasks = true): Promise<Reply> {
  const name = method === "tools/call" ? params.name : params.taskId;
  const envelope = {
    "io.modelcontextprotocol/protocolVersion": "2026-07-28",
    "io.modelcontextprotocol/clientInfo": { name: "tasks-test", version: "1.0.0" },
    "io.modelcontextprotocol/clientCapabilities": tasks ? { extensions: { [TASKS_EXTENSION]: {} } } : {},
  };
  const res = await send("/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${u.token}`,
      "mcp-protocol-version": "2026-07-28",
      "mcp-method": method,
      ...(name ? { "mcp-name": String(name) } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: wireId++, method, params: { ...params, _meta: envelope } }),
  });
  const text = await res.text();
  const body = text.startsWith("{") ? text : text.split("\n").find((l) => l.startsWith("data:"))?.slice(5).trim();
  return JSON.parse(body ?? "{}");
}
/** A request from a client that supports Tasks. */
const withTasks = (u: TestUser, method: string, params: Record<string, unknown> = {}) => wire(u, method, params, true);
const toolCall = (u: TestUser, name: string, args: Record<string, unknown> = {}, tasks = true) => wire(u, "tools/call", { name, arguments: args }, tasks);
const sql = <T>(u: { orgId: string }, work: Parameters<typeof forTenant<T>>[2]) => forTenant(bindings.CONNECTOR_DATABASE_URL, u.orgId, work);
const rowOf = (u: TestUser, id: string) => sql(u, async (db) => (await db.query("select * from reports where report_id = $1", [id])).rows[0]);

async function companyWithData(): Promise<TestUser> {
  const u = await signIn();
  companies.push(u.orgId);
  await givePlan(u.orgId, "team"); // these tests start many reports; the Free plan allows 20 heavy calls a month
  await withDb(bindings.DATABASE_URL, (db) => seedCompany(db, u.orgId));
  return u;
}
async function joinAs(owner: TestUser, role: "admin" | "member"): Promise<TestUser> {
  const user = await signIn();
  await bindings.DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, ?4, ?5)").bind(crypto.randomUUID(), owner.orgId, user.userId, role, new Date().toISOString()).run();
  return signIn(user.email, owner.orgId);
}
const removeFromCompany = (u: TestUser) => bindings.DB.prepare("DELETE FROM member WHERE organizationId = ?1 AND userId = ?2").bind(u.orgId, u.userId).run();

async function until<T>(read: () => Promise<T>, done: (v: T) => boolean, seconds = 90): Promise<T> {
  let v = await read();
  for (let i = 0; i < seconds && !done(v); i++) {
    await new Promise((r) => setTimeout(r, 1000));
    v = await read();
  }
  return v;
}
/** Starts a task the way a Tasks client does, and returns its handle. */
async function startTask(u: TestUser, args: Record<string, unknown> = {}) {
  const r = await toolCall(u, "generate_sales_report", args);
  expect(r.error).toBeUndefined();
  expect(r.result.resultType).toBe("task");
  return r.result as { taskId: string; status: string; ttlMs: number; pollIntervalMs: number };
}
const getTask = async (u: TestUser, taskId: string) => (await withTasks(u, "tasks/get", { taskId })).result;

let owner: TestUser; // owner of company A (starts the tasks)
let admin: TestUser; // an admin of company A
let member: TestUser; // a member of company A
let other: TestUser; // owner of company B

beforeAll(async () => {
  owner = await companyWithData();
  other = await companyWithData();
  [admin, member] = [await joinAs(owner, "admin"), await joinAs(owner, "member")];
}, 180_000);

afterAll(async () => {
  await withDb(bindings.DATABASE_URL, (db) => removeCompanies(db, companies));
});

describe("starting a task", () => {
  it("gives a client that supports Tasks a task handle at once, and follows it to the finished report", async () => {
    const handle = await startTask(member);
    expect(handle.taskId).toMatch(/^[0-9a-f-]{36}$/);
    expect(handle.status).toBe("working");
    expect(handle.ttlMs).toBeGreaterThan(0);
    expect(handle.pollIntervalMs).toBeGreaterThan(0);

    // The task is the report run: it works until built, then waits for a company admin (the task is still "working").
    const built = await until(async () => (await getTask(member, handle.taskId)).statusMessage as string, (m) => /waits for a company admin/.test(m));
    expect(built).toMatch(/approve_report/);
    expect((await getTask(member, handle.taskId)).resultType).toBe("complete");

    // The admin approves with the Step 13 tool; the task completes and carries the report as its result.
    // approve_report asks for a confirmation first (Step 16): the admin says yes by sending back the sealed token.
    const asked = await toolCall(admin, "approve_report", { run_id: handle.taskId }, false);
    const token = /confirmation_token set to: (\S+)/.exec(asked.result.content[0].text)?.[1];
    expect(token, "the first call asks for a confirmation").toBeTruthy();
    expect((await toolCall(admin, "approve_report", { run_id: handle.taskId, confirmation_token: token }, false)).result.isError).toBeFalsy();
    const done = await until(() => getTask(member, handle.taskId), (t) => t.status !== "working");
    expect(done.status).toBe("completed");
    expect(done.result.isError).toBe(false);
    expect(done.result.content[0].text).toMatch(/orders, revenue/);
    expect(done.result.structuredContent.summary.orders).toBeGreaterThan(0);
  }, 240_000);

  it("keeps the Step 13 fallback for a client that does not declare Tasks", async () => {
    const r = await toolCall(member, "generate_sales_report", {}, false);
    expect(r.result.resultType).not.toBe("task"); // a plain result: this client did not declare Tasks
    expect(r.result.structuredContent.run_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(r.result.content[0].text).toMatch(/get_report_status/);
    // ...and the Step 13 tools still see the run.
    const s = await toolCall(member, "get_report_status", { run_id: r.result.structuredContent.run_id }, false);
    expect(s.result.structuredContent.state).toBe("running");
  }, 60_000);

  it("refuses the task methods from a client that did not declare the extension (-32021)", async () => {
    const handle = await startTask(member);
    const r = await wire(member, "tasks/get", { taskId: handle.taskId }, false); // a 2026 request that does not declare the extension
    expect(r.error?.code).toBe(-32021);
  }, 60_000);
});

describe("whose task is it", () => {
  it("shows a task only to its starter and to company admins, and says the same 'no such task' to everyone else", async () => {
    const handle = await startTask(member);
    expect((await getTask(member, handle.taskId)).taskId).toBe(handle.taskId);
    expect((await getTask(admin, handle.taskId)).taskId).toBe(handle.taskId);

    const colleague = await joinAs(owner, "member"); // same company, not the starter, not an admin
    for (const who of [colleague, other]) {
      const r = await withTasks(who, "tasks/get", { taskId: handle.taskId });
      expect(r.error?.code).toBe(-32602);
      expect(r.error?.message).toBe("No such task.");
    }
    // An id that never existed, and one that is not even an id, get exactly the same answer.
    for (const taskId of [crypto.randomUUID(), "not-an-id"]) {
      const r = await withTasks(other, "tasks/get", { taskId });
      expect(r.error).toMatchObject({ code: -32602, message: "No such task." });
    }
  }, 120_000);

  it("refuses to cancel or answer another company's task, and leaves its run alone", async () => {
    const handle = await startTask(member, { years: 2 });
    const cancel = await withTasks(other, "tasks/cancel", { taskId: handle.taskId });
    expect(cancel.error).toMatchObject({ code: -32602, message: "No such task." });
    const answer = await withTasks(other, "tasks/update", { taskId: handle.taskId, inputResponses: { confirm: { action: "accept", content: { confirm: true } } } });
    expect(answer.error).toMatchObject({ code: -32602, message: "No such task." });
    // The run is still there and untouched.
    expect((await rowOf(owner, handle.taskId)).status).not.toBe("cancelled");
    expect((await (await bindings.SALES_REPORT.get(handle.taskId)).status()).status).not.toBe("terminated");
  }, 120_000);
});

describe("cancelling", () => {
  it("terminates the Workflow run, and the task says cancelled", async () => {
    const handle = await startTask(member);
    expect((await withTasks(member, "tasks/cancel", { taskId: handle.taskId })).result.resultType).toBe("complete");
    const t = await until(() => getTask(member, handle.taskId), (x) => x.status === "cancelled", 30);
    expect(t.status).toBe("cancelled");
    expect(t.statusMessage).toMatch(/Cancelled by the person who started it/);
    // The engine's own instance is stopped, not merely hidden.
    const state = await until(async () => (await (await bindings.SALES_REPORT.get(handle.taskId)).status()).status, (s) => s === "terminated", 30);
    expect(state).toBe("terminated");
    // Cancelling again changes nothing.
    expect((await withTasks(member, "tasks/cancel", { taskId: handle.taskId })).result.resultType).toBe("complete");
  }, 120_000);

  it("lets a company admin cancel a member's task", async () => {
    const handle = await startTask(member);
    expect((await withTasks(admin, "tasks/cancel", { taskId: handle.taskId })).result.resultType).toBe("complete");
    const t = await getTask(member, handle.taskId);
    expect(t.status).toBe("cancelled");
    expect(t.statusMessage).toMatch(/a company admin/);
  }, 120_000);
});

describe("a report over more than one year asks first (input_required)", () => {
  it("shows the size, takes the starter's yes through tasks/update, and then builds the report", async () => {
    const handle = await startTask(member, { years: 2 });
    const asking = await until(() => getTask(member, handle.taskId), (t) => t.status === "input_required");
    expect(asking.status).toBe("input_required");
    const ask = asking.inputRequests.confirm;
    expect(ask.method).toBe("elicitation/create");
    expect(ask.params.message).toMatch(/2 years: \d+ orders/);

    // An admin can read the task but the question was for the starter: the admin's answer is refused.
    const wrong = await withTasks(admin, "tasks/update", { taskId: handle.taskId, inputResponses: { confirm: { action: "accept", content: { confirm: true } } } });
    expect(wrong.error?.message).toMatch(/Only the person who started/);
    expect((await getTask(member, handle.taskId)).status).toBe("input_required");

    // The starter says yes.
    expect((await withTasks(member, "tasks/update", { taskId: handle.taskId, inputResponses: { confirm: { action: "accept", content: { confirm: true } } } })).result.resultType).toBe("complete");
    const after = await until(() => getTask(member, handle.taskId), (t) => t.status === "working" && /waits for a company admin/.test(t.statusMessage));
    expect(after.statusMessage).toMatch(/waits for a company admin/);
    // A late repeat of the answer changes nothing (the key is no longer outstanding).
    expect((await withTasks(member, "tasks/update", { taskId: handle.taskId, inputResponses: { confirm: { action: "decline" } } })).result.resultType).toBe("complete");
    expect((await getTask(member, handle.taskId)).status).toBe("working");
    const row = await rowOf(owner, handle.taskId);
    expect(row.report_years).toBe(2);
    expect(row.summary.years).toBe(2);
  }, 300_000);

  it("cancels the report when the starter says no", async () => {
    const handle = await startTask(member, { years: 3 });
    await until(() => getTask(member, handle.taskId), (t) => t.status === "input_required");
    await withTasks(member, "tasks/update", { taskId: handle.taskId, inputResponses: { confirm: { action: "decline" } } });
    const t = await until(() => getTask(member, handle.taskId), (x) => x.status === "cancelled");
    expect(t.status).toBe("cancelled");
    expect(t.statusMessage).toMatch(/not confirmed/);
  }, 240_000);
});

describe("a client without Tasks answers the size question with confirm_sales_report", () => {
  it("lets only the starter answer, and then builds the report", async () => {
    const start = await toolCall(member, "start_sales_report", { years: 2 }, false);
    const id = start.result.structuredContent.run_id as string;
    const state = async () => (await toolCall(member, "get_report_status", { run_id: id }, false)).result.structuredContent.state as string;
    expect(await until(state, (s) => s === "awaiting_confirmation")).toBe("awaiting_confirmation");

    const byAdmin = await toolCall(admin, "confirm_sales_report", { run_id: id, confirm: true }, false);
    expect(byAdmin.result.isError).toBe(true);
    expect(byAdmin.result.content[0].text).toMatch(/Only the person who started/);
    const byOther = await toolCall(other, "confirm_sales_report", { run_id: id, confirm: true }, false);
    expect(byOther.result.content[0].text).toBe("No such task.");
    expect(await state()).toBe("awaiting_confirmation");

    expect((await toolCall(member, "confirm_sales_report", { run_id: id, confirm: true }, false)).result.isError).toBeFalsy();
    expect(await until(state, (s) => s === "awaiting_approval")).toBe("awaiting_approval");
    // Once answered, a second answer is refused with the state it is in.
    expect((await toolCall(member, "confirm_sales_report", { run_id: id, confirm: false }, false)).result.isError).toBe(true);
  }, 300_000);
});

describe("the Workflow re-checks who answered (authority at run time)", () => {
  async function askedRun(starter: TestUser, prepare?: (instance: Awaited<ReturnType<typeof introspectWorkflowInstance>>) => Promise<unknown>) {
    const id = crypto.randomUUID();
    await sql(starter, (db) => db.query("insert into reports (org_id, report_id, created_by, report_years) values ($1, $2, $3, 2)", [starter.orgId, id, starter.userId]));
    const instance = await introspectWorkflowInstance(bindings.SALES_REPORT, id);
    await prepare?.(instance); // test switches must be set before the run reaches the step they change
    await bindings.SALES_REPORT.create({ id, params: { envelope: makeEnvelope(starter), reportId: id, year: null, years: 2 } });
    await instance.waitForStepResult({ name: "ask-confirmation" });
    return { id, instance };
  }
  const answer = (userId: string, answer = "accept"): { type: string; payload: ConfirmPayload } => ({ type: CONFIRM_EVENT, payload: { userId, answer, requestId: crypto.randomUUID() } });

  it("cancels when the starter was removed from the company while the question waited", async () => {
    const starter = await joinAs(owner, "member");
    const { id, instance } = await askedRun(starter);
    try {
      await removeFromCompany(starter);
      await (await bindings.SALES_REPORT.get(id)).sendEvent(answer(starter.userId));
      await instance.waitForStatus("complete");
      const row = await rowOf(owner, id);
      expect(row.status).toBe("cancelled");
      expect(row.error).toMatch(/no longer a member/);
      expect(row.summary).toBeNull(); // no orders were read
    } finally {
      await instance.dispose();
    }
  }, 180_000);

  it("cancels when the answer comes from someone other than the starter", async () => {
    const starter = await joinAs(owner, "member");
    const { id, instance } = await askedRun(starter);
    try {
      await (await bindings.SALES_REPORT.get(id)).sendEvent(answer(admin.userId));
      await instance.waitForStatus("complete");
      const row = await rowOf(owner, id);
      expect(row.status).toBe("cancelled");
      expect(row.error).toMatch(/did not come from the person who started/);
    } finally {
      await instance.dispose();
    }
  }, 180_000);

  it("cancels when nobody answers in time", async () => {
    const starter = await joinAs(owner, "member");
    const { id, instance } = await askedRun(starter, (i) => i.modify(async (m) => m.forceEventTimeout({ name: "wait-for-confirmation" })));
    try {
      await instance.waitForStatus("complete");
      const row = await rowOf(owner, id);
      expect(row.status).toBe("cancelled");
      expect(row.error).toMatch(/Nobody confirmed/);
    } finally {
      await instance.dispose();
    }
  }, 180_000);
});

describe("a task that fails", () => {
  it("shows failed with a JSON-RPC error carrying the reason, not a successful result", async () => {
    const id = crypto.randomUUID();
    await sql(member, (db) => db.query("insert into reports (org_id, report_id, created_by, status, error, current_step) values ($1, $2, $3, 'failed', 'Neon is down', 'failed')", [member.orgId, id, member.userId]));
    const t = await getTask(member, id);
    expect(t.status).toBe("failed");
    expect(t.error).toEqual({ code: -32603, message: "Neon is down" });
    expect(t.result).toBeUndefined();
  }, 60_000);
});
