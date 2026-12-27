import { env } from "cloudflare:workers";
import { createExecutionContext, createMessageBatch, getQueueResult } from "cloudflare:test";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { forTenant, withDb } from "../src/db";
import { BATCH_SIZE, consumeDeadLetters, consumeImports, MAX_IMPORT_ROWS, parseImportCsv, type ImportMessage, type ImportRow } from "../src/imports";
import { placeOrder } from "../src/orders";
import { dataFor } from "../src/router";
import { removeCompanies, seedCompany } from "../src/seed";
import { makeEnvelope } from "../src/tenant";
import { client, signIn, type TestUser } from "./helpers";

// Background bulk import: the tool queues batches, the consumer saves them, the status tool reports.
// The end-to-end test uses the real queue and consumer. The rest hand the consumer messages directly, so the
// tests can send the same message twice, send a bad one, or change a role first.

const bindings = env as unknown as { DB: D1Database; DATABASE_URL: string; CONNECTOR_DATABASE_URL: string; HYPERDRIVE: Hyperdrive; HYPERDRIVE_ENTERPRISE: Hyperdrive };
const companies: string[] = [];

type Result = { result: { isError?: boolean; content: { text: string }[]; structuredContent?: any } }; // eslint-disable-line @typescript-eslint/no-explicit-any
const call = (u: TestUser, name: string, args: Record<string, unknown> = {}) => client(u).call(name, args) as Promise<Result>;
const text = (r: Result) => r.result.content[0]!.text;
const sql = <T>(u: { orgId: string }, work: Parameters<typeof forTenant<T>>[2]) => forTenant(bindings.CONNECTOR_DATABASE_URL, u.orgId, work);
const count = (u: TestUser, table: string, where = "true") => sql(u, async (db) => Number((await db.query(`select count(*)::int as n from ${table} where ${where}`)).rows[0].n));

async function companyWithData(): Promise<TestUser> {
  const u = await signIn();
  companies.push(u.orgId);
  await withDb(bindings.DATABASE_URL, (db) => seedCompany(db, u.orgId));
  return u;
}
async function ids(u: TestUser) {
  const form = (await call(u, "show_order_form")).result.structuredContent;
  return { customer: form.customers[0].customer_id as number, product: form.products[0].product_id as number };
}
const csv = (rows: string[]) => ["customer_id,ordered_on,product_id,quantity", ...rows].join("\n");

/** Records an import the way the tool does, so a hand-made message has something to belong to. */
async function recordImport(u: TestUser, total: number): Promise<string> {
  const importId = crypto.randomUUID();
  await sql(u, (db) => db.query("insert into imports (org_id, import_id, created_by, total_rows, total_batches) values ($1, $2, $3, $4, 1)", [u.orgId, importId, u.userId, total]));
  return importId;
}
const message = (u: { orgId: string; userId: string }, importId: string, rows: ImportRow[]): ImportMessage => ({
  envelope: makeEnvelope({ orgId: u.orgId, userId: u.userId }),
  importId,
  batch: 0,
  rows,
});
/** Delivers messages to a consumer and reports which were acknowledged and which retried. */
async function deliver(consumer: typeof consumeImports, bodies: unknown[]) {
  const batch = createMessageBatch("learn-mcp-step-12-order-imports", bodies.map((body, i) => ({ id: `m${i}`, timestamp: new Date(), attempts: 1, body })));
  const ctx = createExecutionContext();
  await consumer(batch, env as unknown as Env);
  return getQueueResult(batch, ctx);
}
async function statusOf(u: TestUser, importId: string) {
  return (await call(u, "get_import_status", { import_id: importId })).result.structuredContent.imports[0];
}
const row = (n: number, c: number, p: number, qty: string | number = 1, date = "2026-03-31"): ImportRow => ({ row: n, fields: [String(c), date, String(p), String(qty)] });

let a: TestUser; // owner of company A
let aMember: TestUser; // a plain member of company A
let b: TestUser; // owner of company B
let ref: { customer: number; product: number };

beforeAll(async () => {
  a = await companyWithData();
  b = await companyWithData();
  const user = await signIn();
  await bindings.DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, 'member', ?4)").bind(crypto.randomUUID(), a.orgId, user.userId, new Date().toISOString()).run();
  aMember = await signIn(user.email, a.orgId);
  ref = await ids(a);
}, 180_000);

afterAll(async () => {
  await withDb(bindings.DATABASE_URL, (db) => removeCompanies(db, companies));
});

