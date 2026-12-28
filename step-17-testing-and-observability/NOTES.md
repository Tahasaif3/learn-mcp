https://learn-mcp-step-17.taha-mcp.workers.dev/mcp

# step-17-testing-and-observability — notes

Evidence for this step is in four files: [OBSERVABILITY.md](OBSERVABILITY.md) (logs, traces, metrics), [ARCHITECTURE.md](ARCHITECTURE.md) (the rules the CI check enforces), [VERIFICATION.md](VERIFICATION.md) (the four levels) and `evals/` (30 prompts, the automated run and the manual pass in both clients).

## What I built

| Piece | File |
| --- | --- |
| One JSON log line per tool call (tool, company, user, request id, duration, result, reason; never arguments or names) | `src/observe.ts` |
| Trace spans on the database transaction, the queue sends and the workflow start, plus the wrangler `observability` block (logs and traces, sampling 1) | `src/observe.ts`, `src/db.ts`, `src/imports.ts`, `src/events.ts`, `src/reports.ts`, `wrangler.jsonc` |
| Architecture rules A1 to A5 and the script that checks them | `ARCHITECTURE.md`, `scripts/check-architecture.sh`, `test/architecture.test.ts` |
| 30 eval prompts with the expected tool or widget, a snapshot of the tool list, and an automated choice-only run through the Claude API | `evals/prompts.json`, `evals/tools.json`, `scripts/evals.ts`, `test/evals.test.ts` |
| Manual pass of the same 30 prompts in ChatGPT and in Claude | `evals/manual-chatgpt.md`, `evals/manual-claude.md` |
| CI on every push: architecture check, typecheck, the cross-tenant suite, then the rest of the tests | `.github/workflows/step-17-ci.yml` (at the repo root, because GitHub reads workflows only there) |
| Four-level evidence and a ten-case oracle | `VERIFICATION.md`, `verification/oracle.md`, `verification/browser/` |
| Tests: 18 files, 295 in all (11 new in `test/observability.test.ts`) | `test/` |

Everything from Step 16 stays (scopes, audit log, rate limits, confirmations, outsider-text notice). The wrapper order in `src/index.ts` is now `logTools`, `auditTools`, `guardScopes`, the two limits, `confirmTools`, `markUntrusted`, then the tool.

## The architecture check failing on purpose

I added `import pg from "pg";` at the top of `src/tools.ts` (rule A1: only `src/db.ts` may import the driver) and ran `npm run check:architecture`:

```
ARCHITECTURE VIOLATION A1: only src/db.ts may import the pg driver or open a connection (use import type elsewhere)
    src/tools.ts:1:import pg from "pg";

Architecture check FAILED. The rules are in ARCHITECTURE.md; change a rule on its own, never together with the code it governs.
```

I removed the line again, and the check prints `Architecture check passed (A1 to A5).` The CI workflow runs the same script first, so a change like that cannot merge.

## Resources for this step

- Worker `learn-mcp-step-17`, KV `SETTINGS` (`learn-mcp-step-17-settings`, new), Durable Object class `UserState`, Workers AI binding `AI`
- Workflow `learn-mcp-step-17-sales-report`
- Queues `learn-mcp-step-17-order-imports`, `learn-mcp-step-17-events` and a dead-letter queue for each (all new)
- **D1: shared with Steps 13 to 16, on purpose** (`learn-mcp-step-13-auth`, same `BETTER_AUTH_SECRET`), because the free plan's 10 databases are used. I asked before doing it.
- **Shared with Steps 10 to 16, on purpose:** the two Hyperdrive configs and the Neon branch `step-10`. Step 17 has no migration.
- **Secrets:** `BETTER_AUTH_SECRET` and `REQUEST_STATE_SECRET` (set from my local file without printing). Only `.dev.vars.example` with placeholders is committed.
- **CI secrets:** four GitHub Actions secrets in my fork hold the test connection strings (the two owner ones and the two restricted-role ones). I pasted them myself; none is in the repo.
- Deployed three times; the current version is `7f4f3005`. Workers Free keeps 0.5 GB of observability data a day, which is enough here.

## Evals

| Run | Result |
| --- | --- |
| Automated, choice only (Claude Sonnet 5.6 through the Messages API, nothing is run) | first pass **29/30** (prompt 3 chose `list_orders`); after tuning four tool descriptions **30/30** |
| ChatGPT, by hand | first pass **28/30** (prompts 9 and 29); after the `submit_draft` description change and **Refresh tools**, **30/30** |
| Claude, by hand | **28/30** on a clean prompt: prompt 2 still picks `answer_business_question` instead of `get_sales_summary`, and prompt 13 works only when the prompt names the connector |

What the three runs taught me: the API run is more forgiving than the real clients, so passing it proved little; a tool description is the steering wheel (one sentence about "the user has just said it looks right" fixed `submit_draft`); and both clients cache the tool list, so a description change does nothing in ChatGPT until I press **Refresh tools**. Prompt 2 in Claude is an open gap that I wrote down rather than hid. The manual runs also changed data in the two test companies, and each file lists exactly what (orders 210 to 212, a settings change, one report run that was never approved).

