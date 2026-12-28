import { ProtocolError, ProtocolErrorCode, type McpServer } from "@modelcontextprotocol/server";
import { env } from "cloudflare:workers";
import type pg from "pg";
import { z } from "zod";
import { dataFor, routeFor, type RouterEnv, type TenantData } from "./router";
import { makeEnvelope, parseEnvelope, type Caller, type TenantEnvelope } from "./tenant";
import type { UserState } from "./user-state";
import { withSpan } from "./observe";
import { describeError } from "./redact";

// MCP Events (the io.modelcontextprotocol/events extension, Beta) on the sales server.
//
//   1. WRITE    An order commits together with its event rows in `event_outbox` (the transactional outbox): a rolled-back
//               order leaves no event, and a committed order cannot lose one.
//   2. RELAY    After the commit a small message goes on the events queue. Its consumer marks the company's rows
//               published. A slow or broken client never touches this path, so create_order never waits for a client.
//   3. DELIVER  Clients POLL (events/poll). The server holds no per-client state: the client keeps its cursor, which is
//               the company's own event number. A poll reads up to the oldest row that is not published yet, so no event
//               is skipped. If that row is stuck (the queue message was lost), the poll sends the relay message again.
//   4. FALLBACK list_recent_events returns the same events as a plain tool, for clients without the extension.
// Push needs a connection held open and webhook needs a callback the server trusts; a stateless Worker uses neither.

export const EVENTS_EXTENSION = "io.modelcontextprotocol/events";
export const ORDER_CREATED = "order.created";
export const THRESHOLD_REACHED = "sales.threshold_reached";
export const NEXT_POLL_MS = 10_000;
/** A row still unpublished after this long means its queue message did not do its job: send it again. */
export const STALE_AFTER_MS = 20_000;
const MAX_EVENTS = 100;

// --- The two event types, as events/list describes them ----------------------------------------------------------

export const EVENT_TYPES = [
  {
    name: ORDER_CREATED,
    title: "Order created",
    description:
      "A new order was saved in your company (through create_order, a submitted draft or a bulk import). The payload has the order number, the customer's id and name, the order total, the number of lines and the order date. It carries no email address or city: read the order with its tools if you need more.",
    delivery: ["poll"],
    inputSchema: {
      type: "object",
      properties: { min_total: { type: "number", minimum: 0, description: "Only orders whose total is at least this amount." } },
      additionalProperties: false,
    },
    payloadSchema: {
      type: "object",
      properties: {
        order_id: { type: "integer" },
        customer_id: { type: "integer" },
        customer_name: { type: "string" },
        total: { type: "number" },
        lines: { type: "integer" },
        ordered_on: { type: "string", description: "YYYY-MM-DD" },
      },
      required: ["order_id", "customer_id", "customer_name", "total", "lines", "ordered_on"],
    },
  },
  {
    name: THRESHOLD_REACHED,
    title: "Monthly sales threshold reached",
    description:
      "The company's sales for a calendar month crossed its sales_threshold setting. It happens once per month for each threshold value, at the order that carried the month over it. The payload has the month, the month's total so far and the threshold.",
    delivery: ["poll"],
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    payloadSchema: {
      type: "object",
      properties: { month: { type: "string", description: "YYYY-MM" }, total: { type: "number" }, threshold: { type: "number" } },
      required: ["month", "total", "threshold"],
    },
  },
] as const;

const ARGUMENTS: Record<string, z.ZodType<{ min_total?: number }>> = {
  [ORDER_CREATED]: z.strictObject({ min_total: z.number().min(0).max(1_000_000_000).optional() }),
  [THRESHOLD_REACHED]: z.strictObject({}),
};

// --- Cursors: the company's own event number, wrapped so that clients treat it as opaque ---------------------------

