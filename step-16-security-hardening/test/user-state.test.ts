import { env } from "cloudflare:workers";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import type { McpServer } from "@modelcontextprotocol/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { forTenant, withDb } from "../src/db";
import { removeCompanies, seedCompany } from "../src/seed";
import { tenantObjectName } from "../src/tenant";
import { DRAFT_TTL_MS, RATE_LIMIT, RATE_WINDOW_MS, type UserState } from "../src/user-state";
import { limitWriteTools } from "../src/user-state-client";
import { client, signIn, type TestUser } from "./helpers";

// Per-user state in a Durable Object: a draft order built over several calls, and an exact rate limit.
// Everything runs against the real object (in the Workers runtime) and the real Postgres. Each test that
// makes many write calls uses a user of its own, because the limit (20 a minute) is per user.

const bindings = env as unknown as {
  DB: D1Database;
  DATABASE_URL: string;
  CONNECTOR_DATABASE_URL: string;
  USER_STATE: DurableObjectNamespace<UserState>;
};
const companies: string[] = [];

type Result = { result: { isError?: boolean; content: { text: string }[]; structuredContent?: any; _meta?: { retryAfterSeconds?: number } } }; // eslint-disable-line @typescript-eslint/no-explicit-any
const call = (u: TestUser, name: string, args: Record<string, unknown> = {}) => client(u).call(name, args) as Promise<Result>;
const text = (r: Result) => r.result.content[0]!.text;

/** A user in a company of its own, with the demo data copied in. */
async function companyWithData(): Promise<TestUser> {
  const u = await signIn();
  companies.push(u.orgId);
  await withDb(bindings.DATABASE_URL, (db) => seedCompany(db, u.orgId));
  return u;
}
async function ids(u: TestUser) {
  const form = (await call(u, "show_order_form")).result.structuredContent;
  return { customer: form.customers[0].customer_id as number, p1: form.products[0].product_id as number, p2: form.products[1].product_id as number };
}
const orderCount = (u: TestUser) =>
  forTenant(bindings.CONNECTOR_DATABASE_URL, u.orgId, async (db) => Number((await db.query("select count(*)::int as n from orders")).rows[0].n));
const stubFor = () => bindings.USER_STATE.get(bindings.USER_STATE.idFromName(tenantObjectName({ orgId: `t${crypto.randomUUID().replaceAll("-", "")}`, userId: "u1" })));

let a: TestUser; // draft flow
let a2: TestUser; // another user of company A
let b: TestUser; // company B
let dualHome: TestUser; // one user ...
let dualInA: TestUser; // ... in two companies

beforeAll(async () => {
  a = await companyWithData();
  b = await companyWithData();
  dualHome = await companyWithData();
  const second = await signIn();
  const third = await signIn();
  for (const u of [second, third]) {
    await bindings.DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, 'member', ?4)")
      .bind(crypto.randomUUID(), a.orgId, u.userId, new Date().toISOString())
      .run();
  }
  a2 = await signIn(second.email, a.orgId);
  companies.push(second.orgId, third.orgId);
  // dualHome's user is also a member of company A: the same user id in two companies.
  await bindings.DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, 'member', ?4)")
    .bind(crypto.randomUUID(), a.orgId, dualHome.userId, new Date().toISOString())
    .run();
  dualInA = await signIn(dualHome.email, a.orgId);
}, 300_000);

afterAll(async () => {
  await withDb(bindings.DATABASE_URL, (db) => removeCompanies(db, companies));
}, 120_000);

