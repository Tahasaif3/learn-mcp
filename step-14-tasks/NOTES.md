https://learn-mcp-step-14.taha-mcp.workers.dev/mcp

# step-14-tasks — notes

Tenant isolation for tasks: see [TENANCY.md](TENANCY.md).

## What I built

| Piece | File |
| --- | --- |
| The Tasks extension (`io.modelcontextprotocol/tasks`, spec 2026-07-28): advertised in the server's capabilities, checked per request, `tasks/get`, `tasks/update`, `tasks/cancel` | `src/tasks.ts`, `src/index.ts` |
| `generate_sales_report` (returns a task handle to a client that declared Tasks, plain text with a run id to any other), `confirm_sales_report` (the fallback for a client without Tasks), `show_task_status` (a screen) | `src/tasks.ts` |
| The Step 13 Workflow grown a "confirm the size" wait: a report of more than one year counts the orders, asks, waits up to an hour and re-checks the answer; `start_sales_report` gained `years` | `src/reports.ts` |
| Task status screen (polls `show_task_status` every 3 seconds) | `widgets/task-status.html`, `widgets/src/task-status.tsx`, `src/widgets.ts`, `scripts/build-widgets.mjs` |
| Migration 0011: `report_years`, `order_count`, and the `awaiting_confirmation` and `cancelled` states | `db/migrations/0011_report_tasks.sql` |
| Tests (14 new, 198 in all) | `test/tasks.test.ts`, `test/sales.test.ts`, `test/widgets.test.ts` |

**How a task maps to the Workflow.** The task id is the report run id, which is the Workflow instance id. `tasks/get` turns the report row into a task: `running` is `working`; `awaiting_confirmation` is `input_required` with a form (`inputRequests.confirm`) that says how many years and how many orders; `awaiting_approval` is `working` with a message that a company admin has to approve; `published` is `completed` with the summary as its result; `refused` and `expired` are `completed` with an error result (a tool error is not a protocol failure); `failed` is `failed` with a JSON-RPC error; `cancelled` is `cancelled`. The status always comes from the row and the Workflow, never from a variable in the Worker (practice question 13). A task suggests a 3-second poll interval and lives 7 days.

**The flow.** `generate_sales_report` → a task handle at once (the Workflow instance already exists, so `tasks/get` finds it) → if the report covers 2 or 3 years the task goes to `input_required` with the order count → the starter answers with `tasks/update` (`inputResponses.confirm`, accepted only as `action: "accept"` with `confirm: true`) → the Workflow re-checks the answer and the starter, reads the orders → the report waits for a company admin to approve it with `approve_report` (Step 13) → published. `tasks/cancel` ends the Workflow instance.

**What the SDK gives and does not give.** `@modelcontextprotocol/server` 2.4.0 has no Tasks runtime (only the older, deprecated 2025 types), so I registered `tasks/get`, `tasks/update` and `tasks/cancel` myself with `server.server.setRequestHandler`. The SDK does lift two things I use: the client's capabilities from the request's `_meta` into `ctx.mcpReq.envelope` (under the long key `io.modelcontextprotocol/clientCapabilities`), and `inputResponses` into `ctx.mcpReq.inputResponses`. It also stamps `resultType: "complete"` on normal results and adds an empty `content: []` to the task handle; that is harmless, but it is not in the schema.

## Resources for this step

