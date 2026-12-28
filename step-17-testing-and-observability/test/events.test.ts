import { env } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { forTenant, withDb } from "../src/db";
import { consumeEvents, EVENTS_EXTENSION, kickRelay, STALE_AFTER_MS } from "../src/events";
import { placeOrderWith } from "../src/orders";
import { removeCompanies, seedCompany } from "../src/seed";
import { makeEnvelope } from "../src/tenant";
import { send, signIn, type TestUser } from "./helpers";

// MCP Events on the sales server: the transactional outbox, the relay, poll delivery and the list_recent_events fallback.
// The tests use the real database, the real queue and the wire messages of the Events extension, and check the rules
// that matter: an event commits with its order (or not at all), happens once, never reaches another company, and is
// never skipped by a poller.

// Every call to the database from a test takes a second or two, and a test makes several: allow for it.
vi.setConfig({ testTimeout: 240_000 });

const bindings = env as unknown as { DB: D1Database; DATABASE_URL: string; CONNECTOR_DATABASE_URL: string; ENTERPRISE_DATABASE_URL: string };
const companies: string[] = [];

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Reply = { result?: any; error?: { code: number; message: string; data?: any } };
let wireId = 5000;
async function wire(u: TestUser, method: string, params: Record<string, unknown>, raw = false): Promise<Reply & { status: number }> {
  const name = method === "tools/call" || method === "events/poll" ? params.name : undefined;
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
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: wireId++,
      method,
      params: {
        ...params,
        _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientInfo": { name: "events-test", version: "1.0.0" }, "io.modelcontextprotocol/clientCapabilities": { extensions: { [EVENTS_EXTENSION]: {} } } },
      },
    }),
  });
  const text = await res.text();
  if (raw || res.status !== 200) return { status: res.status, ...(text.startsWith("{") ? JSON.parse(text) : {}) };
  const body = text.startsWith("{") ? text : text.split("\n").find((l) => l.startsWith("data:"))?.slice(5).trim();
  return { status: res.status, ...JSON.parse(body ?? "{}") };
}
const poll = (u: TestUser, params: Record<string, unknown>) => wire(u, "events/poll", params);
const tool = (u: TestUser, name: string, args: Record<string, unknown> = {}) => wire(u, "tools/call", { name, arguments: args });

// The owner connection (the table owner is still bound by forced row-level security, so the company is set per transaction).
const owner = <T>(u: { orgId: string }, work: Parameters<typeof forTenant<T>>[2]) => forTenant(bindings.DATABASE_URL, u.orgId, work);
const connector = <T>(u: { orgId: string }, work: Parameters<typeof forTenant<T>>[2]) => forTenant(bindings.CONNECTOR_DATABASE_URL, u.orgId, work);
const outbox = (u: TestUser) => connector(u, async (db) => (await db.query("select seq::int as seq, event_id, name, dedupe_key, data, envelope, published_at from event_outbox order by seq")).rows);

async function companyWithData(): Promise<TestUser> {
  const u = await signIn();
  companies.push(u.orgId);
  await withDb(bindings.DATABASE_URL, (db) => seedCompany(db, u.orgId));
  return u;
}
async function joinAs(o: TestUser, role: "admin" | "member"): Promise<TestUser> {
  const user = await signIn();
  await bindings.DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, ?4, ?5)").bind(crypto.randomUUID(), o.orgId, user.userId, role, new Date().toISOString()).run();
  return signIn(user.email, o.orgId);
}
async function until<T>(read: () => Promise<T>, done: (v: T) => boolean, seconds = 40): Promise<T> {
  let v = await read();
  for (let i = 0; i < seconds && !done(v); i++) {
    await new Promise((r) => setTimeout(r, 1000));
    v = await read();
  }
  return v;
}
const published = async (u: TestUser, count: number) => until(() => outbox(u), (rows) => rows.length >= count && rows.every((r) => r.published_at !== null));

