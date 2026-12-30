import type { McpServer } from "@modelcontextprotocol/server";
import type pg from "pg";
import { z } from "zod";
import { kickRelay } from "./events";
import { NOT_FOUND, placeOrderWith } from "./orders";
import { dataFor, routeFor, type RouterEnv, type TenantData } from "./router";
import type { CompanyBilling } from "./company-billing";
import { planStillCovers } from "./plan-guard";
import { findRole, isAdmin, makeEnvelope, parseEnvelope, type Caller, type TenantEnvelope } from "./tenant";
import { withSpan } from "./observe";
import { describeError } from "./redact";

// Bulk order import in the background.
//   bulk_import_orders (a tool)  ->  checks the file, records the import, puts batches on the queue, answers at once
//   queue() consumer             ->  for each batch, in one transaction, saves each valid row as an order
//   dead-letter consumer         ->  marks the rows of a batch that ran out of retries as failed
//   get_import_status (a tool)   ->  counts what happened, from the database
// The queue delivers a message at least once, so saving a row twice must be harmless: an order's source_ref is
// 'import:<importId>:<row>' (unique per company), and a row's outcome is written with "on conflict do nothing".

export const IMPORT_HEADER = ["customer_id", "ordered_on", "product_id", "quantity"] as const;
export const MAX_IMPORT_ROWS = 500;
export const MAX_CSV_CHARS = 40_000;
export const BATCH_SIZE = 50;
export const MAX_FAILURES_SHOWN = 10;

/** One line of the CSV. `row` is its line number in the file (the header is line 1), so "row 7" is what the user sees. */
export type ImportRow = { row: number; fields: string[] };
export type ImportMessage = { envelope: TenantEnvelope; importId: string; batch: number; rows: ImportRow[] };

const messageSchema = z.object({
  envelope: z.unknown(),
  importId: z.string().uuid(),
  batch: z.number().int().nonnegative(),
  rows: z.array(z.object({ row: z.number().int().positive(), fields: z.array(z.string().max(200)).max(20) })).min(1).max(BATCH_SIZE),
});

/** Splits the CSV into rows, checking the header and the size limits. Row contents are checked later, by the consumer. */
export function parseImportCsv(csv: string): { ok: true; rows: ImportRow[] } | { ok: false; error: string } {
  if (csv.length > MAX_CSV_CHARS) return { ok: false, error: `The CSV is too long (${csv.length} characters; the limit is ${MAX_CSV_CHARS}). Split it into several imports.` };
  const lines = csv.split(/\r?\n/);
  const headerAt = lines.findIndex((l) => l.trim() !== "");
  if (headerAt === -1) return { ok: false, error: "The CSV is empty." };
  const header = lines[headerAt]!.split(",").map((h) => h.trim().toLowerCase());
  if (header.join(",") !== IMPORT_HEADER.join(",")) {
    return { ok: false, error: `The first line must be exactly: ${IMPORT_HEADER.join(",")} (one order with one product per line). Found: ${lines[headerAt]!.slice(0, 80)}` };
  }
  const rows: ImportRow[] = [];
  lines.forEach((line, i) => {
    if (i <= headerAt || line.trim() === "") return;
    rows.push({ row: i + 1, fields: line.split(",").map((f) => f.trim()) });
  });
  if (rows.length === 0) return { ok: false, error: "The CSV has a header but no rows." };
  if (rows.length > MAX_IMPORT_ROWS) return { ok: false, error: `Too many rows (${rows.length}; the limit is ${MAX_IMPORT_ROWS} per import). Split the file.` };
  return { ok: true, rows };
}

const rowSchema = z.tuple([
  z.string().regex(/^\d+$/, "customer_id must be a whole number").transform(Number).pipe(z.number().int().positive()),
  z.string().date("ordered_on must be a date like 2026-03-31"),
  z.string().regex(/^\d+$/, "product_id must be a whole number").transform(Number).pipe(z.number().int().positive()),
  z.string().regex(/^\d+$/, "quantity must be a whole number").transform(Number).pipe(z.number().int().min(1).max(100_000)),
]);

/** Why this row cannot be an order, or the values to use. */
function checkRow(fields: string[]): { ok: true; customer_id: number; ordered_on: string; product_id: number; quantity: number } | { ok: false; reason: string } {
  if (fields.length !== IMPORT_HEADER.length) return { ok: false, reason: `Expected ${IMPORT_HEADER.length} columns, found ${fields.length}.` };
  const parsed = rowSchema.safeParse(fields);
  if (!parsed.success) return { ok: false, reason: parsed.error.issues[0]!.message.slice(0, 200) };
  const [customer_id, ordered_on, product_id, quantity] = parsed.data;
  return { ok: true, customer_id, ordered_on, product_id, quantity };
}

// ---------------------------------------------------------------- the tools