## Observability

Evidence and screenshots are described in OBSERVABILITY.md. One trace I read in the Cloudflare dashboard: a `get_sales_summary` call took 4.34 s in all, with 3 D1 reads of about 165 ms, the database transaction at 992 ms (almost all of it `connect`) and the tool at 1.6 s. The slow part is opening the Postgres connection, not the query.

## Client check

| | Claude | ChatGPT |
| --- | --- | --- |
| Live check | list of recent orders and the monthly chart worked | "Show my 3 most recent orders, then show sales by month" worked |
| Browser level (VERIFICATION.md) | not allowed on claude.ai by the extension, so I ran the prompts by hand | driven with Claude in Chrome |

## CI

The workflow runs on every push to this folder: the architecture check, the type check, then the tests with the cross-tenant suite as its own step. The first run failed and the third passed (run 52405780510, 6 min 2 s, all three jobs green; the screenshots show it). The two failures were real findings, both in how CI differs from my machine:

- **Type check:** `wrangler types` learns the secret names from the git-ignored `.dev.vars`, so in CI `BETTER_AUTH_SECRET` and `REQUEST_STATE_SECRET` were missing from the `Env` type. The job now copies `.dev.vars.example` (placeholders only) first.
- **Two security tests:** the suite ran in 160 s on CI against about 21 minutes on my machine, so one test user used up its 20 writes a minute and the next call was refused ("Rate limit reached"). The server was right; the tests shared one user. The two groups now use a fresh admin each.

## Problems hit

- **The first browser run of the oracle failed for three of ten cases, and the fault was in my run, not the server.** In three chats the `@Stockroom Observability` mention was typed but not turned into a plugin chip, so ChatGPT answered without calling the Worker and gave figures that stopped at order 203. I found it by asking for the tool call by name while `wrangler tail` ran (the server's answer matched my SQL), then saw the chip missing in those three chats. The re-run matched. Rule now: a result counts only if the chip shows and the log has a `tool_call` line.
- **A bare import slipped past my first version of the architecture check.** It matched `from "pg"` but not a side-effect import; I added a test for each form.
- **"Postgres connection error: This socket has been closed" filled the log.** A `closing` flag in `src/db.ts` fixed it; I checked the later tails for zero such lines.
- **`console.log` lines did not appear until I read them from `wrangler tail`'s JSON** (the lines are nested in the event); my first parser looked for one object per line and found nothing.
- **ChatGPT kept an old tool list** after a redeploy, so `submit_draft` was still ignored until I pressed Refresh tools.
- **Prompt 6 (`create_order`) ran in ChatGPT with no approval card**, because the plugin was set to "Allow all tools". I logged every change it made.
- **A wrong field name in `find_products`** in my first eval file; the snapshot test now fails if a prompt names a tool or widget that does not exist.
- **My description edit script stopped half way** (a sentence appears twice in `src/tools.ts`), leaving source and snapshot out of step. I made it safe to re-run and used a unique anchor.
- **I pasted an API key in the chat** to run the evals. I should not have; I was told to revoke it, and the evals read a key from `.dev.vars`, which is git-ignored.
- Ran out of Claude free messages halfway through, so two re-tests (prompts 2 and 13) are still to do.

## Practice

Practice: 1 D, 2 B, 3 B, 4 C, 5 B, 6 D, 7 A, 8 D, 9 D, 10 D, 11 C, 12 A, 13 B, 14 D, 15 C

15 of 15 correct, answered on my own one question at a time, before the key was shown. By exam domain: Domain 2: Q4, Q11; Domain 3: Q9, Q13; Domain 4: Q1, Q2, Q5, Q6, Q7, Q8, Q10, Q12, Q14; Domain 6: Q3; Domain 8: Q15.

Nine of the fifteen are Domain 4 (evals, testing, debugging), which matches the step. Question 11 describes what my eval script does (read the `tool_use` block and run nothing), and question 12 matches what my manual pass did for the automated run: a measuring tool is only trusted after it is checked against answers a person graded.

## Project defence

Step 17 is not a milestone, so there is no defence video for it. The next one is after Step 18. Step 15's is still "Not recorded yet" and is my own to record.

## Reflection

Taha Saif

- **What I learned:** a test that passes does not tell me the app answers the manager's question; the automated eval said 30 of 30 while Claude still chose the wrong tool for one prompt, and my own oracle caught that my browser run, not my server, was wrong. A check is only worth what it can fail on.
- **What was hard and how I got past it:** I had three different "wrong answers" (a tool choice, a number, a log line) and each had a different cause. I got past it by reading the evidence at the server first (the tail log) before changing code.
- **What I will learn next on my own:** how to run the eval with a judge model graded against my own answers, and how to alert on `outcome=error` from the logs.
