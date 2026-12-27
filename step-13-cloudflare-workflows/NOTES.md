https://learn-mcp-step-13.taha-mcp.workers.dev/mcp

# step-13-cloudflare-workflows — notes

Tenant isolation for the durable job: see [TENANCY.md](TENANCY.md).

## What I built

| Piece | File |
| --- | --- |
| `SalesReportWorkflow`: reads a year of orders in pages, adds them up, saves the report, waits for approval, re-checks who may publish, publishes | `src/reports.ts` |
| `start_sales_report`, `get_report_status`, `approve_report` | `src/reports.ts` |
| Migration 0010: the `reports` table with forced row-level security | `db/migrations/0010_reports.sql` |
| Workflow binding `SALES_REPORT` (name `learn-mcp-step-13-sales-report`), and the class exported from the Worker's main module | `wrangler.jsonc`, `src/index.ts` |
| Tests (14 new, 184 in all) | `test/reports.test.ts` |

**The steps, and why each is safe to run twice.** A Workflow saves the result of every `step.do`. If the engine restarts, a finished step is not run again, and a failed step is retried (3 times, 5 seconds, then doubling). Retries mean a step can run more than once, so each one must leave the same result:

1. `find-year` reads the latest year with orders (or uses the year asked for). Reads only.
2. `read-page-1`, `read-page-2`, … read 500 orders at a time, **after the last order id of the previous page** (not with `offset`), so a retried page reads exactly the same rows even if orders arrive meanwhile. Each page is grouped in SQL by month, product and customer, so what is saved per step stays small. Reads only. (A year of more than 50,000 orders is reported as "cut short", instead of running forever.)
3. `progress-N` writes "reading orders, page N" into the report row. Setting the same text twice changes nothing.
4. `compute-summary` adds up the pages (a pure function, tested to give the same answer however the rows are split) and looks up names for the top ten products and customers. Reads only.
5. `save-report` writes the summary and moves the report to `awaiting_approval`, with `where status = 'running'`, so a second run changes nothing and can never move a published or refused report back.
6. `wait-for-approval` is `step.waitForEvent`. The instance sleeps here for up to three days and uses no CPU, and survives deploys. If nobody approves, it ends as `expired`.
7. `publish` re-checks who may publish (see TENANCY.md), then sets `published` with `where status = 'awaiting_approval'`.

If a step runs out of retries, a `mark-failed` step writes the reason into the report row and the run fails, so `get_report_status` can tell the model what happened.

**Why a table as well as the Workflow's own status.** The report row carries the company, the starter and the approver, with forced row-level security. A tool given a run id looks the row up first (so only this company's runs can be found) and only then asks the Workflow engine. The engine's own status is added as `workflow_status`.

**The tools.** `start_sales_report` (any member) records the run, creates the instance with the tenant envelope as its params, and answers at once with the run id. `get_report_status` shows state, current step, any error or refusal reason, who approved and when, and a short summary (totals, revenue by month, top products and customers); a member sees the runs they started, an admin sees the company's. `approve_report` is for admins only and only for a report that is waiting.

**Dashboard.** Cloudflare dashboard, Workers & Pages, Workflows, `learn-mcp-step-13-sales-report`: every run lists its steps, and a run waiting for approval sits at `wait-for-approval`.

## Resources for this step

- Worker `learn-mcp-step-13`, D1 `learn-mcp-step-13-auth` (the 10th and last free D1 database), KV `SETTINGS` (`learn-mcp-step-13-settings`), Workers AI binding `AI`
- Workflow `learn-mcp-step-13-sales-report` (class `SalesReportWorkflow`, binding `SALES_REPORT`)
- Queues `learn-mcp-step-13-order-imports` and `...-dlq`, kept from Step 12's code, with their own names so Step 12's queue keeps its one consumer
- **Shared with Steps 10, 11 and 12, on purpose:** the two Hyperdrive configs and the Neon branch `step-10` (9 of 10 configs used on the free plan). Migration 0010 only adds one new table, so the earlier steps keep working.
- The only secret is `BETTER_AUTH_SECRET`.

## Client check

Both clients got the same prompt: start a year-end sales report, check until it is waiting for approval, show the summary, approve it, check until it is published, and say who approved it and when.

| | Claude | ChatGPT |
| --- | --- | --- |
| Company | Stockroom Distributor (shared database) | Stockroom Enterprise Retail (dedicated database) |
| Started and waited | started the run, followed it to "awaiting approval" and showed the summary (`claude-start.png`) | the same: 208 orders, revenue 10,696.30, months and top customers (`chatgpt-start.png`) |
| Approval | I clicked Allow on the approval; the report went to **published** (`claude.png`): 209 orders, revenue 10,678.5 | I clicked Allow once on the approval; **published**, workflow status `complete`, published 28 December 2026 02:22:56 PKT (`chatgpt.png`) |
| Who approved | could not say: the status did not return it | could not say: "Not identified in the status response" |

The two companies have different data (one is on its own database), so the totals differ.

**What the clients showed me.** Both models were asked "who approved it", and both said the status did not tell them. That was a real gap in my tool, which they found before I did: `get_report_status` returned the state but not the approver. I added `approved_by` (the approver's display name from the sign-in database) and the publish time to the status, with a test, and redeployed (version `db3484e2`). The screenshots above were taken before that fix.

## Problems hit

- **Every test file failed with "module not found" for a widget file.** My first run happened before the widgets were built, and the test runner cached the failed import in `node_modules/.vitest-cache`; building the widgets afterwards did not clear it. I first thought the folder name was to blame, tried a copy under another name, and only then found the cache. Deleting `.vitest-cache` fixed it. Lesson: when an error survives its obvious fix, look for a cache before building theories.
- **Testing a wait.** A real three-day wait cannot be run in a test. The test tools can send or fake the approval event, make the wait time out, make a step fail a set number of times, and skip retry delays, so each path is tested in seconds.
- **Testing a demotion between approval and publish.** The test waits for the `save-report` step, changes the approver's role in the sign-in database while the run is asleep, and only then sends the real approval event.
- **Hyperdrive and D1 limits again.** Step 13 uses the last free D1 slot, and shares Step 10's Hyperdrive configs and Neon branch, as Steps 11 and 12 did.

## Practice

Practice: 1 C, 2 B, 3 A, 4 D, 5 B, 6 B, 7 A, 8 C, 9 D, 10 C

10 of 10 correct, answered on my own one question at a time, before the key was shown. By exam domain: Domain 1: Q1, Q2, Q4; Domain 2: Q5, Q10; Domain 3: Q7, Q8; Domain 7: Q6; Domain 8: Q3, Q9.

**A gap question 10 showed in my own code.** A useful failure says where it failed, why, and what to do next. My report job says why (the step's error message goes into the row) and what next ("start a new report"), but when a step runs out of retries the row's current step is overwritten with the word "failed", so it no longer says *which* step failed. The fix is to remember the name of the step that is running and put it in the error text ("failed at read-page-2: Neon timeout"). I have not done that yet: it needs a small change in `reports.ts` and a redeploy.

## Reflection

Taha Saif

- **What I learned:** a Workflow runs one job as saved steps that survive crashes and wait for a person without using anything while they wait, and because a failed step is retried, every step has to leave the same result when it runs twice.
- **What was hard and how I got past it:** the approval can come hours after the person started the report, so publishing re-checks the approver's and the starter's role in the sign-in database at that moment, and I tested a demotion and a removal by changing the role while the run was asleep.
- **What I will learn next on my own:** how to let the model start the same Workflow through the standard MCP Tasks extension in Step 14, and how to ask the approver to confirm with an elicitation instead of a second tool call.