const CURSOR = /^v1\.(\d{1,15})$/;
export const cursorOf = (seq: number): string => `v1.${seq}`;
/** The event number inside a cursor, or null if the text is not one of our cursors. */
export const seqOf = (cursor: string): number | null => {
  const m = CURSOR.exec(cursor);
  return m ? Number(m[1]) : null;
};

const round2 = (n: number): number => Math.round(n * 100) / 100;

// --- 1. WRITE: inside the order's own transaction ---------------------------------------------------------------

export type OrderFacts = { order_id: number; customer_id: number; ordered_on: string; lines: number; total: number };

async function addEvent(db: pg.Client, orgId: string, name: string, dedupeKey: string, data: unknown, envelope: TenantEnvelope): Promise<boolean> {
  // The company's next event number. The caller holds the company's order lock until commit, so two writers cannot pick the same one.
  const next = await db.query("select coalesce(max(seq), 0) + 1 as seq from event_outbox where org_id = $1", [orgId]);
  const inserted = await db.query(
    "insert into event_outbox (org_id, seq, name, dedupe_key, data, envelope) values ($1, $2, $3, $4, $5::jsonb, $6::jsonb) on conflict (org_id, dedupe_key) do nothing",
    [orgId, Number(next.rows[0]!.seq), name, dedupeKey, JSON.stringify(data), JSON.stringify(envelope)],
  );
  return inserted.rowCount === 1;
}

/**
 * Adds the events for one new order to the outbox, in the transaction that saved it: order.created, and
 * sales.threshold_reached when this order is the one that carries its month over the company's sales_threshold.
 * "Crossed" is worked out from the database inside the same transaction (the month's total before this order was
 * below the limit, and with it is at or above), so it needs no stored "last sent" state, and the dedupe key
 * (month and limit) makes it happen once per month for each limit value, even if the same message is handled twice.
 */
export async function recordOrderEvents(db: pg.Client, order: OrderFacts, envelope: TenantEnvelope): Promise<void> {
  const orgId = envelope.orgId;
  const customer = await db.query("select name from customers where org_id = $1 and customer_id = $2", [orgId, order.customer_id]);
  await addEvent(
    db,
    orgId,
    ORDER_CREATED,
    `order:${order.order_id}`,
    {
      order_id: order.order_id,
      customer_id: order.customer_id,
      customer_name: String(customer.rows[0]?.name ?? ""),
      total: order.total,
      lines: order.lines,
      ordered_on: order.ordered_on,
    },
    envelope,
  );

  // The database, not the cached copy in KV, decides: an event must not depend on what a cache remembers.
  const settings = await db.query("select sales_threshold::float8 as sales_threshold from company_settings where org_id = $1", [orgId]);
  const threshold = Number(settings.rows[0]?.sales_threshold ?? 0);
  if (!(threshold > 0)) return;
  const month = order.ordered_on.slice(0, 7);
  const sum = await db.query(
    `select coalesce(sum(i.quantity * i.unit_price), 0)::float8 as total
       from orders o join order_items i on i.org_id = o.org_id and i.order_id = o.order_id
      where o.org_id = $1 and o.ordered_on >= date_trunc('month', $2::date) and o.ordered_on < date_trunc('month', $2::date) + interval '1 month'`,
    [orgId, order.ordered_on],
  );
  const monthTotal = round2(Number(sum.rows[0]!.total));
  const before = round2(monthTotal - order.total);
  if (before < threshold && monthTotal >= threshold) {
    await addEvent(db, orgId, THRESHOLD_REACHED, `threshold:${month}:${threshold}`, { month, total: monthTotal, threshold }, envelope);
  }
}

// --- 2. RELAY: after the commit, through a queue ----------------------------------------------------------------

const relayMessage = z.object({
  kind: z.literal("publish"),
  envelope: z.object({ orgId: z.string().max(100), userId: z.string().max(100), requestId: z.string().max(100) }),
});
export type RelayMessage = z.infer<typeof relayMessage>;

/**
 * Tells the relay that this company has events to publish. It never fails the caller: the order is already
 * committed, and if the message is lost the next poll finds the unpublished row and sends it again.
 */
