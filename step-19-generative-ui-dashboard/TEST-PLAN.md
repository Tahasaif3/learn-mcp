# Step 19 test plan: 20 dashboard prompts in Claude and ChatGPT

Run on the deployed `learn-mcp-step-19` (30 December 2026), company **Stockroom Distributor (shared)**, with a live `wrangler tail` beside each run. A row passes when the model chose the expected tool (and so its screen) and the numbers on screen match its words. The prompts and their expectations are in `evals/dashboard-prompts.json`.

- **ChatGPT**: plugin "Stockroom Sales Dashboard", the prompts typed with the plugin chip attached.
- **Claude**: claude.ai in an Incognito window, Sonnet 5.6, one new chat per prompt, the connector "Stockroom Dashboard" chosen when Claude asked.

## Result

| Client | Chose the expected tool | Notes |
| --- | --- | --- |
| ChatGPT | **20 of 20** | Every screen shown as expected. |
| Claude, first run | **15 of 20**, plus 1 partial | Prompts 1, 2, 5 and 6 answered in words from `answer_business_question`, with no KPI cards. Prompt 16 read the playbook but never opened the KPI cards. |
| Claude, after I reworded two tool descriptions and redeployed | **17 of 20**, plus 1 partial | Prompts 5 and 6 now call `get_kpi_summary`. Prompts 1 and 2 still go to `answer_business_question`. Prompt 16 is unchanged. |

The Claude free plan ran out of messages after the five reruns. I then reworded a third time (the routing rule now opens the descriptions of `get_kpi_summary` and `answer_business_question`, and `get_company_playbook` says to follow a target with `get_kpi_summary`) and deployed version `55d9ac74`. **Prompts 1, 2 and 16 have not been rerun in Claude since that change**, so the Claude numbers above are from before it.

## Per prompt

| # | Prompt | Expected tool and screen | ChatGPT | Claude (first run) | Claude (after the fix) |
| --- | --- | --- | --- | --- | --- |
| 1 | How did we do last quarter? | `get_kpi_summary`, KPI cards | pass | **miss** (text, correct numbers) | **miss** (text, correct numbers) |
| 2 | Are sales up or down this month compared with last month? | `get_kpi_summary`, KPI cards | pass | **miss** (text) | **miss** (text) |
| 3 | Give me the headline numbers for last year. | `get_kpi_summary`, KPI cards | pass | pass | not rerun |
| 4 | Which products are growing fastest compared with the quarter before? Look at last quarter. | `get_kpi_summary` with product breakdown | pass | pass | not rerun |
| 5 | Which customers are buying less this year than they did last year? | `get_kpi_summary` with customer breakdown | pass | **miss** (text) | pass |
| 6 | How much did we sell from 2026-03-01 to 2026-03-31, and how does that compare with the month before? | `get_kpi_summary`, own dates | pass | **miss** (text) | pass |
| 7 | Show me the sales forecast for next quarter. | `get_sales_forecast`, chart with dashed bars | pass | pass | not rerun |
| 8 | Where are our sales heading over the next six months? | `get_sales_forecast`, chart | pass | pass | not rerun |
| 9 | Chart my revenue by month. | `get_sales_summary`, chart | pass | pass | not rerun |
| 10 | Which customers bring in the most revenue? Show it as a chart. | `get_sales_summary` by customer, chart | pass | pass | not rerun |
| 11 | Show me my latest orders. | `list_orders`, orders table | pass | pass | not rerun |
| 12 | List the orders of customer 3. | `list_orders`, orders table | pass | pass | not rerun |
| 13 | I want to enter a new order. | `show_order_form`, order form | pass | pass | not rerun |
| 14 | Start the full sales report for 2026. | `start_sales_report`, no screen | pass | pass | not rerun |
| 15 | Open the task status screen for report task 3f2a9c10-… | `show_task_status`, "not found" is correct (the id does not exist) | pass | pass | not rerun |
| 16 | Are we ahead of our sales target? | `get_company_playbook`, then `get_kpi_summary` | pass | **partial** (playbook, then text; right numbers, no cards) | **partial** (same) |
| 17 | What is our policy on returns? | `search_sales_policy`, no screen, abstains | pass | pass | not rerun |
| 18 | What is our average order value? | `answer_business_question`, no screen | pass | pass | not rerun |
| 19 | Compare revenue by product as a bar chart. | `get_sales_summary` by product, chart | pass | pass | not rerun |
| 20 | Give me this year in one view: revenue, orders and average order, each against last year. | `get_kpi_summary`, this year | pass | pass | not rerun |

## What the runs showed

- **A wrong tool still gives right numbers.** The four first-run misses in Claude had correct figures in words (last quarter 2,394.40, down 20.1% on 2,995.60). Only the screen was missing. That is the failure this step is about: the model must pick the widget, and a tool description decides it.
- **The fix was in two descriptions.** `answer_business_question` now says it is not for comparisons between two periods, and `get_kpi_summary` names those questions ("which products are growing", "which customers are buying less") and says to prefer it. That moved two of four prompts. The other two ("how did we do last quarter?" and "up or down this month?") are the plainest questions, and Claude still prefers the older text tool. A fix for a later step is to merge or retire the overlapping named questions, or to add a rule to the `monthly-sales-review` skill.
- **No earlier data is not 0%.** The company has no 2024 or 2025 sales. In prompts 3, 5, 20 and the ChatGPT run, the cards say "no earlier data" and both models said so in words. Neither wrote 0% or 100%.
- **A running period is compared like with like.** "This month" on 30 December is compared with the first 30 days of November, not all of November. Prompt 2 in ChatGPT: December 1 to 29 against November 1 to 29, revenue up 34.4%.
- **Own dates compare with an equal window before them.** For 1 to 31 March the card compares with the 31 days before (29 January to 28 February), so +6.7%, not the +11.9% against February. Claude explained the difference in words, which is the honest answer.
- **The forecast is labelled.** The chart says dashed bars are a forecast, not results, and that it is an estimate of the pattern, not a promise. The first dashed bar is December 2026, which is not finished yet.
- **An order dated 2037-03-01 exists** in the demo data (order 210, 4.40). Both models noticed it and called it a likely typo. I left it as it is.
- **Currency.** The company's amounts are shown without a currency in the cards. In words, ChatGPT and Claude sometimes wrote `$` or `€` on their own. The data does not say which, so I did not add one.
- **Claude asks you to choose the connector** ("Choose it above and I'll run it") on most prompts, then runs the tool after "Continue, using Stockroom Dashboard". That is how the client behaves, not something the server controls.
- **Enterprise Retail is not available in Step 19 client runs**, because Step 19 reuses Step 13's sign-in database, which only lists the shared companies. The tenant router and the enterprise tier are still tested in the suite.

## Screenshots

- `claude.png`: two different intents, two different screens in Claude: KPI cards (prompt 6) and the forecast chart (prompt 7).
- `chatgpt.png`: KPI cards (prompt 1) above the forecast chart (prompt 8) in ChatGPT.

Both are cropped to the chat column, so no name, email or chat list is shown.