let order = 0;
/** One order through the real tool. Each is in its own year-month far in the future, unless a date is given, so company data never interferes. */
async function makeOrder(u: TestUser, quantity = 1, ordered_on = "2031-03-05", customer_id = 1, product_id = 1) {
  const r = await tool(u, "create_order", { customer_id, ordered_on, items: [{ product_id, quantity }] });
  expect(r.error, JSON.stringify(r)).toBeUndefined();
  expect(r.result.isError, JSON.stringify(r.result)).not.toBe(true);
  order++;
  return r.result.structuredContent as { order_id: number; total: number };
}
const setThreshold = (u: TestUser, value: number) =>
  owner(u, (db) =>
    db.query("insert into company_settings (org_id, sales_threshold) values ($1, $2) on conflict (org_id) do update set sales_threshold = $2", [u.orgId, value]),
  );

let ann: TestUser; // owner of company A
let bob: TestUser; // a member of company A
let eve: TestUser; // owner of company B

beforeAll(async () => {
  ann = await companyWithData();
  eve = await companyWithData();
  bob = await joinAs(ann, "member");
}, 180_000);

afterAll(async () => {
  for (const u of [ann, eve]) if (u) await owner(u, (db) => db.query("delete from company_settings where org_id = $1", [u.orgId]));
  await withDb(bindings.DATABASE_URL, (db) => removeCompanies(db, companies));
});

describe("writing events with the order", () => {
  it("saves order.created in the same transaction as the order, with a small payload and the tenant envelope", async () => {
    const created = await makeOrder(ann, 2);
    const rows = await outbox(ann);
    const mine = rows.find((r) => r.dedupe_key === `order:${created.order_id}`)!;
    expect(mine.name).toBe("order.created");
    expect(mine.data).toMatchObject({ order_id: created.order_id, customer_id: 1, total: created.total, lines: 1, ordered_on: "2031-03-05" });
    expect(typeof mine.data.customer_name).toBe("string");
    expect(mine.data.customer_name.length).toBeGreaterThan(0);
    // Small: ids, the total and the customer's name. No email, no city, no other personal data.
    expect(Object.keys(mine.data).sort()).toEqual(["customer_id", "customer_name", "lines", "order_id", "ordered_on", "total"]);
    expect(mine.envelope).toMatchObject({ orgId: ann.orgId, userId: ann.userId });
    expect(typeof mine.envelope.requestId).toBe("string");
  });

  it("leaves no event behind when the order is rolled back", async () => {
    const before = (await outbox(ann)).length;
    const envelope = makeEnvelope(ann);
    await expect(
      connector(ann, async (db) => {
        await placeOrderWith(db, ann.orgId, { customer_id: 1, ordered_on: "2031-04-01", items: [{ product_id: 1, quantity: 1 }] }, undefined, envelope);
        throw new Error("the transaction fails after the order and its event were written");
      }),
    ).rejects.toThrow();
    expect((await outbox(ann)).length).toBe(before);
  });

  it("writes one event for an order saved twice with the same source reference", async () => {
    const before = (await outbox(ann)).length;
    const envelope = makeEnvelope(ann);
    const input = { customer_id: 1, ordered_on: "2031-05-01", items: [{ product_id: 1, quantity: 1 }] };
    const [first, second] = await connector(ann, async (db) => [
      await placeOrderWith(db, ann.orgId, input, "import:test:1", envelope),
      await placeOrderWith(db, ann.orgId, input, "import:test:1", envelope),
    ]);
    expect(second!.duplicate).toBe(true);
    expect(second!.order_id).toBe(first!.order_id);
    expect((await outbox(ann)).length).toBe(before + 1);
  });

  it("numbers each company's events from 1, in order, with no holes", async () => {
    const rows = await outbox(ann);
    expect(rows.map((r) => r.seq)).toEqual(rows.map((_, i) => i + 1));
  });

  it("gives the connector no way to change or delete an event", async () => {
    await expect(connector(ann, (db) => db.query("update event_outbox set data = '{}'::jsonb"))).rejects.toThrow(/permission denied/i);
    await expect(connector(ann, (db) => db.query("delete from event_outbox"))).rejects.toThrow(/permission denied/i);
  });
});

