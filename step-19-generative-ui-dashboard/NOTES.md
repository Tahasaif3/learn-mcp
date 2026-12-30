https://learn-mcp-step-19.taha-mcp.workers.dev/mcp

# step-19-generative-ui-dashboard — notes

**Status (30 December 2026): deployed (version 55d9ac74). ChatGPT chose the expected tool for 20 of 20 prompts; Claude for 20 of 20 (19 on the first attempt after the last change, and prompt 16 on a retry). Practice questions: 15 of 15. Reflection written.**

Evidence for this step: [plan.md](plan.md) (the design I approved before any code), [TEST-PLAN.md](TEST-PLAN.md) (the 20 prompts in both clients), `claude.png` and `chatgpt.png`, `evals/dashboard-prompts.json` (the 20 prompts with their expected tool and screen).

## What I built

Step 18's server, plus a dashboard that the model chooses from what the user says. Nothing about sign-in, tenants, queues or the workflow changed.

| Piece | File |
| --- | --- |
| Widget library: KPI card, table, bar chart (with dashed forecast bars), report, shared by every screen | `widgets/src/components.tsx` |
| New screen: three KPI cards with the change since the period before, and an optional top-ten table | `widgets/src/kpi-dashboard.tsx` |
| Existing screens rebuilt on the library (orders table, sales chart, task status) | `widgets/src/*.tsx` |
| Dates and arithmetic, pure and unit tested: named periods, the window before, percent change (none when the earlier figure is 0), the forecast | `src/dashboard.ts` |
| Tool `get_kpi_summary`: period or own dates, optional breakdown by product or customer | `src/dashboard-tools.ts` |
| Tool `get_sales_forecast`: 1 to 6 months ahead, a straight-line trend through the last 12 full months, and it declines with fewer than 6 | `src/dashboard-tools.ts` |
| Two older tool descriptions reworded so the model picks the right screen (`get_sales_summary`, `answer_business_question`, `show_task_status`) | `src/tools.ts`, `src/tasks.ts` |
| The `monthly-sales-review` skill: a table from intent to tool to screen, and the rules for forecasts, "no earlier data" and targets | `skills/monthly-sales-review/SKILL.md` |
| 20 realistic prompts with expected tool and screen, and a way to run them (`npm run evals -- --set dashboard`, needs an Anthropic key, **not run**) | `evals/dashboard-prompts.json`, `scripts/evals.ts` |
| 23 new tests: date and forecast maths, and a two-company test of every dashboard intent | `test/dashboard-math.test.ts`, `test/dashboard.test.ts` |

Tests: 318 passed (295 in Step 18). One run had `events.test.ts` fail at set-up with "Connection terminated unexpectedly" (a dropped connection to Neon); it passed on rerun with 26 of 26. It is the known flaky file.

## Decisions

- **The screen follows the question, so the tool description is the design.** `get_kpi_summary` says when to use it and, as important, when not to (a chart over time, a list of orders, a forecast, a policy). The two new tools are read-only and take no company or user id.
- **A running period is compared like with like.** "This month" on the 30th is compared with the first 30 days of last month, so a half month is never set against a whole one.
- **"No earlier data" is not 0% and not 100%.** When the earlier figure is 0 the card says so, and the skill tells the model never to write a percentage.
- **A forecast is an estimate, labelled as one on the chart and in the tool.** It declines instead of guessing when there are fewer than six full months, and the current unfinished month is dropped from the trend.
- **Tenant isolation:** every new intent reads through the same tenant-scoped data layer as the old tools. `test/dashboard.test.ts` gives company A an order of 4 × 250 for "Zanzibar Dashboard Traders" and checks that company B sees none of it in the KPI cards, the product and customer tables or the forecast. A tool schema with an `org_id` field is rejected by the architecture test (rule A5).
- **I left out** Step 18's staging environment, release guard and pipeline. They answer a different question (how to release), and this step is about what the model shows. The code is copied from Step 18 and is unchanged where I did not touch it.

## Resources for this step