describe("parseImportCsv", () => {
  it("accepts the header and numbers rows by their line in the file", () => {
    const r = parseImportCsv("customer_id,ordered_on,product_id,quantity\r\n1,2026-01-01,2,3\r\n\r\n4,2026-01-02,5,6\r\n");
    expect(r).toEqual({ ok: true, rows: [{ row: 2, fields: ["1", "2026-01-01", "2", "3"] }, { row: 4, fields: ["4", "2026-01-02", "5", "6"] }] });
  });
  it("refuses a wrong header, an empty file, no rows, and too many rows or characters", () => {
    expect(parseImportCsv("a,b,c").ok).toBe(false);
    expect(parseImportCsv("   \n").ok).toBe(false);
    expect(parseImportCsv("customer_id,ordered_on,product_id,quantity\n").ok).toBe(false);
    const many = csv(Array.from({ length: MAX_IMPORT_ROWS + 1 }, () => "1,2026-01-01,1,1"));
    expect(parseImportCsv(many)).toMatchObject({ ok: false, error: expect.stringContaining("Too many rows") });
    expect(parseImportCsv("x".repeat(40_001))).toMatchObject({ ok: false, error: expect.stringContaining("too long") });
  });
});

describe("bulk_import_orders and get_import_status, end to end", () => {
  it("imports good rows in the background, reports bad rows with reasons, and finishes", async () => {
    const before = await count(a, "orders");
    const start = await call(a, "bulk_import_orders", {
      csv: csv([
        `${ref.customer},2026-03-01,${ref.product},2`,
        `${ref.customer},not-a-date,${ref.product},2`, // row 3
        `${ref.customer},2026-03-02,${ref.product},0`, // row 4
        `99999,2026-03-03,${ref.product},1`, // row 5
        `${ref.customer},2026-03-04,${ref.product},5`,
      ]),
    });
    expect(start.result.isError).toBeFalsy();
    const { import_id, total_rows } = start.result.structuredContent;
    expect(total_rows).toBe(5);

    let s = await statusOf(a, import_id);
    for (let i = 0; i < 40 && s.state === "running"; i++) {
      await new Promise((r) => setTimeout(r, 1000));
      s = await statusOf(a, import_id);
    }
    expect(s.state).toBe("finished");
    expect(s.rows_done).toBe(2);
    expect(s.rows_failed).toBe(3);
    expect(s.failed_rows.map((f: { row: number }) => f.row)).toEqual([3, 4, 5]);
    expect(s.failed_rows[2].reason).toMatch(/not found/i);
    expect(await count(a, "orders")).toBe(before + 2);
  }, 90_000);

  it("only a company admin can start an import", async () => {
    const r = await call(aMember, "bulk_import_orders", { csv: csv([`${ref.customer},2026-03-01,${ref.product},1`]) });
    expect(r.result.isError).toBe(true);
    expect(text(r)).toContain("403");
  });

  it("says what is wrong with a bad header", async () => {
    const r = await call(a, "bulk_import_orders", { csv: "id,date\n1,2" });
    expect(r.result.isError).toBe(true);
    expect(text(r)).toContain("customer_id,ordered_on,product_id,quantity");
  });

  it("shows an import only to the person who started it", async () => {
    const importId = await recordImport(a, 1);
    expect((await call(a, "get_import_status", { import_id: importId })).result.isError).toBeFalsy();
    expect((await call(aMember, "get_import_status", { import_id: importId })).result.isError).toBe(true); // same company, other user
    expect((await call(b, "get_import_status", { import_id: importId })).result.isError).toBe(true); // other company
  });
});