const failure = (text: string) => ({ isError: true as const, content: [{ type: "text" as const, text }] });

const countsSchema = z.object({
  import_id: z.string(),
  state: z.enum(["running", "finished", "refused"]),
  total_rows: z.number().int(),
  rows_done: z.number().int(),
  rows_failed: z.number().int(),
  refused_reason: z.string().nullable(),
  started_at: z.string(),
});
const statusSchema = countsSchema.extend({
  failed_rows: z.array(z.object({ row: z.number().int(), reason: z.string() })),
  failure_reasons: z.array(z.object({ reason: z.string(), rows: z.number().int() })),
  more_failures_not_shown: z.number().int(),
});

/** Rows done and failed come from import_rows, so they are right even while several consumers work at once. */
const COUNTS_SQL = `
  select i.import_id, i.total_rows, i.status, i.refused_reason, i.created_at,
         count(r.*) filter (where r.status = 'done')::int   as rows_done,
         count(r.*) filter (where r.status = 'failed')::int as rows_failed
    from imports i
    left join import_rows r on r.org_id = i.org_id and r.import_id = i.import_id
   where i.org_id = $1 and i.created_by = $2 and ($3::text is null or i.import_id = $3)
   group by i.org_id, i.import_id
   order by i.created_at desc
   limit 5`;

function toCounts(r: Record<string, unknown>): z.infer<typeof countsSchema> {
  const total = Number(r.total_rows);
  const done = Number(r.rows_done);
  const failed = Number(r.rows_failed);
  const state = r.status === "refused" ? "refused" : done + failed >= total ? "finished" : "running";
  return {
    import_id: String(r.import_id),
    state,
    total_rows: total,
    rows_done: done,
    rows_failed: failed,
    refused_reason: r.refused_reason === null ? null : String(r.refused_reason),
    started_at: new Date(r.created_at as string).toISOString(),
  };
}

