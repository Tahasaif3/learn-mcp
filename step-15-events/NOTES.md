https://learn-mcp-step-15.taha-mcp.workers.dev/mcp

# step-15-events — notes

Tenant isolation for events: see [TENANCY.md](TENANCY.md).

## What I built

| Piece | File |
| --- | --- |
| The Events extension (`io.modelcontextprotocol/events`, Beta): advertised in the server's capabilities, `events/list` and `events/poll` | `src/events.ts`, `src/index.ts` |
| Two events, `order.created` and `sales.threshold_reached`, written to an outbox table **in the same transaction as the order** | `src/events.ts` (`recordOrderEvents`), `src/orders.ts` |
| The relay: a queue message after the commit, and a consumer that marks the company's rows published | `src/events.ts` (`kickRelay`, `consumeEvents`), `src/index.ts` (`queue()`), `wrangler.jsonc` |
| `list_recent_events`, the plain tool for clients without the extension, with a read position for each user in their `UserState` Durable Object | `src/events.ts`, `src/user-state.ts` |
| Migration 0012: the `event_outbox` table with forced row-level security and column-level rights | `db/migrations/0012_event_outbox.sql` |
| Tests (26 new, 224 in all, 14 files) | `test/events.test.ts` |

**The path of one event.**
1. `create_order` (or a submitted draft, or a bulk-import row) saves the order and, in the same transaction, one row for `order.created`. If the order made its month's total cross the company's `sales_threshold`, it also saves a `sales.threshold_reached` row. If the transaction rolls back, both rows go with it (test: "leaves no event behind when the order is rolled back").
2. After the commit, a small message goes on the queue `learn-mcp-step-15-events`. The order call never waits for a client or a webhook, and if that message is lost, nothing is lost: the row is still in the outbox.
3. The queue consumer marks the company's rows published (`published_at`). It is the only thing that can set that column.
4. A client polls (`events/poll`) with the cursor it was last given, and gets the events after it, in order.
5. If a row is still unpublished 20 seconds after it was written, the next poll sends the relay message again. So a lost message delays an event by about 20 seconds and loses nothing.

**Why a poll never skips an event.** The cursor is the company's own event number. A poll reads only up to just before the oldest row that is not yet published. Event numbers are given out under the same per-company lock that numbers orders and held until commit, so they commit in order, and rows that are not yet published hold back the ones after them (test: "never skips an event").

**Threshold, and where its state lives.** "Crossed" is worked out inside the order's transaction from the database: the month's total before this order was below the limit, and with it is at or above. The event's dedupe key is the month and the limit (`threshold:2032-07:150`), so it is sent once per month for each limit value, even if the same import row or message is handled twice, and changing the limit arms it again. That needs no stored "last threshold sent" at all, which is why that state is not in a Durable Object.

**Subscriptions: where I put them, and the trade-off.** The README offers two homes for subscription state: a Durable Object for each user, or one for the company. Poll is stateless by the spec: the client sends its own subscription (event name, arguments, cursor) with every poll, and the server keeps nothing for it. So I keep no subscription list at all. What the user's `UserState` object does hold is one number, the user's own read position for `list_recent_events` (`only_new`), because "what is new to me" is a per-user thing even though the events are company-wide. Two members each see a new order as new (test "keeps a read position for each user"). If I had built webhook delivery, there would be a real list of callbacks to keep, and practice question 4 says that list should be one object for the company, because every event goes to everyone who subscribed to its kind: with one object for each user, the server would have to ask all of them for each event. That is the trade-off: a per-user object is simple and right for per-person state; a per-company object is right for fan-out and holds every member's subscriptions.

**Poll only, on purpose.** Events lists three delivery modes. Push needs a connection held open, and a stateless Worker does not hold one. Webhook means the server calls a URL the client gives it, which lets a client make the server connect to an address of its choosing; to do that safely I would have to check each URL myself (https only, no private or local address, no redirects followed, checked at each delivery, not only when it is registered), and I chose not to build it in this step. `events/list` therefore says `delivery: ["poll"]` for both events.

**An event leading to a task or a screen.** The text `list_recent_events` returns ends with a fixed sentence (never copied from event data): after a `sales.threshold_reached` event, call `generate_sales_report` for that year, which returns a task, and a report of more than one year asks for a confirmation (Step 14). Claude read it and mentioned it ("suggested generating a sales report for that year, which I didn't do since you didn't ask"). I did not run the whole chain event, then report task, then status screen in a client; each link is tested on its own.

## Resources for this step

