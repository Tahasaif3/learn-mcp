# Observability: where to look when something breaks

**Name:** Taha Saif

What the server writes, where to read it, and what each tells you. The logging code is the one from Step 17 (`src/observe.ts`). I checked it on the deployed `learn-mcp-step-21` on 31 December 2026 with a live `wrangler tail` while ChatGPT made tool calls (the real lines are below). I did not open the dashboard traces for this step, so the span names under "What is recorded" come from the code, and the timings of the database connection come from Step 17's measurement, not from a new one.

## What is recorded

| What | Where it comes from | Holds | Never holds |
| --- | --- | --- | --- |
| **One JSON log line per tool call** | `logTools` in `src/observe.ts`, written with `console.log` | `event`, `tool`, `org_id`, `user_id`, `request_id`, `duration_ms`, `result`, `reason`, and `error_type` (the class name of a thrown error) | arguments, the answer, product or supplier names, order notes, emails, error messages, secrets |
| **A span for every tool call** (`tool <name>`) | `withSpan` in `src/observe.ts` | the tool, the company, the person, the request id, and `tool.result` / `tool.reason` | the same as above |
| **Spans for the slow things a call touches** | `db.tenant_transaction` (`src/db.ts`) and `workflow.create` (`src/po-tools.ts`, when an order starts its approval Workflow) | the name and a count | the message, the query text, the connection string |
| **Cloudflare's own spans** | the runtime | D1 queries, Durable Object calls (the draft and the plan counters), the HTTP request | |
| **The audit log** | `audit_log` in Neon (Step 16) | company, person, tool, fixed outcome and reason, **the same `request_id`** | the same as above |

`result` is one of `ok`, `refused`, `error`, `rate_limited`, `needs_confirmation`, and `reason` is one of `scope`, `role`, `validation`, `limit`, `confirmation`, `failed` or null. They are the same fixed words as the audit log (`classify` in `src/audit.ts`), so the log and the audit log agree about what happened.

## Where to look

**1. "Something is wrong right now": a live tail.**
```
npx wrangler tail learn-mcp-step-21 --format json
```
Each request prints as one event with its `logs`. A tool call is one line like these (real, from ChatGPT on 31 December 2026; the two ids are replaced by `…`):
```
{"event":"tool_call","tool":"get_stock_level","org_id":"…","user_id":"…","request_id":"a397e8ea-…","duration_ms":699,"result":"ok","reason":null}
{"event":"tool_call","tool":"approve_purchase_order","org_id":"…","user_id":"…","request_id":"6476b5b3-…","duration_ms":140,"result":"needs_confirmation","reason":"confirmation"}
```
Stop the tail with Ctrl+C. Leaving one running keeps a connection open. (My own tail ran under `timeout` and ended by itself.)

**2. "A person says it was slow or failed": the dashboard.** Cloudflare dashboard, **Workers & Pages**, `learn-mcp-step-21`, **Observability**.
- **Traces** lists requests with their duration and number of spans. A tool call is the span `tool <name>`, with the database transaction and the sign-in lookups around it.
- **Logs** holds the JSON lines. Filter by `tool`, `result`, `org_id` or `request_id`.
- **Metrics**: requests, errors and CPU time for the Worker.

**3. "Which call was it?"** Start from what the person remembers:
- the time and the tool: filter Logs by `tool` and look at `duration_ms` and `result`;
- a refusal or a question: `result` is `refused` (`reason` says whether it was the token's scope or the person's role) or `needs_confirmation` (an approval waiting for the manager's yes);
- a failure: `result: "error"` and `error_type`. The message is deliberately not logged; reproduce the call and look at the trace.

**4. "Who did this, in this company?"** Take the `request_id` from the log line and look it up in the audit log in Neon (`select * from audit_log where org_id = … and request_id = …`, as the database owner: the connector role can only insert). A log line and its audit row always share the id.

**5. "Where is order 4?"** The order's status is in `inventory.purchase_orders` and the Workflow's own state is under **Workers & Pages, Workflows, `learn-mcp-step-21-po-approval`** (staging: `learn-mcp-step-21-staging-po-approval`). Each instance is named after its order, so a stuck order (waiting for a manager, waiting for a delivery) shows which step it sits in. `get_purchase_order_status` gives the same answer to the model.

## What I saw on the deployed run (31 December 2026)

Six tool calls from one ChatGPT conversation as a manager of the retailer company, copied from `wrangler tail`:

| Tool | `duration_ms` | `result` |
| --- | --- | --- |
| `list_products` (low stock) | 569 and 620 | ok |
| `get_purchase_order_status` | 853 | ok |
| `get_stock_level` | 692 and 699 | ok |
| `approve_purchase_order` (first call, asks first) | 140 | needs_confirmation |

- **Reads take about 0.6 to 0.9 s on the deployed server.** Step 17's trace showed most of that is the Worker connecting to Postgres through Hyperdrive. I have not measured it again for Step 21.
- **The confirmation is cheap (140 ms):** it is answered before the database is touched, and no heavy call is counted until the second call with the sealed token.
- **ChatGPT calls a tool more than once** for one question (it fetched the product list twice in one answer, 569 and 620 ms). Each call is its own line with its own `request_id`, so do not read two lines as two people.
- **No tool arguments or product names are in any line**, so a tail is safe to paste into an issue. A `wrangler deployments status --json` output is not: it includes the account email.

## Limits I know about

- **Workers Free keeps 0.5 GB of observability data a day.** After that new events are not stored until 00:00 UTC. Sampling is 100% (`head_sampling_rate: 1` in `wrangler.jsonc`) because this server is small; lower it when traffic grows.
- **A call turned away before a tool runs leaves no log line:** no token (401), a token with no Stockroom scope (403), and an input that breaks a tool's schema (the SDK refuses it first). Cloudflare's request log still shows the request.
- **The Workflow's own steps are in their own trace**, not under the tool call that started it. The call shows only `workflow.create`.
- **`org_id` and `user_id` are in every line.** They are opaque ids, not names or emails, but they identify a person to anyone with access to the account's logs. Treat the logs as confidential.
- **Staging and production write the same lines to their own logs.** Always say which you are tailing: `learn-mcp-step-21` is production, `learn-mcp-step-21-staging` is staging.

## After a release: what to watch

The values are the real ones the server writes.

- During the 10 percent step of a release (`RELEASE.md`), tail production and read the `result` of each `tool_call`. A new run of `error` or `rate_limited` that was not there before is a reason to stop and roll back.
- `refused` with `reason: scope` or `role` after a release means a permission changed. It is the server working, but check that it was meant.
- `duration_ms` on `list_products`, `list_low_stock` and `get_inventory_kpis` (the reads that make the screens). A release that doubles them is worth a look.
- Staging and production share the sign-in database (gap G1 in `NOTES.md`), so a sign-in problem on one can be a problem on both. Check both tails.

## Billing

Nothing extra is logged. A plan refusal goes through the same `tool_call` line with `result` and `reason` set to the refusal (limit reached, confirmation needed). The Stripe webhook answers with a short status word (`applied`, `duplicate`, `stale`, `ignored`, `unknown_company`) and logs no payload.