export function registerImportTools(server: McpServer, caller: Caller, data: TenantData, queue: Queue<ImportMessage>): void {
  server.registerTool(
    "bulk_import_orders",
    {
      title: "Import orders from a CSV",
      description:
        `Import many orders at once, in the background. Pass the CSV text; its first line must be exactly ${IMPORT_HEADER.join(",")}, and each later line is one order with one product (customer_id is a number from show_order_form, product_id a number from find_products or show_order_form, ordered_on is YYYY-MM-DD, quantity is a whole number). At most ${MAX_IMPORT_ROWS} rows and ${MAX_CSV_CHARS} characters per import; split bigger files. It answers at once with an import_id: the orders are saved in the background, so call get_import_status with that import_id (and again later) to see rows done and rows that failed and why. Only a company admin may import; members get a 403 error. It takes no company or user id. A bad row never stops the others, and it is safe to see the same import_id twice.`,
      inputSchema: z.strictObject({ csv: z.string().min(1).max(MAX_CSV_CHARS) }),
      outputSchema: z.object({ import_id: z.string(), total_rows: z.number().int(), batches: z.number().int() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ csv }) => {
      if (!isAdmin(caller)) return failure("403 Forbidden: only a company admin can import orders. Ask an admin of your company.");
      const parsed = parseImportCsv(csv);
      if (!parsed.ok) return failure(parsed.error);

      const importId = crypto.randomUUID();
      const batches: ImportRow[][] = [];
      for (let i = 0; i < parsed.rows.length; i += BATCH_SIZE) batches.push(parsed.rows.slice(i, i + BATCH_SIZE));
      await data.run((db) =>
        db.query("insert into imports (org_id, import_id, created_by, total_rows, total_batches) values ($1, $2, $3, $4, $5)", [
          caller.orgId,
          importId,
          caller.userId,
          parsed.rows.length,
          batches.length,
        ]),
      );
      try {
        // Every message carries the tenant envelope: the consumer works out who and which company from it,
        // and re-checks that person's role, because it may run long after this request.
        const envelope = makeEnvelope(caller);
        await withSpan("queue.send_batch", { "queue.messages": batches.length }, () => queue.sendBatch(batches.map((rows, batch) => ({ body: { envelope, importId, batch, rows } }))));
      } catch {
        await data.run((db) => db.query("update imports set status = 'refused', refused_reason = $3 where org_id = $1 and import_id = $2", [caller.orgId, importId, "The rows could not be put on the queue."]));
        return failure("The import could not be queued, and nothing was imported. Try again in a moment.");
      }
      const out = { import_id: importId, total_rows: parsed.rows.length, batches: batches.length };
      return {
        content: [{ type: "text", text: `Import started: ${out.total_rows} row(s) in ${out.batches} batch(es), import_id ${importId}. The orders are saved in the background. Call get_import_status with this import_id to follow it.` }],
        structuredContent: out,
      };
    },
  );

  server.registerTool(
    "get_import_status",
    {
      title: "Check an import",
      description:
        `Show how a bulk import is going: rows done, rows failed with the reason for each (the first ${MAX_FAILURES_SHOWN} are listed, the rest are counted and grouped by reason), and whether it is running, finished or refused. Pass the import_id from bulk_import_orders; leave it out to see your five most recent imports. It shows only imports you started, in your company, takes no company or user id, and changes nothing. While state is "running", wait a few seconds and call it again.`,
      inputSchema: z.strictObject({ import_id: z.string().uuid().optional() }),
      outputSchema: z.object({ imports: z.array(statusSchema) }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ import_id }) => {
      const imports = await data.run(async (db) => {
        const rows = (await db.query(COUNTS_SQL, [caller.orgId, caller.userId, import_id ?? null])).rows;
        const result: z.infer<typeof statusSchema>[] = [];
        for (const r of rows) {
          const counts = toCounts(r);
          const failed = await db.query("select row_number, reason from import_rows where org_id = $1 and import_id = $2 and status = 'failed' order by row_number limit $3", [caller.orgId, counts.import_id, MAX_FAILURES_SHOWN]);
          const reasons = await db.query("select reason, count(*)::int as n from import_rows where org_id = $1 and import_id = $2 and status = 'failed' group by reason order by n desc limit 10", [caller.orgId, counts.import_id]);
          result.push({
            ...counts,
            failed_rows: failed.rows.map((f) => ({ row: Number(f.row_number), reason: String(f.reason) })),
            failure_reasons: reasons.rows.map((f) => ({ reason: String(f.reason), rows: Number(f.n) })),
            more_failures_not_shown: Math.max(0, counts.rows_failed - failed.rows.length),
          });
        }
        return result;
      });
      if (imports.length === 0) return failure(import_id ? NOT_FOUND : "You have not started any imports. Use bulk_import_orders.");
      const text = imports
        .map((s) => {
          const head = `Import ${s.import_id}: ${s.state}. ${s.rows_done} of ${s.total_rows} row(s) done, ${s.rows_failed} failed.`;
          const why = s.refused_reason ? ` Refused: ${s.refused_reason}` : "";
          const rows = s.failed_rows.map((f) => `  row ${f.row}: ${f.reason}`).join("\n");
          const more = s.more_failures_not_shown ? `\n  ...and ${s.more_failures_not_shown} more failed row(s).` : "";
          const wait = s.state === "running" ? "\n  Still running: wait a few seconds and call get_import_status again." : "";
          return head + why + (rows ? `\n${rows}` : "") + more + wait;
        })
        .join("\n\n");
      return { content: [{ type: "text", text }], structuredContent: { imports } };
    },
  );
}

// ---------------------------------------------------------------- the consumers

export type ImportEnv = RouterEnv & { DB: D1Database; COMPANY_BILLING: DurableObjectNamespace<CompanyBilling> };

/** The tenant envelope of a message, or a permanent failure: a message without one can never be handled, so retrying is pointless. */
function envelopeOf(value: unknown): TenantEnvelope {
  try {
    return parseEnvelope(value);
  } catch {
    throw new PermanentFailure("Message has no tenant envelope.");
  }
}

/** A message that can never succeed, however often it is retried: acknowledge it, do not retry. */
class PermanentFailure extends Error {}

/** Database errors in class 23 (a constraint was broken) are about the row, not about the database being slow. */
const isRowError = (e: unknown): boolean => typeof e === "object" && e !== null && String((e as { code?: unknown }).code ?? "").startsWith("23");

async function recordRow(db: pg.Client, orgId: string, importId: string, row: number, outcome: { status: "done"; order_id: number } | { status: "failed"; reason: string }) {
  await db.query(
    "insert into import_rows (org_id, import_id, row_number, status, order_id, reason) values ($1, $2, $3, $4, $5, $6) on conflict (org_id, import_id, row_number) do nothing",
    [orgId, importId, row, outcome.status, outcome.status === "done" ? outcome.order_id : null, outcome.status === "failed" ? outcome.reason : null],
  );
}

/** Who and which import this message is for, or the reason to refuse it. Reads from the verified envelope, never from the rows. */
async function authorize(env: ImportEnv, data: TenantData, body: z.infer<typeof messageSchema>) {
  const envelope = envelopeOf(body.envelope);
  const imp = await data.run(async (db) => (await db.query("select created_by, status from imports where org_id = $1 and import_id = $2", [envelope.orgId, body.importId])).rows[0]);
  if (!imp) throw new PermanentFailure("No such import for this company.");
  if (imp.created_by !== envelope.userId) throw new PermanentFailure("The message does not match the import's owner.");
  if (imp.status === "refused") return { envelope, refused: true as const };
  // The message may be minutes old. Ask the sign-in database again who this person is today.
  const role = await findRole(env.DB, envelope.userId, envelope.orgId);
  if (!role) return { envelope, refused: "The person who started this import is no longer a member of the company." as const };
  if (!isAdmin({ role })) return { envelope, refused: `The person who started this import is no longer allowed to import orders (their role is now ${role}).` as const };
  // The plan may have changed since the import was queued (a cancellation): check the plan the company is on NOW, not the one when it was asked for.
  const covered = await planStillCovers(env, envelope.orgId);
  if (!covered.ok) return { envelope, refused: covered.reason };
  return { envelope, refused: false as const };
}

async function processMessage(env: ImportEnv, raw: unknown): Promise<void> {
  const parsedBody = messageSchema.safeParse(raw);
  if (!parsedBody.success) throw new PermanentFailure("Malformed import message.");
  const body = parsedBody.data;
  const envelope = envelopeOf(body.envelope);
  const route = await routeFor(env, envelope.orgId);
  const data = dataFor(env, envelope.orgId, route);

  const auth = await authorize(env, data, body);
  if (auth.refused === true) return;
  if (auth.refused) {
    const reason = auth.refused;
    await data.run((db) => db.query("update imports set status = 'refused', refused_reason = $3 where org_id = $1 and import_id = $2 and status = 'running'", [envelope.orgId, body.importId, reason]));
    return;
  }

  // The whole batch is one transaction: each row is saved under a savepoint, so a bad row is rolled back alone,
  // and if the database fails midway nothing of the batch is kept and the message is retried from the start.
  let savedAny = false;
  await data.run(async (db) => {
    for (const { row, fields } of body.rows) {
      const checked = checkRow(fields);
      if (!checked.ok) {
        await recordRow(db, envelope.orgId, body.importId, row, { status: "failed", reason: checked.reason });
        continue;
      }
      await db.query("savepoint one_row");
      try {
        const order = await placeOrderWith(
          db,
          envelope.orgId,
          { customer_id: checked.customer_id, ordered_on: checked.ordered_on, items: [{ product_id: checked.product_id, quantity: checked.quantity }] },
          `import:${body.importId}:${row}`,
          envelope, // each saved row writes its order.created event (and a threshold event) in this same transaction
        );
        await db.query("release savepoint one_row");
        if (!order.duplicate) savedAny = true;
        await recordRow(db, envelope.orgId, body.importId, row, { status: "done", order_id: order.order_id });
      } catch (err) {
        await db.query("rollback to savepoint one_row");
        if (err instanceof Error && err.message === NOT_FOUND) {
          await recordRow(db, envelope.orgId, body.importId, row, { status: "failed", reason: "Customer or product not found in this company." });
        } else if (isRowError(err)) {
          await recordRow(db, envelope.orgId, body.importId, row, { status: "failed", reason: "The database refused these values." });
        } else {
          throw err; // not about this row (a lost connection, a timeout): retry the whole message
        }
      }
    }
  });
  // The batch is committed: tell the relay once for the whole batch.
  if (savedAny) await kickRelay(envelope);
}

/** The main queue: one call per batch of messages. Each message is acknowledged or retried on its own. */
export async function consumeImports(batch: MessageBatch<unknown>, env: ImportEnv): Promise<void> {
  for (const message of batch.messages) {
    try {
      await processMessage(env, message.body);
      message.ack();
    } catch (err) {
      if (err instanceof PermanentFailure) {
        console.warn("import message dropped:", describeError(err));
        message.ack(); // retrying cannot fix it
      } else {
        console.warn("import message will be retried:", describeError(err));
        message.retry({ delaySeconds: 10 * message.attempts }); // longer each time; after max_retries it goes to the dead-letter queue
      }
    }
  }
}

/** The dead-letter queue: marks every row of a message that ran out of retries as failed, so its import can still finish. */
export async function consumeDeadLetters(batch: MessageBatch<unknown>, env: ImportEnv): Promise<void> {
  for (const message of batch.messages) {
    try {
      const body = messageSchema.parse(message.body);
      const envelope = envelopeOf(body.envelope);
      const data = dataFor(env, envelope.orgId, await routeFor(env, envelope.orgId));
      await data.run(async (db) => {
        const exists = await db.query("select 1 from imports where org_id = $1 and import_id = $2", [envelope.orgId, body.importId]);
        if (exists.rows.length === 0) return;
        for (const { row } of body.rows) {
          await recordRow(db, envelope.orgId, body.importId, row, { status: "failed", reason: "This batch could not be processed after several tries." });
        }
      });
      message.ack();
    } catch (err) {
      if (err instanceof z.ZodError || (err instanceof Error && /envelope/i.test(err.message))) {
        console.warn("dead-letter message dropped: not an import message");
        message.ack();
      } else {
        message.retry({ delaySeconds: 30 });
      }
    }
  }
}