describe("the consumer", () => {
  it("saves each row once, however many times the same message arrives", async () => {
    const importId = await recordImport(a, 2);
    const msg = message(a, importId, [row(2, ref.customer, ref.product, 1), row(3, ref.customer, ref.product, 2)]);
    const before = await count(a, "orders");
    for (let i = 0; i < 3; i++) {
      const r = await deliver(consumeImports, [msg]);
      expect(r.explicitAcks).toEqual(["m0"]);
      expect(r.retryMessages).toEqual([]);
    }
    expect(await count(a, "orders")).toBe(before + 2);
    expect(await count(a, "import_rows", `import_id = '${importId}'`)).toBe(2);
    expect(await count(a, "orders", `source_ref like 'import:${importId}:%'`)).toBe(2);
  }, 90_000);

  it("rolls back a bad row alone and keeps the good rows in the same batch", async () => {
    const importId = await recordImport(a, 3);
    await deliver(consumeImports, [message(a, importId, [row(2, ref.customer, ref.product, 1), row(3, 424242, ref.product, 1), row(4, ref.customer, ref.product, 1)])]);
    const s = await statusOf(a, importId);
    expect(s).toMatchObject({ state: "finished", rows_done: 2, rows_failed: 1 });
    expect(await count(a, "orders", `source_ref like 'import:${importId}:%'`)).toBe(2);
  }, 90_000);

  it("writes no orders when the person who started the import has been demoted", async () => {
    const u = await signIn();
    await bindings.DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, 'admin', ?4)").bind(crypto.randomUUID(), a.orgId, u.userId, new Date().toISOString()).run();
    const admin = await signIn(u.email, a.orgId);
    const importId = await recordImport(admin, 1);
    await bindings.DB.prepare("UPDATE member SET role = 'member' WHERE organizationId = ?1 AND userId = ?2").bind(a.orgId, u.userId).run();
    const before = await count(a, "orders");
    const r = await deliver(consumeImports, [message(admin, importId, [row(2, ref.customer, ref.product, 1)])]);
    expect(r.explicitAcks).toEqual(["m0"]);
    expect(await count(a, "orders")).toBe(before);
  }, 90_000);

  it("reports a demotion as a refusal with a reason", async () => {
    const u = await signIn();
    await bindings.DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, 'admin', ?4)").bind(crypto.randomUUID(), a.orgId, u.userId, new Date().toISOString()).run();
    const admin = await signIn(u.email, a.orgId);
    const importId = await recordImport(admin, 1);
    await bindings.DB.prepare("UPDATE member SET role = 'member' WHERE organizationId = ?1 AND userId = ?2").bind(a.orgId, u.userId).run();
    await deliver(consumeImports, [message(admin, importId, [row(2, ref.customer, ref.product, 1)])]);
    const refused = await sql(a, async (db) => (await db.query("select status, refused_reason from imports where import_id = $1", [importId])).rows[0]);
    expect(refused.status).toBe("refused");
    expect(refused.refused_reason).toMatch(/no longer allowed/);
  }, 90_000);

  it("refuses an import whose starter has been removed from the company", async () => {
    const u = await signIn();
    await bindings.DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, 'admin', ?4)").bind(crypto.randomUUID(), a.orgId, u.userId, new Date().toISOString()).run();
    const admin = await signIn(u.email, a.orgId);
    const importId = await recordImport(admin, 1);
    await bindings.DB.prepare("DELETE FROM member WHERE organizationId = ?1 AND userId = ?2").bind(a.orgId, u.userId).run();
    const before = await count(a, "orders");
    await deliver(consumeImports, [message(admin, importId, [row(2, ref.customer, ref.product, 1)])]);
    expect(await count(a, "orders")).toBe(before);
    expect((await sql(a, async (db) => (await db.query("select refused_reason from imports where import_id = $1", [importId])).rows[0])).refused_reason).toMatch(/no longer a member/);
  }, 90_000);

  it("removes the user in the middle of an import: the first batch is saved, the second is refused and writes nothing", async () => {
    const u = await signIn();
    await bindings.DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, 'admin', ?4)").bind(crypto.randomUUID(), a.orgId, u.userId, new Date().toISOString()).run();
    const admin = await signIn(u.email, a.orgId);
    const importId = await recordImport(admin, 2);
    const first = message(admin, importId, [row(2, ref.customer, ref.product, 1)]);
    const second = { ...message(admin, importId, [row(3, ref.customer, ref.product, 1)]), batch: 1 };
    await deliver(consumeImports, [first]);
    expect(await count(a, "orders", `source_ref = 'import:${importId}:2'`)).toBe(1);
    await bindings.DB.prepare("DELETE FROM member WHERE organizationId = ?1 AND userId = ?2").bind(a.orgId, u.userId).run();
    const r = await deliver(consumeImports, [second]);
    expect(r.explicitAcks).toEqual(["m0"]);
    expect(await count(a, "orders", `source_ref = 'import:${importId}:3'`)).toBe(0);
    const state = await sql(a, async (db) => (await db.query("select status, refused_reason from imports where import_id = $1", [importId])).rows[0]);
    expect(state.status).toBe("refused");
    expect(state.refused_reason).toMatch(/no longer a member/);
    expect(await count(a, "import_rows", `import_id = '${importId}' and status = 'done'`)).toBe(1); // what was saved while allowed stays
  }, 90_000);

  it("never lets a message reach another company's import", async () => {
    const importId = await recordImport(a, 1);
    const before = await count(a, "orders");
    // Company B's envelope, company A's import id.
    const r = await deliver(consumeImports, [message(b, importId, [row(2, ref.customer, ref.product, 1)])]);
    expect(r.explicitAcks).toEqual(["m0"]); // dropped, not retried
    expect(await count(a, "orders")).toBe(before);
    expect(await count(a, "import_rows", `import_id = '${importId}'`)).toBe(0);
  }, 90_000);

  it("drops a message from someone other than the import's owner", async () => {
    const importId = await recordImport(a, 1);
    const before = await count(a, "orders");
    const r = await deliver(consumeImports, [message(aMember, importId, [row(2, ref.customer, ref.product, 1)])]);
    expect(r.explicitAcks).toEqual(["m0"]);
    expect(await count(a, "orders")).toBe(before);
  }, 90_000);

  it("drops malformed messages without retrying them", async () => {
    const r = await deliver(consumeImports, ["nonsense", { importId: "x" }, { ...message(a, crypto.randomUUID(), [row(2, 1, 1)]), envelope: { nope: true } }]);
    expect(r.explicitAcks).toEqual(["m0", "m1", "m2"]);
    expect(r.retryMessages).toEqual([]);
  });

  it("retries when the database is unreachable instead of losing the rows", async () => {
    const importId = await recordImport(a, 1);
    const broken = { ...(env as unknown as Env), HYPERDRIVE: { connectionString: "postgres://x:y@127.0.0.1:1/none" } } as unknown as Env;
    const batch = createMessageBatch("learn-mcp-step-12-order-imports", [{ id: "m0", timestamp: new Date(), attempts: 1, body: message(a, importId, [row(2, ref.customer, ref.product, 1)]) }]);
    const ctx = createExecutionContext();
    await consumeImports(batch, broken);
    const r = await getQueueResult(batch, ctx);
    expect(r.retryMessages.map((m) => m.msgId)).toEqual(["m0"]);
    expect(r.explicitAcks).toEqual([]);
  }, 90_000);
});