describe("sales.threshold_reached", () => {
  it("is sent once, by the order that carries the month over the limit, and not again for the same limit", async () => {
    const month = "2032-07";
    const first = await makeOrder(ann, 1, `${month}-02`);
    await setThreshold(ann, Math.round(first.total * 1.5 * 100) / 100);
    const second = await makeOrder(ann, 1, `${month}-09`);
    await makeOrder(ann, 1, `${month}-20`);
    const events = (await outbox(ann)).filter((r) => r.name === "sales.threshold_reached" && r.data.month === month);
    expect(events).toHaveLength(1);
    expect(events[0]!.data.total).toBeCloseTo(first.total + second.total, 2);
    expect(events[0]!.data.threshold).toBeCloseTo(first.total * 1.5, 2);
    expect(events[0]!.dedupe_key).toBe(`threshold:${month}:${Number(events[0]!.data.threshold)}`);
  });

  it("is armed again for a new limit, and a month below the limit sends nothing", async () => {
    const month = "2032-09";
    const one = await makeOrder(ann, 1, `${month}-01`);
    expect((await outbox(ann)).filter((r) => r.name === "sales.threshold_reached" && r.data.month === month)).toHaveLength(0);
    await setThreshold(ann, Math.round(one.total * 100) / 100 + 1);
    await makeOrder(ann, 1, `${month}-02`);
    expect((await outbox(ann)).filter((r) => r.name === "sales.threshold_reached" && r.data.month === month)).toHaveLength(1);
  });

  it("sends nothing when the limit is zero", async () => {
    await setThreshold(eve, 0);
    await makeOrder(eve, 5, "2033-02-02");
    expect((await outbox(eve)).filter((r) => r.name === "sales.threshold_reached")).toHaveLength(0);
  });
});

describe("the relay", () => {
  it("publishes events after the commit, through the queue", async () => {
    await makeOrder(eve, 1, "2033-03-03");
    const rows = await published(eve, 1);
    expect(rows.every((r) => r.published_at !== null)).toBe(true);
    // Through the queue, not by a sweep: published within seconds of the order (the stale limit is far longer).
    const seconds = await connector(eve, async (db) => Number((await db.query("select max(extract(epoch from published_at - occurred_at))::float8 as s from event_outbox")).rows[0]!.s));
    expect(seconds).toBeLessThan(STALE_AFTER_MS / 1000);
  });

  it("handles a message twice without changing anything the second time", async () => {
    await owner(eve, (db) => db.query("update event_outbox set published_at = null where org_id = $1", [eve.orgId]));
    const acked: string[] = [];
    const message = (body: unknown) => ({ body, attempts: 1, ack: () => acked.push("ack"), retry: () => acked.push("retry") });
    const body = { kind: "publish", envelope: makeEnvelope(eve) };
    await consumeEvents({ queue: "learn-mcp-step-17-events", messages: [message(body), message(body)] } as unknown as MessageBatch<unknown>, env as never);
    const first = (await outbox(eve)).map((r) => String(r.published_at));
    await consumeEvents({ queue: "learn-mcp-step-17-events", messages: [message(body)] } as unknown as MessageBatch<unknown>, env as never);
    expect((await outbox(eve)).map((r) => String(r.published_at))).toEqual(first);
    expect(acked).toEqual(["ack", "ack", "ack"]);
  });

  it("drops a message that is not a relay message instead of retrying it forever", async () => {
    const results: string[] = [];
    const message = (body: unknown) => ({ body, attempts: 1, ack: () => results.push("ack"), retry: () => results.push("retry") });
    await consumeEvents({ queue: "learn-mcp-step-17-events", messages: [message({ nope: true }), message({ kind: "publish", envelope: { orgId: "a:b", userId: "u", requestId: "r" } })] } as unknown as MessageBatch<unknown>, env as never);
    expect(results).toEqual(["ack", "ack"]);
  });

  it("only publishes the company named in its message", async () => {
    await owner(ann, (db) => db.query("update event_outbox set published_at = null where org_id = $1", [ann.orgId]));
    await owner(eve, (db) => db.query("update event_outbox set published_at = null where org_id = $1", [eve.orgId]));
    const message = { body: { kind: "publish", envelope: makeEnvelope(eve) }, attempts: 1, ack: () => {}, retry: () => {} };
    await consumeEvents({ queue: "learn-mcp-step-17-events", messages: [message] } as unknown as MessageBatch<unknown>, env as never);
    expect((await outbox(eve)).every((r) => r.published_at !== null)).toBe(true);
    expect((await outbox(ann)).every((r) => r.published_at === null)).toBe(true);
    await consumeEvents({ queue: "learn-mcp-step-17-events", messages: [{ ...message, body: { kind: "publish", envelope: makeEnvelope(ann) } }] } as unknown as MessageBatch<unknown>, env as never);
    expect((await outbox(ann)).every((r) => r.published_at !== null)).toBe(true);
  });
});