export async function kickRelay(envelope: TenantEnvelope): Promise<void> {
  try {
    await withSpan("queue.send", { "queue.name": "events" }, () => (env as unknown as { EVENTS: Queue<RelayMessage> }).EVENTS.send({ kind: "publish", envelope }));
  } catch (err) {
    console.warn("events relay message not sent:", describeError(err));
  }
}

/**
 * The relay: marks a company's new events published. It runs with no person behind it (a queue consumer), so it acts
 * under the company in the message envelope and nothing else, and it can only set `published_at` (column grant).
 * Publishing grants nothing: who may READ an event is decided again on every poll.
 */
export async function consumeEvents(batch: MessageBatch<unknown>, workerEnv: RouterEnv): Promise<void> {
  for (const message of batch.messages) {
    try {
      const body = relayMessage.parse(message.body);
      const envelope = parseEnvelope(body.envelope);
      const data = dataFor(workerEnv, envelope.orgId, await routeFor(workerEnv, envelope.orgId));
      await data.run((db) => db.query("update event_outbox set published_at = now() where org_id = $1 and published_at is null", [envelope.orgId]));
      message.ack();
    } catch (err) {
      if (err instanceof z.ZodError || (err instanceof Error && /envelope|Invalid/i.test(err.message))) {
        console.warn("events message dropped: not a relay message");
        message.ack(); // retrying cannot fix it
      } else {
        console.warn("events relay will retry:", describeError(err));
        message.retry({ delaySeconds: 5 * message.attempts });
      }
    }
  }
}

/** The dead-letter queue. Nothing is lost here: the rows stay in the outbox and the next poll sends the relay message again. */
export async function consumeEventDeadLetters(batch: MessageBatch<unknown>): Promise<void> {
  for (const message of batch.messages) {
    console.warn("events relay message ran out of retries; the next poll will send it again");
    message.ack();
  }
}

// --- 3. DELIVER: reading the outbox ------------------------------------------------------------------------------

export type Occurrence = { eventId: string; name: string; timestamp: string; data: Record<string, unknown>; cursor: string; _meta: { requestId: string } };

const occurrence = (row: Record<string, unknown>): Occurrence => ({
  eventId: String(row.event_id),
  name: String(row.name),
  timestamp: new Date(String(row.occurred_at)).toISOString(),
  data: row.data as Record<string, unknown>,
  cursor: cursorOf(Number(row.seq)),
  _meta: { requestId: String((row.envelope as { requestId?: string } | null)?.requestId ?? "") },
});

type Position = { upTo: number; newest: number; stale: boolean };

/** How far a reader may read: up to just before the oldest row that is not published yet. */
async function position(db: pg.Client, orgId: string): Promise<Position> {
  const { rows } = await db.query(
    `select coalesce(max(seq), 0)::float8 as newest,
            (min(seq) filter (where published_at is null))::float8 as first_unpublished,
            (min(occurred_at) filter (where published_at is null) < now() - make_interval(secs => $2::float8 / 1000.0)) as stale
       from event_outbox where org_id = $1`,
    [orgId, STALE_AFTER_MS],
  );
  const r = rows[0]!;
  const newest = Number(r.newest);
  const upTo = r.first_unpublished === null ? newest : Number(r.first_unpublished) - 1;
  return { upTo, newest, stale: r.stale === true };
}

export type Page = { events: Occurrence[]; cursor: number; truncated: boolean; hasMore: boolean; stale: boolean };

