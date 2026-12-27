https://learn-mcp-step-12.taha-mcp.workers.dev/mcp

# step-12-queues — notes

Tenant isolation for the background import: see [TENANCY.md](TENANCY.md).

## What I built

| Piece | File |
| --- | --- |
| `bulk_import_orders`: checks the CSV, records an import, puts batches of 50 rows on the queue, answers at once with an import id | `src/imports.ts` |
| `get_import_status`: rows done, rows failed with reasons (10 listed, the rest counted by reason), and running / finished / refused, for the caller's own imports only | `src/imports.ts` |
| The queue consumer `consumeImports` and the dead-letter consumer `consumeDeadLetters`, called from the Worker's `queue()` handler | `src/imports.ts`, `src/index.ts` |
| `placeOrderWith` / `placeOrder`: one order saved inside a transaction the caller opened, with an optional `sourceRef` that makes saving idempotent | `src/orders.ts` |
| Migration 0009: `orders.source_ref` with a unique index, and the tables `imports` and `import_rows`, with forced row-level security | `db/migrations/0009_imports_and_order_source.sql` |
| Queue bindings (producer `ORDER_IMPORTS`, two consumers) | `wrangler.jsonc` |
| Tests (21 new, 191 in all) | `test/imports.test.ts` |

**The tool.** The CSV travels as text inside the tool call. The first line must be exactly `customer_id,ordered_on,product_id,quantity`, one product per line, at most 500 rows and 40,000 characters. Only an owner or admin may import (a member gets `403 Forbidden`). The tool writes a row to `imports` first, then sends the batches with `sendBatch`, each message wrapped in the Step 07 tenant envelope (`orgId`, `userId`, `requestId`), and returns the import id. If the queue refuses the batches, the import is marked refused and the tool says nothing was imported.

**The consumer.** For each message it (1) validates the shape, (2) reads the company and user from the envelope, never from the rows, (3) checks the import belongs to that company and was started by that user, (4) asks the sign-in database again whether that user is still a member with an admin or owner role, and if not marks the whole import `refused` with a reason and writes nothing, (5) saves the batch in one transaction through the tenant router, so row-level security applies, with each row under its own savepoint, so a bad row is rolled back alone, (6) records the outcome of every row in `import_rows`.

**What retries and what does not.** A message is acknowledged (not retried) when retrying cannot help: malformed body, no envelope, an import that is not this company's, a message from someone who did not start the import, and rows that are wrong (bad date, quantity 0, a customer or product that is not this company's, a constraint refused). A message is retried, with a delay that grows with each attempt, when the cause is not the row: a lost connection or timeout. After 3 retries it moves to the dead-letter queue, whose own consumer marks every row of that message `failed` with the reason "could not be processed after several tries", so the import still finishes instead of waiting forever. Rows already saved are not overwritten.

**Why a redelivered message cannot duplicate an order.** Queues deliver at least once, so the same message can arrive twice. Each row's order has `source_ref = import:<importId>:<row>`, and a unique index on `(org_id, source_ref)` lets only one exist. The consumer takes a lock per company (`pg_advisory_xact_lock`) before choosing the next order number, finds an existing order for the same `source_ref` first and returns it, and writes `import_rows` with `on conflict do nothing`. A test delivers the same message three times and counts exactly two orders.

**Counts are never stored.** `rows_done` and `rows_failed` are counted from `import_rows`, so two consumers working at the same moment cannot make a counter wrong.

**The Step 11 gap, fixed.** The same `source_ref` column closes the gap I wrote down in Step 11: a draft now has an id, `submit_draft` saves the order with `draft:<id>`, and a retry after a crash between "order saved" and "draft cleared" finds the order that exists and says so instead of making a second one. `create_order` passes no `source_ref`, so it still makes a new order every call, as before.

**Queue settings** (in `wrangler.jsonc`, with comments): `max_batch_size` 5 messages (250 rows) per `queue()` call, `max_batch_timeout` 2 seconds, `max_retries` 3, `retry_delay` 10 seconds, and `dead_letter_queue` `learn-mcp-step-12-order-imports-dlq`. The dead-letter queue is also consumed by this Worker.

## Resources for this step