- Worker `learn-mcp-step-14`, KV `SETTINGS` (`learn-mcp-step-14-settings`), Workers AI binding `AI`
- Workflow `learn-mcp-step-14-sales-report` (class `SalesReportWorkflow`, binding `SALES_REPORT`)
- Queues `learn-mcp-step-14-order-imports` and `...-dlq`
- **D1: shared with Step 13, on purpose.** The free plan allows 10 D1 databases and Steps 04 to 13 used all of them, so Step 14 uses `learn-mcp-step-13-auth`. The token signing keys in it are encrypted with `BETTER_AUTH_SECRET`, so Step 14 has to use the **same** secret as Step 13 (copied from Step 13's `.dev.vars`, set as a secret without printing it). This breaks the usual "no shared resource" rule, so I asked first, and I noted the trade-off: sign-in data is shared, the business data is not.
- **Shared with Steps 10 to 13, on purpose:** the two Hyperdrive configs and the Neon branch `step-10` (9 of 10 configs used). Migration 0011 only adds columns and widens one check, so the earlier steps keep working (applied to the shared and the dedicated databases, with approval).
- The only secret is `BETTER_AUTH_SECRET`.

## Client check

Both clients got the same prompt: generate a 2026 sales report covering 2 years with `generate_sales_report`, confirm the size, follow it until it waits for approval, show the summary, approve it with `approve_report`, and say who approved it and when. Claude was also asked to open `show_task_status`.

Support status from the [client support matrix](https://modelcontextprotocol.io/extensions/client-matrix) (read 28 December 2026): **Tasks: Claude (web) yes, Claude Code yes, Claude Desktop no, ChatGPT no.**

| | Claude (web) | ChatGPT |
| --- | --- | --- |
| Company | Stockroom Distributor (shared database) | Stockroom Enterprise Retail (dedicated database) |
| What happened | report generated and followed, the task status screen opened and showed "Sales report · Finished" with the monthly bars, top customer and product (`claude-start.png`, `claude.png`) | report generated, confirmed, approved and published; summary of 208 orders, revenue 10,696.30, coverage 2025–2026; workflow `complete`, published 28 December 2026 05:40:04 UTC (`chatgpt-start.png`, `chatgpt.png`) |
| Approval | approved by Taha Saif at 05:42:26 UTC (10:42 Pakistan time) | "Approved by Taha Saif"; no approval prompt appeared this time (it did in Step 13) |
| Totals | 209 orders, revenue 10,678.5 | 208 orders, revenue 10,696.30 |

The two companies have different data, so the totals differ.

**What I can and cannot say about Tasks in the clients.** The matrix says Claude (web) supports Tasks and ChatGPT does not. I did not see the wire traffic in either client, so I cannot say from my own run that Claude used `tasks/get` rather than my fallback tools. What I do know: ChatGPT can only call tools, so it used the fallback path (`generate_sales_report` returns plain text with a run id, then the tools finish the job), and it worked. For Claude, the report ended published and the status screen worked, so the user-facing result is the same. The Tasks methods themselves are proven by the 14 tests, which send real 2026-format requests.

**A gap the tests did not catch, found while building it.** A client without Tasks can start the report but, when it needs a "yes" to the size, had no tool to give it with (`tasks/update` is not a tool). So I added `confirm_sales_report`, with a test, before the first deploy. Without it a ChatGPT user would have been stuck.

**Claude's own check.** Claude said "you asked for 2 years, but the summary shows only 2026, with nothing for 2025", and suggested confirming it was really a two-year report. The totals do cover 2025–2026 (the summary says so), but the monthly breakdown I return is only for the last year. That is a real limit of my summary: it is easy to read as "no 2025 data". I have not changed it.

## Problems hit

- **A ChatGPT plugin that looked connected but was not.** I created the connector "Stockroom Tasks", but its Connect never finished (the button kept spinning), so ChatGPT kept answering from Step 13's "Stockroom Reports" plugin and said `generate_sales_report` did not exist. The model's own list of namespaces showed Stockroom Tasks missing. The plugin I then connected ("Stockroom Task", same URL) worked. Lesson: a connector that is "created" is not one that is "connected"; check the Connected accounts line in the plugin's settings.
- **The requests were not in the 2026 format, so no test saw the capability.** 10 of the first 13 tests failed because the tool returned the fallback. A client only declares Tasks in a 2026-format request (header `MCP-Protocol-Version: 2026-07-28`, `Mcp-Method`, `Mcp-Name`, and the `_meta` envelope). I wrote a small `wire()` helper that builds such requests. Then I found the second cause: the SDK keeps the long key names in the envelope, and my code read a short one.
- **`tasks/update` said "Invalid params".** The SDK lifts `inputResponses` out of the params before my handler runs, so the handler reads `ctx.mcpReq.inputResponses`.
- **A wait that never timed out in a test.** `forceEventTimeout` must be set before the Workflow instance is created, or the instance is already waiting for the real hour.
- **The disk filled up.** The full test run crashed with ENOSPC on C:. About 1.2 GB were old task logs in the Temp folder; with the user's approval I deleted only the `.output` logs from earlier days (734 MB), not other sessions' files.
- **The deploy needs Step 13's secret.** Using Step 13's D1 means the signing keys only decrypt with Step 13's `BETTER_AUTH_SECRET`; a fresh secret would have made every token fail.

## Practice

Practice: 1 D, 2 D, 3 D, 4 D, 5 A, 6 B, 7 D, 8 A, 9 B, 10 D, 11 A, 12 C, 13 A, 14 C, 15 C

12 of 15 correct, answered on my own one question at a time, before the key was shown. By exam domain: Domain 1: Q3 (wrong), Q7; Domain 2: Q1, Q5 (wrong), Q12, Q15; Domain 3: Q10, Q14; Domain 4: Q13; Domain 7: Q2, Q8, Q11; Domain 8: Q4 (wrong), Q6, Q9.

**What the three misses had in common.** Q3 (a missing price at 3:40), Q4 (the input of the status tool) and Q5 (asking for the same catalogue again) each have a standard answer that I chose (ask the user with `input_required`; the task id as input; a form asking "again?"). In each case a fact in the case made it wrong: the night buyer had gone home and the plan has to be whole at five; the morning buyer never saw the task id and there is one plan a night; nothing changes before Friday so a second run would buy the same PDF twice. I need to read for who is present and what changes, before I pick the textbook pattern.

## Reflection

Taha Saif

- **What I learned:** a task is a handle to a job that already exists, so the Workflow run has to be created before the handle is returned, the status always comes from the run and never from a variable, and a server may only hand a task to a client that said it supports Tasks.
- **What was hard and how I got past it:** my first tests all failed because nothing in my requests said "I support Tasks"; I had to find the 2026 request format and the SDK's key names, and I found that a client without Tasks had no way to answer the size question, so I added `confirm_sales_report`.
- **What I will learn next on my own:** how to change the summary so a two-year report also shows its first year (Claude noticed it only showed 2026), and how Events (Step 15) let the server push a change instead of the client polling.