/** The events after a cursor for one subscription (name and arguments). A null cursor means "from now": no events, the current position. */
export async function readEvents(
  db: pg.Client,
  orgId: string,
  sub: { name: string; min_total?: number; cursor: number | null; maxEvents: number; maxAgeMs?: number },
): Promise<Page> {
  const pos = await position(db, orgId);
  if (sub.cursor === null) return { events: [], cursor: pos.upTo, truncated: false, hasMore: false, stale: pos.stale };
  const floor = sub.maxAgeMs ? new Date(Date.now() - sub.maxAgeMs).toISOString() : null;
  const { rows } = await db.query(
    `select seq, event_id, name, occurred_at, data, envelope from event_outbox
      where org_id = $1 and seq > $2 and seq <= $3 and name = $4
        and ($5::float8 is null or (data->>'total')::float8 >= $5)
        and ($6::timestamptz is null or occurred_at >= $6)
      order by seq limit $7`,
    [orgId, sub.cursor, pos.upTo, sub.name, sub.min_total ?? null, floor, sub.maxEvents + 1],
  );
  const hasMore = rows.length > sub.maxEvents;
  const shown = rows.slice(0, sub.maxEvents);
  // truncated: events newer than the cursor were skipped because they are older than maxAgeMs.
  let truncated = false;
  if (floor) {
    const skipped = await db.query("select 1 from event_outbox where org_id = $1 and seq > $2 and seq <= $3 and occurred_at < $4::timestamptz limit 1", [orgId, sub.cursor, pos.upTo, floor]);
    truncated = skipped.rows.length > 0;
  }
  // A filtered poll still moves past what it did not return, so it never reads the same rows again.
  const cursor = hasMore ? Number(shown[shown.length - 1]!.seq) : pos.upTo;
  return { events: shown.map(occurrence), cursor, truncated, hasMore, stale: pos.stale };
}

const notFound = (what: string) => new ProtocolError(-32023 as ProtocolErrorCode, what, { kind: "event" });

const pollParams = z.looseObject({
  name: z.string().max(100),
  arguments: z.record(z.string(), z.unknown()).nullish(),
  cursor: z.string().max(40).nullish(),
  maxAgeMs: z.number().int().min(1).max(30 * 24 * 3600 * 1000).optional(),
  maxEvents: z.number().int().min(1).max(MAX_EVENTS).optional(),
});

/** The extension's two methods for a poll-only server: events/list and events/poll. */
export function registerEventMethods(server: McpServer, caller: Caller, data: TenantData): void {
  server.server.setRequestHandler("events/list", { params: z.looseObject({}), result: z.looseObject({}) }, async () => ({
    resultType: "complete",
    events: EVENT_TYPES,
  }));

  server.server.setRequestHandler("events/poll", { params: pollParams, result: z.looseObject({}) }, async (p) => {
    const argsSchema = ARGUMENTS[p.name];
    if (!argsSchema) throw notFound("No such event type. Call events/list to see them.");
    const args = argsSchema.safeParse(p.arguments ?? {});
    if (!args.success) throw new ProtocolError(ProtocolErrorCode.InvalidParams, "These subscription arguments are not valid for this event type. Check inputSchema in events/list.");
    let cursor: number | null = null;
    if (p.cursor !== undefined && p.cursor !== null) {
      cursor = seqOf(p.cursor);
      if (cursor === null) throw new ProtocolError(ProtocolErrorCode.InvalidParams, "This cursor is not one this server gave out. Poll with a null cursor to start from now.");
    }
    // The company is the caller's, from the verified token. The request names an event type, never a company.
    const page = await data.run((db) => readEvents(db, caller.orgId, { name: p.name, min_total: args.data.min_total, cursor, maxEvents: p.maxEvents ?? 50, maxAgeMs: p.maxAgeMs }));
    if (page.stale) await kickRelay(makeEnvelope(caller));
    return {
      resultType: "complete",
      events: page.events,
      cursor: cursorOf(page.cursor),
      truncated: page.truncated,
      hasMore: page.hasMore,
      nextPollMs: NEXT_POLL_MS,
    };
  });
}

// --- 4. FALLBACK: list_recent_events -----------------------------------------------------------------------------

const failure = (text: string) => ({ isError: true as const, content: [{ type: "text" as const, text }] });