| | |
| --- | --- |
| Worker | `learn-mcp-step-19` (`https://learn-mcp-step-19.taha-mcp.workers.dev`), versions `bb5eb5bd`, `3f4b6988`, then `55d9ac74` (current) |
| KV | `learn-mcp-step-19-settings` (new) |
| Queues | `learn-mcp-step-19-order-imports`, `-order-imports-dlq`, `-events`, `-events-dlq` (new) |
| Workflow | `learn-mcp-step-19-sales-report` |
| Neon | branch `step-19` (new, from `step-10`) |
| Sign-in D1 | `learn-mcp-step-13-auth` (**shared with Step 13**, see below) |
| Hyperdrive | the existing `HYPERDRIVE` and `HYPERDRIVE_ENTERPRISE` configs (**shared**, see below) |
| Secrets | `BETTER_AUTH_SECRET` (the **same value as Step 13's**), `REQUEST_STATE_SECRET` (new) |

I asked before creating the KV namespace, the queues, the Neon branch and each deploy.

### The gap I accepted, and the lesson from it

The Free plan allows 10 D1 databases and 10 Hyperdrive configs, and Steps 4 to 18 have used them all. I chose not to delete any earlier resource. So Step 19 reuses Step 13's sign-in database and the existing Hyperdrive configs. Two consequences:

- **Enterprise Retail cannot be picked in Step 19.** The company picker lists the companies in Step 13's database, which are "Personal company" and "Stockroom Distributor (shared)". All client runs used the shared company. The tenant router and the dedicated database are still covered by the test suite, not by a client run.
- **The signing key travels with the database.** Sign-in's private key is stored in D1 encrypted with `BETTER_AUTH_SECRET`. I first set Step 19's secret from Step 18's value, and ChatGPT's connect failed: the token endpoint returned 500 "Failed to decrypt private key". The fix was to set Step 19's secret to Step 13's value (from `.dev.vars` of Step 13, piped in my own terminal so the value never showed). Whenever two Workers share a sign-in database, they must share this secret.

Removing the gap needs a free D1 slot and a free Hyperdrive slot.

## Results: 20 prompts in two clients

Details per prompt are in [TEST-PLAN.md](TEST-PLAN.md).

- **ChatGPT: 20 of 20** chose the expected tool and screen.
- **Claude, first run: 15 of 20, plus 1 partial.** Prompts 1, 2, 5 and 6 (period comparisons) were answered in words by `answer_business_question`, with the right numbers but no screen.
- **What I changed, round 1:** I reworded two tool descriptions (the KPI tool and the text tool), ran the tests and redeployed. Prompts 5 and 6 then used `get_kpi_summary`, which made it 17 of 20 plus 1 partial. Prompts 1 and 2, the plainest "how did we do" questions, still went to the text tool.
- **What I changed, round 2:** I moved the routing rule to the first sentence of both descriptions ("the default screen for how did we do, how are sales, up or down" on the KPI tool; "words only, never the first choice for how did we do" on the text tool) and added to the playbook tool that a target should be followed by `get_kpi_summary`. Tests, deploy (version `55d9ac74`).
- **Claude, after round 2: 19 of 20 on the first attempt, 20 of 20 with a retry of prompt 16.** Prompts 1 and 2 now show the KPI cards. Prompt 16 (the sales target) still ended in words on the first attempt, with the right numbers (December 850.70 against a target of 1,200, about 71%) and no cards. When I asked it again in the same chat, Claude called `get_kpi_summary` and showed the cards. So Claude is **19 of 20 on the first attempt and 20 of 20 with one retry**; a pass on a retry may not be stable, and a model can still pick the text tool on a bad day. My free Claude messages are limited, so I stopped there.
- **A label bug found in the Claude run:** the cards said "compared with The quarter before". It now reads "the quarter before".

What this says: a model can have the right data and still not draw the screen. The wording of the tool descriptions decides which tool it picks, and a client can pick differently from another one on the same server.

## Observations

- The forecast's first dashed bar is December 2026, the month that is not finished.
- There is an order dated 2037-03-01 (order 210, 4.40) in the demo data. Both models flagged it as a probable typo, and I left it.
- A custom date range is compared with an equal-length window right before it, not with "the month before", so 1 to 31 March shows +6.7% against the 31 days before and +11.9% against February alone. Claude explained both in words.
- One report run (id `481fb435-b55c-487a-8811-9c944e9f134f`) was started by prompt 14 in ChatGPT and another by Claude; none was approved, which is correct for a report that needs an admin.

## Practice questions

**Taha Saif**

Practice: 1 A, 2 B, 3 C, 4 A, 5 C, 6 D, 7 C, 8 C, 9 A, 10 D, 11 B, 12 A, 13 A, 14 D, 15 B

Score: 15 of 15 against the key, answered one at a time on 30 December 2026 before the key was opened.

By exam domain: Domain 8, Tools and MCP, 5 of 5 (questions 1, 2, 3, 8, 13); Domain 7, Security and Safety, 3 of 3 (6, 9, 15); Domain 2, Applications and Integration, 2 of 2 (4, 5); Domain 3, Claude Code, 2 of 2 (11, 12); Domain 4, Evals, 1 of 1 (10); Domain 5, Model Selection and Optimization, 1 of 1 (7); Domain 6, Prompt and Context Engineering, 1 of 1 (14).

## Reflection

**What I learned:** In a generative UI the tool description is part of the design, because it decides which screen the user sees. The same server can behave differently in two clients: ChatGPT chose the expected tool for all 20 prompts, while Claude's first run managed 15 plus 1 partial and answered period comparisons in words. The numbers were right, so checking figures alone would not have caught the missing screen. I also learned that honest screens need rules of their own: compare a half month with a half month, say "no earlier data" instead of 0% or 100%, and label a forecast as an estimate.

**What was hard and how I got past it:** Two things. ChatGPT could not connect because the token endpoint returned 500 "Failed to decrypt private key"; Step 19 shares Step 13's sign-in database, so it also needed Step 13's `BETTER_AUTH_SECRET`, and setting that fixed it. Then Claude kept picking the older text tool, so I reworded two tool descriptions, redeployed and reran the misses, which raised the score to 17 plus 1 partial. It is not fully solved: prompts 1 and 2 still go to the text tool and prompt 16 still ends in words, and I have recorded that as it is.

**What I will learn next on my own:** How to design a tool set with no overlap, so the model has one clear choice. I will merge or retire the named questions that compete with `get_kpi_summary`, then run all 20 prompts again in both clients, so I can see whether the change fixes the misses without breaking the passes. I also want to run the prompts as an automated eval, which I have written but not yet run.

Taha Saif