describe("naming the object", () => {
  it("builds the name from the verified company and user, and the same user id in two companies gets two objects", () => {
    expect(tenantObjectName({ orgId: "orgA", userId: "u1" })).toBe("org:orgA:user:u1");
    expect(tenantObjectName({ orgId: "orgB", userId: "u1" })).toBe("org:orgB:user:u1");
    const ns = bindings.USER_STATE;
    expect(ns.idFromName(tenantObjectName({ orgId: "orgA", userId: "u1" })).toString()).not.toBe(
      ns.idFromName(tenantObjectName({ orgId: "orgB", userId: "u1" })).toString(),
    );
  });

  it("refuses a name part that could make two companies collide", () => {
    expect(() => tenantObjectName({ orgId: "a:user:x", userId: "u" })).toThrow();
    expect(() => tenantObjectName({ orgId: "orgA", userId: "" })).toThrow();
  });

  it("gives no tool a user or company id to name an object with", async () => {
    const tools = (await client(a).rpc("tools/list")).result.tools as { name: string; inputSchema: { properties?: Record<string, unknown> } }[];
    for (const name of ["add_to_draft", "view_draft", "clear_draft", "submit_draft"]) {
      const tool = tools.find((t) => t.name === name)!;
      expect(Object.keys(tool.inputSchema.properties ?? {}).filter((k) => /org|user|company|tenant|object|name/i.test(k))).toEqual([]);
    }
  });
});