/** Fixed wording (never taken from event data), so a payload cannot tell the model what to do. */
const WHAT_NEXT =
  "To follow up on a sales.threshold_reached event, call generate_sales_report for that year: it returns a task you can follow, and a report of more than one year asks you to confirm its size first. To look at one of the orders, use list_orders.";

function describe(e: Occurrence): string {
  const d = e.data as Record<string, string | number>;
  const detail =
    e.name === ORDER_CREATED
      ? `order ${d.order_id} for ${JSON.stringify(String(d.customer_name))} (customer ${d.customer_id}), ${d.lines} line(s), total ${d.total}, dated ${d.ordered_on}`
      : `sales for ${d.month} reached ${d.total}, past the threshold of ${d.threshold}`;
  return `${e.cursor} ${e.timestamp} ${e.name}: ${detail}`;
}

export function registerEventTools(server: McpServer, caller: Caller, data: TenantData, state: Pick<DurableObjectStub<UserState>, "getEventMark" | "markEventsSeen">): void {
  server.registerTool(
    "list_recent_events",
    {
      title: "List recent business events",
      description:
        "List recent events in your company: order.created (a new order was saved) and sales.threshold_reached (a month's sales crossed the company's sales_threshold). Use it when the user asks what happened, whether there is anything new, or whether a target was reached. It is the plain-tool version of the MCP Events extension, for clients that do not support it. With only_new true it returns what happened since the last time THIS user asked, and moves that user's own read position (other members have their own). It never changes business data and takes no company ID.",
      inputSchema: z.strictObject({
        limit: z.number().int().min(1).max(50).default(20).describe("How many events at most. The newest ones, shown oldest first."),
        only_new: z.boolean().default(false).describe("True: only events since this user's last only_new call."),
        name: z.enum([ORDER_CREATED, THRESHOLD_REACHED]).optional().describe("Only this event type."),
      }),
      outputSchema: z.object({
        events: z.array(z.object({ eventId: z.string(), name: z.string(), timestamp: z.string(), data: z.record(z.string(), z.unknown()), cursor: z.string() })),
        has_more: z.boolean(),
      }),
      // It moves the caller's own read position (state in their Durable Object), so it is not read-only.
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ limit, only_new, name }) => {
      try {
        const mark = only_new ? await state.getEventMark() : null;
        const page = await data.run(async (db) => {
          const pos = await position(db, caller.orgId);
          // The newest `limit` events (or, after a read position, the next `limit` after it), up to what is published.
          const after = mark ?? 0;
          const { rows } = await db.query(
            `select seq, event_id, name, occurred_at, data, envelope from event_outbox
              where org_id = $1 and seq > $2 and seq <= $3 and ($4::text is null or name = $4)
              order by seq ${mark === null ? "desc" : "asc"} limit $5`,
            [caller.orgId, after, pos.upTo, name ?? null, limit + 1],
          );
          const hasMore = rows.length > limit;
          const shown = rows.slice(0, limit);
          if (mark === null) shown.reverse();
          return { events: shown.map(occurrence), hasMore: mark === null ? false : hasMore, stale: pos.stale };
        });
        if (page.stale) await kickRelay(makeEnvelope(caller));
        if (only_new && page.events.length > 0) await state.markEventsSeen(Math.max(...page.events.map((e) => seqOf(e.cursor)!)));
        const lines = page.events.map(describe);
        const text =
          page.events.length === 0
            ? only_new
              ? "Nothing new since you last asked."
              : "No events yet."
            : `${page.events.length} event(s), oldest first:\n${lines.join("\n")}${page.hasMore ? "\nThere are more: ask again with only_new true." : ""}\n${WHAT_NEXT}`;
        return { content: [{ type: "text", text }], structuredContent: { events: page.events.map(({ _meta: _m, ...e }) => e), has_more: page.hasMore } };
      } catch (err) {
        console.warn("list_recent_events failed:", describeError(err));
        return failure("Could not read the events. Try again.");
      }
    },
  );
}
