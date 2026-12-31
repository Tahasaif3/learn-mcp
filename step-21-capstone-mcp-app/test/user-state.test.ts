import { env } from "cloudflare:workers";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import type { McpServer } from "@modelcontextprotocol/server";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withDb } from "../src/db";
import { removeCompanies, seedCompany } from "../src/seed";
import { tenantObjectName } from "../src/tenant";
import { DRAFT_TTL_MS, RATE_LIMIT, RATE_WINDOW_MS, type UserState } from "../src/user-state";
import { limitWriteTools } from "../src/user-state-client";
import { client, signIn, type TestUser } from "./helpers";
import { companyWithData as seeded } from "./wire";

// Per-user state in a Durable Object: a purchase-order draft built over several calls, and an exact rate limit.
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

/** A user in a company of its own, with the demo inventory copied in. */
async function companyWithData(): Promise<TestUser> {
  return seeded(companies);
}
/** A supplier and two of its products, read through the tools. */
async function ids(u: TestUser) {
  const supplier = (await call(u, "list_suppliers")).result.structuredContent.suppliers[0].supplier_id as number;
  const products = (await call(u, "list_products", { supplier_id: supplier, limit: 5 })).result.structuredContent.products as { product_id: number }[];
  return { supplier, p1: products[0]!.product_id, p2: products[1]!.product_id };
}
const poCount = (u: TestUser) => call(u, "get_purchase_order_status").then((r) => (r.result.structuredContent.orders as unknown[]).length);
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
    for (const name of ["create_purchase_order_draft", "add_po_line", "show_po_draft", "submit_purchase_order"]) {
      const tool = tools.find((t) => t.name === name)!;
      expect(Object.keys(tool.inputSchema.properties ?? {}).filter((k) => /org|user|company|tenant|object|name/i.test(k))).toEqual([]);
    }
  });
});


describe("a purchase-order draft built over several calls", () => {
  it("starts empty, grows over calls, merges a repeated product and shows names, costs and the total", async () => {
    const id = await ids(a);
    expect((await call(a, "show_po_draft")).result.structuredContent.draft).toBeNull();
    await call(a, "create_purchase_order_draft", { supplier_id: id.supplier, replace_existing: true });
    await call(a, "add_po_line", { product_id: id.p1, quantity: 2 });
    await call(a, "add_po_line", { product_id: id.p2, quantity: 1 });
    await call(a, "add_po_line", { product_id: id.p1, quantity: 3 });
    const d = (await call(a, "show_po_draft")).result.structuredContent.draft;
    expect(d.lines).toHaveLength(2);
    expect(d.lines.find((l: { product_id: number }) => l.product_id === id.p1).quantity).toBe(5);
    expect(d.total).toBeCloseTo(d.lines.reduce((s: number, l: { line_total: number }) => s + l.line_total, 0), 2);
  });

  it("saves the order only on submit, then clears the draft; a second submit says there is no draft", async () => {
    const before = await poCount(a);
    expect((await call(a, "submit_purchase_order")).result.isError).toBeFalsy();
    expect(await poCount(a)).toBe(before + 1);
    expect((await call(a, "show_po_draft")).result.structuredContent.draft).toBeNull();
    const again = await call(a, "submit_purchase_order");
    expect(again.result.isError).toBe(true);
    expect(text(again)).toMatch(/no draft/);
    expect(await poCount(a)).toBe(before + 1);
  });

  it("refuses a submit with no lines and keeps the draft", async () => {
    const id = await ids(a);
    await call(a, "create_purchase_order_draft", { supplier_id: id.supplier, replace_existing: true });
    const r = await call(a, "submit_purchase_order");
    expect(r.result.isError).toBe(true);
    expect(text(r)).toMatch(/no lines/);
    expect((await call(a, "show_po_draft")).result.structuredContent.draft).not.toBeNull();
  });

  it("refuses a supplier or product that is not this company's, and keeps the draft clean", async () => {
    const mine = await ids(a);
    const theirs = await ids(b);
    await call(a, "create_purchase_order_draft", { supplier_id: mine.supplier, replace_existing: true });
    expect((await call(a, "add_po_line", { product_id: theirs.p1, quantity: 1 })).result.isError).toBe(true);
    expect((await call(a, "show_po_draft")).result.structuredContent.draft.lines).toHaveLength(0);
  });

  it("saves one order, not two, when two submits arrive at the same moment", async () => {
    const id = await ids(a);
    await call(a, "create_purchase_order_draft", { supplier_id: id.supplier, replace_existing: true });
    await call(a, "add_po_line", { product_id: id.p1, quantity: 1 });
    const before = await poCount(a);
    const results = await Promise.all([call(a, "submit_purchase_order"), call(a, "submit_purchase_order")]);
    expect(results.filter((r) => !r.result.isError)).toHaveLength(1);
    expect(await poCount(a)).toBe(before + 1);
  });

  it("allows at most 50 lines (checked in the object)", async () => {
    const stub = stubFor();
    await stub.startDraft(1, null, true);
    for (let i = 1; i <= 50; i++) expect((await stub.changeLine(i, 1, "add")).ok).toBe(true);
    expect(await stub.changeLine(51, 1, "add")).toMatchObject({ ok: false, reason: "too_many_lines" });
  });

  it("does not throw away a draft with lines when another is started, unless told to", async () => {
    const stub = stubFor();
    await stub.startDraft(1, null, true);
    await stub.changeLine(7, 2, "add");
    expect(await stub.startDraft(2, null, false)).toMatchObject({ ok: false, reason: "exists" });
    expect((await stub.getDraft())?.supplier_id).toBe(1);
    expect(await stub.startDraft(2, null, true)).toMatchObject({ ok: true });
  });

  it("sets a line to an exact quantity, and removes it with zero", async () => {
    const stub = stubFor();
    await stub.startDraft(1, null, true);
    await stub.changeLine(7, 5, "add");
    expect((await stub.changeLine(7, 2, "set")).ok).toBe(true);
    expect((await stub.getDraft())?.lines).toEqual([{ product_id: 7, quantity: 2 }]);
    await stub.changeLine(7, 0, "set");
    expect((await stub.getDraft())?.lines).toEqual([]);
    expect(await stub.changeLine(7, 0, "set")).toMatchObject({ ok: false, reason: "no_such_line" });
  });
});