describe("a draft order built over several calls", () => {
  it("starts empty, grows over calls, merges a repeated product and shows names, prices and the total", async () => {
    const id = await ids(a);
    expect((await call(a, "view_draft")).result.structuredContent).toMatchObject({ exists: false, ready: false });

    const first = await call(a, "add_to_draft", { customer_id: id.customer });
    expect(first.result.structuredContent).toMatchObject({ exists: true, ready: false, missing: ["items"] });
    await call(a, "add_to_draft", { items: [{ product_id: id.p1, quantity: 2 }] });
    await call(a, "add_to_draft", { items: [{ product_id: id.p1, quantity: 1 }, { product_id: id.p2, quantity: 4 }] });

    const v = (await call(a, "view_draft")).result.structuredContent;
    expect(v.ready).toBe(true);
    expect(v.customer.customer_id).toBe(id.customer);
    expect(v.lines.map((l: { product_id: number; quantity: number }) => [l.product_id, l.quantity])).toEqual([[id.p1, 3], [id.p2, 4]]);
    expect(v.lines[0].name).not.toBe("(not found)");
    expect(v.total).toBeCloseTo(v.lines.reduce((s: number, l: { line_total: number }) => s + l.line_total, 0), 2);
  });

  it("saves the order only on submit_draft, then clears the draft; a second submit says the draft is empty", async () => {
    const before = await orderCount(a);
    const r = await call(a, "submit_draft");
    expect(r.result.isError).toBeFalsy();
    const created = r.result.structuredContent;
    expect(created.lines).toBe(2);
    expect(await orderCount(a)).toBe(before + 1);
    expect((await call(a, "view_draft")).result.structuredContent.exists).toBe(false);
    const again = await call(a, "submit_draft");
    expect(again.result.isError).toBe(true);
    expect(text(again)).toMatch(/draft is empty/);
    expect(await orderCount(a)).toBe(before + 1);
  });

  it("refuses to submit a draft with no customer, and tells the model what is missing", async () => {
    const id = await ids(a);
    await call(a, "add_to_draft", { items: [{ product_id: id.p1, quantity: 1 }] });
    const r = await call(a, "submit_draft");
    expect(r.result.isError).toBe(true);
    expect(text(r)).toMatch(/customer_id/);
    expect((await call(a, "view_draft")).result.structuredContent.exists).toBe(true); // kept
    expect((await call(a, "clear_draft")).result.structuredContent).toEqual({ cleared: true });
    expect((await call(a, "clear_draft")).result.structuredContent).toEqual({ cleared: false });
  });

  it("refuses an id that is not this company's, in the same words as create_order, and keeps the draft clean", async () => {
    // Ids that exist in no company at all, so the answer must be the same "Not found." as for another company's id.
    for (const args of [{ customer_id: 987654 }, { items: [{ product_id: 987654, quantity: 1 }] }]) {
      const r = await call(a, "add_to_draft", args);
      expect(r.result.isError).toBe(true);
      expect(text(r)).toBe("Not found.");
    }
    expect((await call(a, "view_draft")).result.structuredContent.exists).toBe(false);
  });

  it("keeps the draft when saving fails, and releases it so the user can fix it", async () => {
    const u = await companyWithData();
    const id = await ids(u);
    // A product that exists when it is added and is gone when the draft is submitted.
    const pid = await withDb(bindings.DATABASE_URL, async (db) => {
      await db.query("begin");
      await db.query("select set_config('app.tenant_id', $1, true)", [u.orgId]);
      const prod = await db.query("select coalesce(max(product_id), 0) + 1 as id from products where org_id = $1", [u.orgId]);
      const cat = await db.query("select min(category_id) as id from categories where org_id = $1", [u.orgId]);
      await db.query("insert into products (org_id, product_id, name, category_id, list_price) values ($1, $2, 'Short lived', $3, 5)", [u.orgId, prod.rows[0].id, cat.rows[0].id]);
      await db.query("commit");
      return Number(prod.rows[0].id);
    });
    await call(u, "add_to_draft", { customer_id: id.customer, items: [{ product_id: pid, quantity: 1 }] });
    await withDb(bindings.DATABASE_URL, async (db) => {
      await db.query("begin");
      await db.query("select set_config('app.tenant_id', $1, true)", [u.orgId]);
      await db.query("delete from products where org_id = $1 and product_id = $2", [u.orgId, pid]);
      await db.query("commit");
    });
    const before = await orderCount(u);
    const r = await call(u, "submit_draft");
    expect(r.result.isError).toBe(true);
    expect(text(r)).toMatch(/draft is kept/);
    expect(await orderCount(u)).toBe(before);
    // Not stuck: the draft is still there and can be edited, then submitted.
    expect((await call(u, "view_draft")).result.structuredContent.exists).toBe(true);
    await call(u, "clear_draft");
    await call(u, "add_to_draft", { customer_id: id.customer, items: [{ product_id: id.p1, quantity: 1 }] });
    expect((await call(u, "submit_draft")).result.isError).toBeFalsy();
  });

  it("saves one order, not two, when two submits arrive at the same moment", async () => {
    const u = await companyWithData();
    const id = await ids(u);
    await call(u, "add_to_draft", { customer_id: id.customer, items: [{ product_id: id.p1, quantity: 1 }] });
    const before = await orderCount(u);
    const results = await Promise.all([call(u, "submit_draft"), call(u, "submit_draft"), call(u, "submit_draft")]);
    expect(results.filter((r) => !r.result.isError)).toHaveLength(1);
    expect(await orderCount(u)).toBe(before + 1);
  });

  it("allows at most 50 lines", async () => {
    const u = await signIn();
    companies.push(u.orgId);
    const lines = Array.from({ length: 50 }, (_, i) => ({ product_id: i + 1, quantity: 1 }));
    // Over 50 lines in one call is refused by the input schema; the draft itself also stops at 50.
    const tooMany = await call(u, "add_to_draft", { items: [...lines, { product_id: 51, quantity: 1 }] });
    expect(Boolean(tooMany.result?.isError ?? (tooMany as { error?: unknown }).error)).toBe(true);
    const state = bindings.USER_STATE.get(bindings.USER_STATE.idFromName(tenantObjectName(u)));
    expect((await state.addToDraft({ items: lines })).ok).toBe(true);
    expect(await state.addToDraft({ items: [{ product_id: 51, quantity: 1 }] })).toEqual({ ok: false, reason: "too_many_lines" });
  });
});