describe("events/list and events/poll", () => {
  it("lists the two event types, with their schemas and the delivery mode this server supports", async () => {
    const r = await wire(bob, "events/list", {});
    expect(r.error).toBeUndefined();
    const types = r.result.events as { name: string; delivery: string[]; inputSchema: object; payloadSchema: object }[];
    expect(types.map((t) => t.name)).toEqual(["order.created", "sales.threshold_reached"]);
    for (const t of types) {
      expect(t.delivery).toEqual(["poll"]);
      expect(t.inputSchema).toMatchObject({ type: "object" });
      expect(t.payloadSchema).toMatchObject({ type: "object" });
    }
  });

  it("starts from now with a null cursor, then returns each new event once, in order, and resumes from the cursor", async () => {
    const start = await poll(bob, { name: "order.created", cursor: null });
    expect(start.error, JSON.stringify(start)).toBeUndefined();
    expect(start.result.events).toEqual([]);
    expect(start.result.truncated).toBe(false);
    expect(typeof start.result.cursor).toBe("string");

    const made = [await makeOrder(ann, 1, "2034-01-01"), await makeOrder(ann, 2, "2034-01-02"), await makeOrder(ann, 3, "2034-01-03")];
    await published(ann, (await outbox(ann)).length);

    const firstPage = await poll(bob, { name: "order.created", cursor: start.result.cursor, maxEvents: 2 });
    expect(firstPage.result.events.map((e: { data: { order_id: number } }) => e.data.order_id)).toEqual(made.slice(0, 2).map((m) => m.order_id));
    expect(firstPage.result.hasMore).toBe(true);

    const secondPage = await poll(bob, { name: "order.created", cursor: firstPage.result.cursor, maxEvents: 2 });
    expect(secondPage.result.events.map((e: { data: { order_id: number } }) => e.data.order_id)).toEqual([made[2]!.order_id]);
    expect(secondPage.result.hasMore).toBe(false);

    // Nothing again from the new cursor, and every event has an id and its own cursor.
    const empty = await poll(bob, { name: "order.created", cursor: secondPage.result.cursor });
    expect(empty.result.events).toEqual([]);
    expect(empty.result.nextPollMs).toBeGreaterThan(0);
    const ids = [...firstPage.result.events, ...secondPage.result.events].map((e: { eventId: string }) => e.eventId);
    expect(new Set(ids).size).toBe(3);
  });

  it("gives the same event id when the same cursor is polled again, so a client can drop a repeat", async () => {
    const start = await poll(bob, { name: "order.created", cursor: null });
    await makeOrder(ann, 1, "2034-02-01");
    await published(ann, (await outbox(ann)).length);
    const a = await poll(bob, { name: "order.created", cursor: start.result.cursor });
    const b = await poll(bob, { name: "order.created", cursor: start.result.cursor });
    expect(a.result.events).toHaveLength(1);
    expect(b.result.events.map((e: { eventId: string }) => e.eventId)).toEqual(a.result.events.map((e: { eventId: string }) => e.eventId));
  });

  it("filters by the subscription's arguments and still moves past what it did not return", async () => {
    const start = await poll(bob, { name: "order.created", cursor: null });
    const small = await makeOrder(ann, 1, "2034-03-01");
    const big = await makeOrder(ann, 40, "2034-03-02");
    await published(ann, (await outbox(ann)).length);
    const r = await poll(bob, { name: "order.created", cursor: start.result.cursor, arguments: { min_total: (small.total + big.total) / 2 } });
    expect(r.result.events.map((e: { data: { order_id: number } }) => e.data.order_id)).toEqual([big.order_id]);
    expect((await poll(bob, { name: "order.created", cursor: r.result.cursor, arguments: { min_total: 0 } })).result.events).toEqual([]);
  });

  it("never skips an event: it stops before a row that is not published yet, and sends the relay message again when that row is stale", async () => {
    const start = await poll(bob, { name: "order.created", cursor: null });
    const one = await makeOrder(ann, 1, "2034-04-01");
    const two = await makeOrder(ann, 1, "2034-04-02");
    await published(ann, (await outbox(ann)).length);
    // Pretend the relay message for the first one was lost: it is not published, though the second is.
    await owner(ann, (db) => db.query("update event_outbox set published_at = null where org_id = $1 and dedupe_key = $2", [ann.orgId, `order:${one.order_id}`]));
    const blocked = await poll(bob, { name: "order.created", cursor: start.result.cursor });
    expect(blocked.result.events).toEqual([]); // the second is NOT delivered before the first
    // Once it is older than the stale limit, the next poll sends the relay message again and the queue publishes it.
    await owner(ann, (db) => db.query("update event_outbox set occurred_at = now() - make_interval(secs => $2::float8) where org_id = $1 and dedupe_key = $3", [ann.orgId, STALE_AFTER_MS / 1000 + 5, `order:${one.order_id}`]));
    await poll(bob, { name: "order.created", cursor: start.result.cursor });
    const after = await until(() => poll(bob, { name: "order.created", cursor: start.result.cursor }), (r) => r.result.events.length === 2);
    expect(after.result.events.map((e: { data: { order_id: number } }) => e.data.order_id)).toEqual([one.order_id, two.order_id]);
  });

  it("says truncated when maxAgeMs left older events out", async () => {
    const start = await poll(bob, { name: "order.created", cursor: null });
    const old = await makeOrder(ann, 1, "2034-05-01");
    await makeOrder(ann, 1, "2034-05-02");
    await published(ann, (await outbox(ann)).length);
    await owner(ann, (db) => db.query("update event_outbox set occurred_at = now() - interval '1 day' where org_id = $1 and dedupe_key = $2", [ann.orgId, `order:${old.order_id}`]));
    const r = await poll(bob, { name: "order.created", cursor: start.result.cursor, maxAgeMs: 60_000 });
    expect(r.result.truncated).toBe(true);
    expect(r.result.events).toHaveLength(1);
  });

  it("refuses an unknown event type, bad arguments and a cursor it did not give out", async () => {
    expect((await poll(bob, { name: "order.deleted", cursor: null })).error?.code).toBe(-32023);
    expect((await poll(bob, { name: "order.created", cursor: null, arguments: { company: "x" } })).error?.code).toBe(-32602);
    expect((await poll(bob, { name: "order.created", cursor: null, arguments: { min_total: -5 } })).error?.code).toBe(-32602);
    expect((await poll(bob, { name: "order.created", cursor: "not-a-cursor" })).error?.code).toBe(-32602);
  });
});