describe("a draft belongs to one user in one company", () => {
  it("is not visible to another user of the same company", async () => {
    const id = await ids(a);
    await call(a, "create_purchase_order_draft", { supplier_id: id.supplier, replace_existing: true });
    await call(a, "add_po_line", { product_id: id.p1, quantity: 7 });
    expect((await call(a2, "show_po_draft")).result.structuredContent.draft).toBeNull();
    expect((await call(a, "show_po_draft")).result.structuredContent.draft).not.toBeNull();
  });

  it("is not visible to another company, even when the user id is the same", async () => {
    const id = await ids(dualInA);
    expect(dualInA.userId).toBe(dualHome.userId);
    expect(dualInA.orgId).not.toBe(dualHome.orgId);
    await call(dualInA, "create_purchase_order_draft", { supplier_id: id.supplier, replace_existing: true });
    expect((await call(dualInA, "show_po_draft")).result.structuredContent.draft).not.toBeNull();
    expect((await call(dualHome, "show_po_draft")).result.structuredContent.draft).toBeNull();
    expect((await call(b, "show_po_draft")).result.structuredContent.draft).toBeNull();
  }, 120_000);
});

describe("the rate limit: 20 write calls per user per minute", () => {
  it("lets exactly 20 simultaneous calls through, and tells the model how long to wait", async () => {
    const u = await signIn();
    companies.push(u.orgId);
    const results = await Promise.all(Array.from({ length: 30 }, () => call(u, "confirm_delivery", { order_id: 999999 })));
    // The call itself finds no such order and fails either way, so a refusal by the limit is told apart by its words.
    const refused = results.filter((r) => /Rate limit reached/.test(text(r)));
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
    await Promise.all(Array.from({ length: RATE_LIMIT }, () => call(u, "confirm_delivery", { order_id: 999999 })));
    const writes: [string, Record<string, unknown>][] = [
      ["confirm_delivery", { order_id: 1 }],
      ["create_purchase_order_draft", { supplier_id: 1 }],
      ["add_po_line", { product_id: 1, quantity: 1 }],
      ["submit_purchase_order", {}],
      ["record_stock_movement", { product_id: 1, quantity: 1, reason: "receipt" }],
      ["update_company_settings", { currency: "USD" }],
    ];
    for (const [name, args] of writes) expect(text(await call(u, name, args)), name).toMatch(/Rate limit reached/);
    // Reading is not limited.
    expect((await call(u, "show_po_draft")).result.isError).toBeFalsy();
    expect((await call(u, "get_company_settings")).result.isError).toBeFalsy();
  });

  it("is per user: another user, and the same user in another company, are not slowed down", async () => {
    const u = await signIn();
    companies.push(u.orgId);
    await Promise.all(Array.from({ length: RATE_LIMIT }, () => call(u, "confirm_delivery", { order_id: 999999 })));
    expect(text(await call(u, "confirm_delivery", { order_id: 999999 }))).toMatch(/Rate limit reached/);
    expect(text(await call(a2, "confirm_delivery", { order_id: 999999 }))).not.toMatch(/Rate limit reached/);
    expect(text(await call(dualHome, "confirm_delivery", { order_id: 999999 }))).not.toMatch(/Rate limit reached/);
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
    await stub.startDraft(1, null, true);
    const alarm = await runInDurableObject(stub, async (_i: UserState, state) => state.storage.getAlarm());
    expect(alarm).not.toBeNull();
    // It is due a day after the last change (or sooner, for the rate-limit log).
    expect(alarm!).toBeLessThanOrEqual(Date.now() + DRAFT_TTL_MS + 5_000);
  });

  it("clears a draft untouched for 24 hours and keeps a fresh one", async () => {
    const stale = stubFor();
    await stale.startDraft(1, null, true);
    await stale.changeLine(1, 1, "add");
    await runInDurableObject(stale, async (_i: UserState, state) => {
      const d = (await state.storage.get<{ updatedAt: number }>("draft"))!;
      await state.storage.put("draft", { ...d, updatedAt: Date.now() - DRAFT_TTL_MS - 1_000 });
    });
    expect(await runDurableObjectAlarm(stale)).toBe(true);
    expect(await stale.getDraft()).toBeNull();

    const fresh = stubFor();
    await fresh.startDraft(1, null, true);
    await runDurableObjectAlarm(fresh);
    expect((await fresh.getDraft())?.supplier_id).toBe(1);
  });

  it("leaves nothing and sets no alarm once a quiet object has been cleaned up", async () => {
    const stub = stubFor();
    await stub.startDraft(1, null, true);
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