- Worker `learn-mcp-step-15`, KV `SETTINGS` (`learn-mcp-step-15-settings`), Durable Object class `UserState` (its own namespace, so it starts empty), Workers AI binding `AI`
- Workflow `learn-mcp-step-15-sales-report` (kept from Step 14's code, its own name)
- Queues `learn-mcp-step-15-order-imports` and `...-dlq`, and the new events relay queues `learn-mcp-step-15-events` and `...-dlq`
- **D1: shared with Steps 13 and 14, on purpose.** The free plan allows 10 D1 databases and Steps 04 to 13 used them all, so Step 15 uses `learn-mcp-step-13-auth` with the **same** `BETTER_AUTH_SECRET` (the token signing keys in it are encrypted with that secret). I asked before doing it.
- **Shared with Steps 10 to 14, on purpose:** the two Hyperdrive configs and the Neon branch `step-10`. Migration 0012 only adds one table, applied to the shared and the enterprise databases with approval, so the earlier steps keep working.
- The only secret is `BETTER_AUTH_SECRET`.

## Client check

Both clients got the same prompt (with a different company each): check the settings and note `sales_threshold`; set it to 1; create an order for customer 1 dated 2037-03-01 with 2 of product 1; use `list_recent_events` with `only_new` true and say which events happened and what caused each; call it again and say what it returns; set the threshold back.

Support status from the [client support matrix](https://modelcontextprotocol.io/extensions/client-matrix) (read 28 December 2026), **Events: Claude (web) no, Claude Desktop no, Claude Code poll and push, ChatGPT webhook only.** So neither of the two clients I tested can receive events through the extension, and both used the fallback tool.

| | Claude | ChatGPT |
| --- | --- | --- |
| Company | Stockroom Distributor (currency EUR) | the company on my other ChatGPT connectors (currency PKR) |
| Threshold | was 2500, set to 1, restored to 2500 | was 5,000, set to 1, restored to 5,000 |
| The order | order 210, Gujranwala Grocers, 2 of product 1, total 4.4 | order 209, Gujranwala Grocers, 2 of product 1, total 4.40 |
| First `list_recent_events` | 2 events: `order.created` (order 210) and `sales.threshold_reached` (March 2037 sales 4.4, threshold 1), both at 2026-12-28 14:43:24 UTC (`claude.png`) | the same two events, for order 209 (`chatgpt-start.png`, `chatgpt.png`) |
| Second call | "Nothing new since you last asked." | no new events (`events: []`, `has_more: false`) |

What I **cannot** say from these runs: that a client received an event through the extension itself. Neither can, and I did not try Claude Code, the one client that polls. What proves `events/list` and `events/poll` is the 26 tests, which send the real wire messages (the 2026 request format, an Events capability in the request's `_meta`) against the real database and the real queue. Something to do next on my own: add the server to Claude Code and watch it poll.

## Problems hit

- **Two tests timed out at 60 seconds, and I first looked in the wrong place.** The first run of the new test file passed 24 of 26, and the full file took nearly nine minutes. I suspected the relay was slow, wrote a probe that polled the database every half second, and the probe itself timed out: every poll opened a new database connection, so the probe was the slow part. The relay was fine. The real cause was that each database call from a test takes a second or two and a test makes several. I gave the file a longer limit, and I added an assertion that publishing happens within the 20-second stale limit, so a test can tell the queue from the sweep. Lesson: measure the thing before building a tool around it.
- **The migration had to come before the tests.** The tests use the real Neon branch, so migration 0012 had to be applied first (with approval) before any test could pass.
- **The holes in a cursor.** My first idea was a cursor on `published_at`, which can skip an event: if row 5 is published after row 6, a client that has read row 6 never sees row 5. I numbered events per company under the order lock (so they commit in order) and made a poll stop before the first unpublished row.
- **A new Worker answered 404 with "error code: 1042" for about ten seconds after its first deploy.** Waiting and trying again was enough.
- **`published_at` is the only column the relay may write.** I used a column-level grant, and a test checks the connector cannot change an event or delete one.

## Practice

Practice: 1 C, 2 C, 3 A, 4 A, 5 D, 6 B, 7 D, 8 D, 9 D, 10 C, 11 B, 12 A, 13 D, 14 B, 15 B

14 of 15 correct, answered on my own one question at a time, before the key was shown. By exam domain: Domain 1: Q4, Q8, Q9; Domain 2: Q2, Q6, Q7, Q10; Domain 3: Q11; Domain 4: Q3 (wrong), Q14; Domain 7: Q5, Q12, Q13, Q15; Domain 8: Q1.

**The one miss, and what it shows about my own code.** Question 3: after a low-stock alert went out this morning, when should the server send the next one? I chose "after a refill, when the stock is low once more" (send one alert per need). The case said a refill comes the day it is ordered and that the buyer misses about one alert in three, so the right answer was to remind her the next morning if the stock is still low: a missed alert would otherwise never come again. My `sales.threshold_reached` event does what I chose: once per month for each limit value. That fits a threshold, which cannot be "missed and still true tomorrow" in the same way, but it is a rule I chose without asking whether anyone could miss it. The events are kept in the outbox for good, so a client that was away can still read them with its cursor; that is what stops a missed event from being lost for ever.

## Project defence

Not recorded yet. Step 15 is the fourth milestone (steps 13 to 15), and the defence video is my own to record. I will add its link here.

## Reflection

Taha Saif

- **What I learned:** an event has to be saved in the same transaction as the change that causes it, and sent afterwards through a queue, so a rolled-back order sends nothing and a committed one can never lose its event; and a poller must only read up to the first row that is not published yet, or it can skip one.
- **What was hard and how I got past it:** two of my tests timed out and I wrongly blamed the queue, so I built a probe that was slower than the thing it measured; I got past it by checking what each database call cost, then asserting how fast publishing really is.
- **What I will learn next on my own:** how to add Claude Code as a client and watch it poll, and how to build webhook delivery safely, with the server checking each URL itself (https only, no private address, no redirect) at every delivery.