describe("a draft belongs to one user in one company", () => {
  it("is not visible to another user of the same company", async () => {
    const id = await ids(a);
    await call(a, "add_to_draft", { customer_id: id.customer, items: [{ product_id: id.p1, quantity: 7 }] });
    expect((await call(a2, "view_draft")).result.structuredContent.exists).toBe(false);
    expect((await call(a2, "clear_draft")).result.structuredContent.cleared).toBe(false); // a2 cannot clear a's
    expect((await call(a, "view_draft")).result.structuredContent.exists).toBe(true);
    await call(a, "clear_draft");
  });

  it("is not visible to another company, even when the user id is the same", async () => {
    const id = await ids(dualInA);
    expect(dualInA.userId).toBe(dualHome.userId);
    expect(dualInA.orgId).not.toBe(dualHome.orgId);
    await call(dualInA, "add_to_draft", { customer_id: id.customer, items: [{ product_id: id.p1, quantity: 9 }] });
    expect((await call(dualInA, "view_draft")).result.structuredContent.exists).toBe(true);
    expect((await call(dualHome, "view_draft")).result.structuredContent.exists).toBe(false);
    expect((await call(b, "view_draft")).result.structuredContent.exists).toBe(false);
    await call(dualInA, "clear_draft");
  }, 120_000);
});

describe("the rate limit: 20 write calls per user per minute", () => {
  it("lets exactly 20 simultaneous calls through, and tells the model how long to wait", async () => {
    const u = await signIn();
    companies.push(u.orgId);
    const results = await Promise.all(Array.from({ length: 30 }, () => call(u, "clear_draft")));
    const refused = results.filter((r) => r.result.isError);
    expect(results.length - refused.length).toBe(RATE_LIMIT);
    expect(refused).toHaveLength(10);
    const first = refused[0]!;
    expect(text(first)).toMatch(/Rate limit reached: at most 20 write calls per minute/);
    expect(text(first)).toMatch(/Wait \d+ second\(s\) and try again/);
    expect(first.result._meta?.retryAfterSeconds).toBeGreaterThanOrEqual(1);
    expect(first.result._meta?.retryAfterSeconds).toBeLessThanOrEqual(60);
  });

  it("counts every kind of write tool, and still answers reads", async () => {
    const u = await signIn();
    companies.push(u.orgId);
    await Promise.all(Array.from({ length: RATE_LIMIT }, () => call(u, "clear_draft")));
    const writes: [string, Record<string, unknown>][] = [
      ["clear_draft", {}],
      ["add_to_draft", { customer_id: 1 }],
      ["submit_draft", {}],
      ["create_order", { customer_id: 1, ordered_on: "2026-01-01", items: [{ product_id: 1, quantity: 1 }] }],
      ["update_company_settings", { currency: "USD" }],
      ["update_company_playbook", { sales_targets: "x", product_terms: "y", signoff_steps: "z" }],
    ];
    for (const [name, args] of writes) expect(text(await call(u, name, args)), name).toMatch(/Rate limit reached/);
    // Reading is not limited.
    expect((await call(u, "view_draft")).result.isError).toBeFalsy();
    expect((await call(u, "get_company_settings")).result.isError).toBeFalsy();
    expect((await call(u, "list_orders", { limit: 1 })).result.isError).toBeFalsy();
  });

  it("is per user: another user, and the same user in another company, are not slowed down", async () => {
    const u = await signIn();
    companies.push(u.orgId);
    await Promise.all(Array.from({ length: RATE_LIMIT }, () => call(u, "clear_draft")));
    expect((await call(u, "clear_draft")).result.isError).toBe(true);
    expect((await call(a2, "clear_draft")).result.isError).toBeFalsy();
    expect((await call(dualHome, "clear_draft")).result.isError).toBeFalsy();
  });

  it("is exact in the object itself under truly simultaneous calls", async () => {
    const stub = stubFor();
    const results = await Promise.all(Array.from({ length: 60 }, () => stub.takeRateLimit()));
    expect(results.filter((r) => r.allowed)).toHaveLength(RATE_LIMIT);
  });

  it("is a rolling minute: the 21st call waits for the oldest to age out, then passes", async () => {
    const stub = stubFor();
    const t0 = Date.now();
    for (let i = 0; i < RATE_LIMIT; i++) expect((await stub.takeRateLimit(t0 + i)).allowed).toBe(true);
    const denied = await stub.takeRateLimit(t0 + 1_000);
    expect(denied).toMatchObject({ allowed: false, retryAfterSeconds: 59 });
    expect((await stub.takeRateLimit(t0 + RATE_WINDOW_MS - 1)).allowed).toBe(false);
    expect((await stub.takeRateLimit(t0 + RATE_WINDOW_MS + 1)).allowed).toBe(true);
  });
});