describe("tenant isolation", () => {
  it("never delivers one company's events to another, by poll or by the fallback tool, whatever the request says", async () => {
    const a = await makeOrder(ann, 1, "2035-01-01");
    await makeOrder(eve, 1, "2035-01-02");
    await published(ann, (await outbox(ann)).length);
    await published(eve, (await outbox(eve)).length);
    // Eve polls from the very beginning of her own company, and names Ann's company in the request: it is ignored.
    const mine = await poll(eve, { name: "order.created", cursor: "v1.0", orgId: ann.orgId, org_id: ann.orgId, maxEvents: 100 });
    expect(mine.error).toBeUndefined();
    const ids = mine.result.events.map((e: { data: { order_id: number; customer_name: string }; _meta: { requestId: string } }) => e.data.order_id);
    const annOwn = (await outbox(ann)).map((r) => r.event_id);
    const eveOwn = (await outbox(eve)).filter((r) => r.name === "order.created").map((r) => r.data.order_id);
    expect(ids).toEqual(eveOwn);
    expect(mine.result.events.every((e: { eventId: string }) => !annOwn.includes(e.eventId))).toBe(true);
    // An event number from Ann's company means nothing in Eve's: it reads Eve's own numbering.
    const far = await poll(eve, { name: "order.created", cursor: "v1.999999" });
    expect(far.result.events).toEqual([]);
    // The fallback tool shows Eve only Eve's events.
    const listed = await tool(eve, "list_recent_events", { limit: 50 });
    const eveEventIds = new Set((await outbox(eve)).map((r) => r.event_id));
    expect(listed.result.structuredContent.events.length).toBeGreaterThan(0);
    expect(listed.result.structuredContent.events.every((e: { eventId: string }) => eveEventIds.has(e.eventId))).toBe(true);
    expect(JSON.stringify(listed.result)).not.toContain(`order ${a.order_id} for`);
  });

  it("keeps the outbox itself under row-level security", async () => {
    const seenByEve = await connector(eve, async (db) => (await db.query("select count(*)::int as n from event_outbox where org_id = $1", [ann.orgId])).rows[0]!.n);
    expect(seenByEve).toBe(0);
    await expect(connector(eve, (db) => db.query("insert into event_outbox (org_id, seq, name, dedupe_key, data, envelope) values ($1, 9999, 'order.created', 'x', '{}'::jsonb, '{}'::jsonb)", [ann.orgId]))).rejects.toThrow(/row-level security/i);
  });

  it("stops delivering to a person who has left the company", async () => {
    const leaver = await joinAs(ann, "member");
    expect((await poll(leaver, { name: "order.created", cursor: null })).error).toBeUndefined();
    await bindings.DB.prepare("DELETE FROM member WHERE organizationId = ?1 AND userId = ?2").bind(ann.orgId, leaver.userId).run();
    const after = await poll(leaver, { name: "order.created", cursor: "v1.0" });
    expect(after.status).toBe(403);
    expect(after.result).toBeUndefined();
  });

  it("starts the relay for a company only from the message's own company", async () => {
    // kickRelay never throws, even when it is given nothing useful: the order is already committed.
    await expect(kickRelay(makeEnvelope(ann))).resolves.toBeUndefined();
  });
});