- Worker `learn-mcp-step-12`, D1 `learn-mcp-step-12-auth`, KV `SETTINGS` (`learn-mcp-step-12-settings`), Workers AI binding `AI`
- Queues `learn-mcp-step-12-order-imports` and `learn-mcp-step-12-order-imports-dlq` (each has one consumer, this Worker; the step number in the names keeps a later step that copies this config from taking these messages). In the dashboard: Storage & databases, then Queues.
- **Shared with Steps 10 and 11, on purpose:** the two Hyperdrive configs and the Neon branch `step-10`. The account is at 9 of 10 Hyperdrive configs on the free plan. Migration 0009 only adds one nullable column, one index and two new tables, so Steps 10 and 11 keep working unchanged. The orders made while testing (the four imported rows below and the test suite's orders) are in that branch's data.
- The only secret is `BETTER_AUTH_SECRET`.

## Client check

Both clients were given the same CSV (header plus seven lines) and the same instruction: import it, check the status until it finishes, and say which rows failed and why.

| | Claude | ChatGPT |
| --- | --- | --- |
| Company | Stockroom Distributor (shared database) | Stockroom Enterprise Retail (dedicated database): the same import ran on the company's own Neon database, through the tenant router |
| Result | finished, **4 of 7 rows done, 3 failed** (`claude.png`) | finished, **4 imported, 3 failed** (`chatgpt.png`) |
| Failed rows | row 5 bad date, row 6 quantity 0, row 7 customer or product not found | the same three, with the same reasons |
| Done rows | 2, 3, 4 and 8 | 2, 3, 4 and 8 |

The tool answered at once and both models followed the import with `get_import_status` until the state said `finished`: the work really did happen in the background. Row numbers count the header as row 1, which both models noticed. Claude gave the import id (`36862c85-9864-4d10-b1ae-e4cb37795e7f`). The dead-letter queue stayed empty, because no message failed three times.

## Problems hit

- **I wanted a migration but had no room for a new branch.** Step 12 needs new tables (and the Step 11 fix needs a column), but the account was at 9 of 10 Hyperdrive configs. I chose to reuse Step 10's configs and make the migration additive only, so Steps 10 and 11 cannot break.
- **The real consumer runs inside the tests too**, so my tests could not rely on "nothing happens until I deliver the message". I test the end to end flow through the real queue (polling the status) and test everything else by handing messages to the consumer directly, which also lets a test send the same message twice or from the wrong company.
- **Two orders at the same moment chose the same order number**, because the next number is "highest so far plus one". A lock per company, held until the transaction ends, fixed it, and a test saves four orders at once.
- **The full test run takes about ten minutes** (190 tests against Neon), longer than my first attempt allowed, so I ran it in the background.

## Looking ahead: file uploads

Today the CSV goes through the model's context as text, so it has to stay small (500 rows), and the model has to copy it exactly. MCP's File Uploads extension (an experimental draft) would change that. `bulk_import_orders` would no longer take `csv`. It would instead return an upload target, a short-lived pre-signed URL for Cloudflare R2 under a key such as `org:<orgId>:imports/<importId>.csv`, built on the server from the verified company and import id and never from anything the model supplies. The client would send the file there directly over HTTPS, so its bytes never pass through the model. A second step (an R2 event or a call to a `start_import` tool) would then read the file, validate the header, split it into batches and queue them exactly as now, so the consumer, the status tool and the idempotent writes would not change. The size limit could then grow, and the consumer would also check that the object's key starts with the company in the message's envelope.

## Practice

Practice: 1 B, 2 D, 3 A, 4 C, 5 D, 6 B, 7 A, 8 C, 9 D, 10 A

10 of 10 correct, answered on my own one question at a time, before the key was shown. By exam domain: Domain 1: Q4; Domain 2: Q1, Q3, Q9; Domain 3: Q7; Domain 4: Q10; Domain 6: Q8; Domain 7: Q5, Q6; Domain 8: Q2.

## Reflection

Taha Saif

- **What I learned:** a queue lets one tool call answer in a second while the real work happens in batches in the background, and because delivery is at least once, every write has to be safe to repeat, so I gave each order a key made of the import and the row number and let the database refuse a second copy.
- **What was hard and how I got past it:** the consumer can run long after the person who started the import was demoted or removed, so it asks the sign-in database for their role again before writing, and I tested a demotion and a removal by changing the role between starting the import and delivering the message; the same key idea also let me fix the Step 11 draft gap.
- **What I will learn next on my own:** how to run the same import as a Workflow so the model can check a single job with ordered steps, and how to move the file itself through R2 so it never passes through the chat.
