# Observability: where to look when something breaks

What the server writes, where to read it, and what each tells you. Everything here was checked on the deployed `learn-mcp-step-17` on 29 December 2026 (Cloudflare time, GMT+5 in the dashboard), with two tool calls from ChatGPT.

## What is recorded

| What | Where it comes from | Holds | Never holds |
| --- | --- | --- | --- |
| **One JSON log line per tool call** | `logTools` in `src/observe.ts`, written with `console.log` | `event`, `tool`, `org_id`, `user_id`, `request_id`, `duration_ms`, `result`, `reason`, and `error_type` (the class name of a thrown error) | arguments, the answer, names, emails, error messages, secrets |
| **A span for every tool call** (`tool <name>`) | `withSpan` in `src/observe.ts` | the tool, the company, the person, the request id, and `tool.result` / `tool.reason` | the same as above |
| **Spans for the slow things a call touches** | `db.tenant_transaction` (`src/db.ts`), `queue.send_batch` (`src/imports.ts`), `queue.send` (`src/events.ts`), `workflow.create` (`src/reports.ts`) | the name and a count | the message, the query text, the connection string |
| **Cloudflare's own spans** | the runtime | D1 queries, Durable Object calls (`RPC call: takeBucket`), the HTTP request | |
| **The audit log** | `audit_log` in Neon (Step 16) | company, person, tool, fixed outcome and reason, **the same `request_id`** | the same as above |

`result` is one of `ok`, `refused`, `error`, `rate_limited`, `needs_confirmation`, and `reason` is one of `scope`, `role`, `validation`, `limit`, `confirmation`, `failed` or null: the same fixed words as the audit log (`classify` in `src/audit.ts`), so the log and the audit log agree about what happened.

## Where to look

**1. "Something is wrong right now": a live tail.**
```
npx wrangler tail learn-mcp-step-17 --format json
```
Each request prints as one event with its `logs`. A tool call shows up as one line like this (real, from ChatGPT's "show my 3 most recent orders"):
```
{"event":"tool_call","tool":"list_orders","org_id":"…","user_id":"…","request_id":"b9aade0b-…","duration_ms":1674,"result":"ok","reason":null}
```
Stop the tail with Ctrl+C; leaving one running keeps a connection open.

**2. "A person says it was slow or failed": the dashboard.** Cloudflare dashboard, **Workers & Pages**, `learn-mcp-step-17`, **Observability**.
- **Traces** lists requests with their duration and number of spans. Open one; a tool call is the span `tool <name>`, with the database transaction, the Durable Object rate-limit call and the sign-in lookups around it.
- **Logs** (same tab, "Logs") holds the JSON lines. Filter by `tool`, `result`, `org_id`, or `request_id`.
- **Metrics** (the Metrics tab): requests, errors and CPU time for the Worker.

**3. "Which call was it?"** Start from what the person remembers:
- the time and the tool: filter Logs by `tool` and look at `duration_ms` and `result`;
- a refusal or confirmation: `result` is `refused` (`reason` says whether it was the token's scope or the person's role) or `needs_confirmation`;
- a failure: `result: "error"` and `error_type`. The message is deliberately not logged; reproduce it with the same tool and look at the trace.

**4. "Who did this, in this company?"** Take the `request_id` from the log line and look it up in the audit log in Neon (`select * from audit_log where org_id = … and request_id = …`, as the database owner: the connector role can only insert). A log line and its audit row always share the id.

## What I saw on the first deployed run

- **A tool call is dominated by connecting to the database.** In the trace of `get_sales_summary` (4.34 s in all) there are three `db.tenant_transaction` spans, and each spends about 1 s in `connect`: the first is `routeFor`, which asks which database tier the company is on (`src/router.ts`, before the tool starts); the other two are the tool's own query and the audit row. The queries themselves are fast. Ideas to try next, each its own change: cache the company's route for a minute in KV, and write the audit row in the tool's own transaction, which would leave one connection per call instead of three.
- **Sign-in costs three D1 reads before the tool starts** (about 165 ms each in the trace): the token check and the person's role.
- **The rate-limit check is cheap** (`RPC call: takeBucket`, under 1 ms inside the Durable Object, about 450 ms in all with the call to it).
- **The log was noisy:** `Postgres connection error: This socket has been closed.` was logged as an error after *every* database call, because the driver reports a normal close. It would have hidden a real connection error, so `withDb` (`src/db.ts`) now logs a connection error only while the connection is in use. (Fixed after the first deploy; see NOTES.md.)

## Limits I know about

- **Workers Free keeps 0.5 GB of observability data a day.** After that new events are not stored until 00:00 UTC. Sampling is at 100% (`head_sampling_rate: 1` in `wrangler.jsonc`) because this server is small; lower it when traffic grows.
- **A call that is turned away before a tool runs leaves no log line:** no token (401), a token with no Stockroom scope (403), and an input that breaks a tool's schema (the SDK refuses it before any tool code). Cloudflare's request log still shows the request, and the trace shows the status.
- **Spans cover the database, the queues and the Workflow start, not every function.** Time spent in the Workflow's own steps or in a queue consumer is in that invocation's own trace, not under the tool call that started it.
- **`org_id` and `user_id` are in every line.** They are opaque ids, not names or emails, but they do identify a person to someone with access to the account's logs. Treat the logs as confidential.