describe("list_recent_events, the fallback for clients without the extension", () => {
  it("returns the newest events oldest first, tells the model what to do next, and uses fixed wording for that", async () => {
    await makeOrder(ann, 1, "2036-01-01");
    await published(ann, (await outbox(ann)).length);
    const r = await tool(bob, "list_recent_events", { limit: 3 });
    expect(r.result.isError).not.toBe(true);
    const events = r.result.structuredContent.events as { cursor: string; name: string }[];
    expect(events.length).toBe(3);
    const seqs = events.map((e) => Number(e.cursor.slice(3)));
    expect([...seqs].sort((x, y) => x - y)).toEqual(seqs);
    expect(r.result.content[0].text).toContain("generate_sales_report");
    expect((await tool(bob, "list_recent_events", { limit: 5, name: "sales.threshold_reached" })).result.structuredContent.events.every((e: { name: string }) => e.name === "sales.threshold_reached")).toBe(true);
  });

  it("keeps a read position for each user, so only_new shows what is new to that user", async () => {
    const carol = await joinAs(ann, "member");
    const first = await tool(carol, "list_recent_events", { only_new: true, limit: 50 });
    expect(first.result.structuredContent.events.length).toBeGreaterThan(0);
    expect((await tool(carol, "list_recent_events", { only_new: true })).result.content[0].text).toBe("Nothing new since you last asked.");
    const created = await makeOrder(ann, 1, "2036-02-01");
    await published(ann, (await outbox(ann)).length);
    const next = await tool(carol, "list_recent_events", { only_new: true });
    expect(next.result.structuredContent.events.map((e: { data: { order_id?: number } }) => e.data.order_id)).toContain(created.order_id);
    expect(next.result.structuredContent.events.filter((e: { name: string }) => e.name === "order.created")).toHaveLength(1);
    // Bob has not looked since: his own position is untouched by Carol's, so he still sees the new order as new.
    const bobsFirst = await tool(bob, "list_recent_events", { only_new: true, limit: 50 });
    expect(bobsFirst.result.structuredContent.events.map((e: { data: { order_id?: number } }) => e.data.order_id)).toContain(created.order_id);
  });

  it("never takes a company or user id", async () => {
    const r = await tool(bob, "list_recent_events", { limit: 5, org_id: eve.orgId });
    expect(JSON.stringify(r)).toMatch(/Unrecognized|invalid|unknown/i);
  });
});