describe("the dead-letter consumer", () => {
  it("marks the rows of a message that ran out of retries as failed, so the import finishes", async () => {
    const importId = await recordImport(a, 2);
    const r = await deliver(consumeDeadLetters, [message(a, importId, [row(2, ref.customer, ref.product, 1), row(3, ref.customer, ref.product, 1)])]);
    expect(r.explicitAcks).toEqual(["m0"]);
    const s = await statusOf(a, importId);
    expect(s).toMatchObject({ state: "finished", rows_done: 0, rows_failed: 2 });
    expect(s.failed_rows[0].reason).toMatch(/several tries/);
  }, 90_000);

  it("does not overwrite rows that were already saved", async () => {
    const importId = await recordImport(a, 2);
    await deliver(consumeImports, [message(a, importId, [row(2, ref.customer, ref.product, 1)])]);
    await deliver(consumeDeadLetters, [message(a, importId, [row(2, ref.customer, ref.product, 1), row(3, ref.customer, ref.product, 1)])]);
    expect(await statusOf(a, importId)).toMatchObject({ rows_done: 1, rows_failed: 1 });
  }, 90_000);
});

describe("placeOrder with a source reference (the Step 11 idempotency gap)", () => {
  it("saving the same source twice returns the first order and writes no second one", async () => {
    const data = dataFor(env as unknown as Env, a.orgId, { tier: "shared", binding: "HYPERDRIVE" });
    const input = { customer_id: ref.customer, ordered_on: "2026-04-01", items: [{ product_id: ref.product, quantity: 3 }] };
    const ref1 = `draft:${crypto.randomUUID()}`;
    const first = await placeOrder(data, a.orgId, input, ref1);
    const second = await placeOrder(data, a.orgId, input, ref1);
    expect(first.duplicate).toBe(false);
    expect(second).toMatchObject({ duplicate: true, order_id: first.order_id, lines: 1, total: first.total });
    expect(await count(a, "orders", `source_ref = '${ref1}'`)).toBe(1);
    // Without a source reference every call is a new order, as create_order always was.
    const x = await placeOrder(data, a.orgId, input);
    const y = await placeOrder(data, a.orgId, input);
    expect(y.order_id).toBe(x.order_id + 1);
  }, 90_000);

  it("two orders saved at the same moment get different numbers", async () => {
    const data = dataFor(env as unknown as Env, a.orgId, { tier: "shared", binding: "HYPERDRIVE" });
    const input = { customer_id: ref.customer, ordered_on: "2026-04-02", items: [{ product_id: ref.product, quantity: 1 }] };
    const all = await Promise.all([1, 2, 3, 4].map(() => placeOrder(data, a.orgId, input)));
    expect(new Set(all.map((o) => o.order_id)).size).toBe(4);
  }, 90_000);
});

it("uses the batch size the queue config assumes", () => {
  expect(BATCH_SIZE).toBe(50);
});