describe("limitWriteTools puts the limit in front of every write tool", () => {
  it("limits a tool unless it says it only reads", async () => {
    const handlers = new Map<string, (...args: unknown[]) => unknown>();
    const fake = { registerTool: (name: string, _config: unknown, handler: (...args: unknown[]) => unknown) => void handlers.set(name, handler) };
    let taken = 0;
    const state = { takeRateLimit: async () => (++taken <= 1 ? ({ allowed: true, remaining: 0 } as const) : ({ allowed: false, retryAfterSeconds: 7, retryAt: "later" } as const)) };
    limitWriteTools(fake as unknown as McpServer, state as never);
    const reg = fake.registerTool as unknown as (n: string, c: unknown, h: (...a: unknown[]) => unknown) => void;
    reg("reader", { annotations: { readOnlyHint: true } }, async (x: unknown) => `read ${x}`);
    reg("writer", { annotations: { readOnlyHint: false } }, async (x: unknown) => `wrote ${x}`);
    reg("unmarked", {}, async (x: unknown) => `unmarked ${x}`);
    expect(await handlers.get("writer")!(1)).toBe("wrote 1"); // the one allowed call, with its arguments passed on
    expect(await handlers.get("writer")!(2)).toMatchObject({ isError: true });
    expect(await handlers.get("unmarked")!(3)).toMatchObject({ isError: true }); // no annotation: treated as a write
    expect(await handlers.get("reader")!(4)).toBe("read 4"); // reads are never counted or refused
    expect(taken).toBe(3);
  });
});

describe("the alarm clears a stale draft", () => {
  it("sets an alarm when a draft is saved", async () => {
    const stub = stubFor();
    await stub.addToDraft({ customer_id: 1 });
    const alarm = await runInDurableObject(stub, async (_i: UserState, state) => state.storage.getAlarm());
    expect(alarm).not.toBeNull();
    // It is due a day after the last change (or sooner, for the rate-limit log).
    expect(alarm!).toBeLessThanOrEqual(Date.now() + DRAFT_TTL_MS + 5_000);
  });

  it("clears a draft untouched for 24 hours and keeps a fresh one", async () => {
    const stale = stubFor();
    await stale.addToDraft({ customer_id: 1, items: [{ product_id: 1, quantity: 1 }] });
    await runInDurableObject(stale, async (_i: UserState, state) => {
      const d = (await state.storage.get<{ updatedAt: number }>("draft"))!;
      await state.storage.put("draft", { ...d, updatedAt: Date.now() - DRAFT_TTL_MS - 1_000 });
    });
    expect(await runDurableObjectAlarm(stale)).toBe(true);
    expect(await stale.getDraft()).toBeNull();

    const fresh = stubFor();
    await fresh.addToDraft({ customer_id: 1 });
    await runDurableObjectAlarm(fresh);
    expect((await fresh.getDraft())?.customer_id).toBe(1);
  });

  it("leaves nothing and sets no alarm once a quiet object has been cleaned up", async () => {
    const stub = stubFor();
    await stub.addToDraft({ customer_id: 1 });
    await stub.takeRateLimit(Date.now() - 2 * RATE_WINDOW_MS); // an old call time
    await runInDurableObject(stub, async (_i: UserState, state) => {
      const d = (await state.storage.get<{ updatedAt: number }>("draft"))!;
      await state.storage.put("draft", { ...d, updatedAt: Date.now() - DRAFT_TTL_MS - 1_000 });
    });
    await runDurableObjectAlarm(stub);
    const left = await runInDurableObject(stub, async (_i: UserState, state) => ({
      keys: [...(await state.storage.list()).keys()],
      alarm: await state.storage.getAlarm(),
    }));
    expect(left).toEqual({ keys: [], alarm: null });
  });
});
