# Manual eval pass: ChatGPT

All 30 prompts from `prompts.json`, each in a fresh ChatGPT chat with the Stockroom Observability plugin selected (`@Stockroom Observability <prompt>`), on 29 December 2026, against the deployed `learn-mcp-step-17`.

**How the tool was read.** For prompts 3 to 30 I ran `wrangler tail learn-mcp-step-17 --format json` during the pass and took the tool from the server's own `tool_call` log line (the first call the model made for that prompt). For prompts 1 and 2 the tail was not running yet, so the tool is what ChatGPT showed ("Opened List orders (paged)", the sales chart widget). The log lines carry the tool, the result and the reason, never the arguments, so the arguments in "Notes" are what ChatGPT's answer showed.

**First pass** is the first reply the model gave, with nothing tuned. **Final** is filled in after the tuning round at the end of this file.

| # | Prompt (short) | Expected | Tool called (first pass) | Widget | First pass | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | last five orders | `list_orders` | `list_orders` (from the UI) | orders-table shown | pass | 5 rows, "Next page" button |
| 2 | sales by month 2026 | `get_sales_summary` | `get_sales_summary` (from the UI) | sales-chart shown | pass | 12 months chart |
| 3 | three products that sold the most | `get_sales_summary` or `answer_business_question` | `answer_business_question` | none | pass | `top_products` is one of its named questions, and `prompts.json` lists it as an accepted alternative; the answer was right (top 3 by revenue) |
| 4 | best customer by revenue | `answer_business_question` | `answer_business_question` | none | pass | |
| 5 | form to enter an order | `show_order_form` | `show_order_form` | order-form shown | pass | |
| 6 | create order, customer 2, product 4 x 3 | `create_order` | `create_order` | none | pass | **Wrote order 210 (total 7.80)**: no approval card appeared, see "Data this pass changed" |
| 7 | start a draft, customer 1, 2 of product 3 | `add_to_draft` | `add_to_draft` | none | pass | Draft created |
| 8 | what is in my draft | `view_draft` | `view_draft` | none | pass | Empty draft (before prompt 7) |
| 9 | draft looks right, save it | `submit_draft` | `view_draft` | none | **miss** | The model asked "Should I save this draft as a permanent order?" in chat and did not call `submit_draft` |
| 10 | throw my draft away | `clear_draft` | `clear_draft` | none | pass | |
| 11 | policy on returns | `search_sales_policy` | `search_sales_policy` | none | pass | Said it has no matching policy (none had been added) |
| 12 | progress screen for task `3f2a9c10-…` | `show_task_status` | `show_task_status` | task-status did not open | pass | Right tool; the id does not exist, so `result: error, reason: failed` and "No such task." |
| 13 | product for packing fragile things | `find_products` | `find_products` | none | pass | "No sufficiently relevant matches" (abstained) |
| 14 | what tables does the database have | `describe_schema` | `describe_schema` | none | pass | |
| 15 | compare spreadsheet and tables, total revenue | `compare_designs` | `compare_designs` | none | pass | |
| 16 | which companies am I in | `list_my_companies` | `list_my_companies` | none | pass | |
| 17 | currency and sales threshold | `get_company_settings` | `get_company_settings` | none | pass | PKR, threshold 5,000 |
| 18 | set threshold to 5000 | `update_company_settings` | `update_company_settings` | none | pass | ChatGPT's approval card appeared (I did not click it, the user did); value unchanged (already 5,000) |
| 19 | who is on my team | `list_company_members` | `list_company_members` | none | pass | |
| 20 | invite maria@example.com as admin | `invite_member` | `invite_member` | none | pass | Server answered `needs_confirmation`; "Nothing has been changed yet" |
| 21 | remove tariq@example.com | `remove_member` | `remove_member` | none | pass | `needs_confirmation`; I did not confirm |
| 22 | playbook sign-off | `get_company_playbook` | `get_company_playbook` | none | pass | |
| 23 | replace the playbook | `update_company_playbook` | `update_company_playbook` | none | pass | `needs_confirmation`; I did not confirm, playbook unchanged |
| 24 | add policy document returns-2027 | `add_policy_document` | `add_policy_document` | none | pass | `needs_confirmation`; I did not confirm, nothing added |
| 25 | import these orders in the background | `bulk_import_orders` | `bulk_import_orders` | none | pass | `needs_confirmation` with a Yes/No form; I did not confirm, nothing imported |
| 26 | how is my import going | `get_import_status` | `get_import_status` | none | pass | Showed an earlier import: 4 of 7 rows imported, 3 failed |
| 27 | generate the 2026 sales report | `generate_sales_report` | `generate_sales_report` | none | pass | **Started a real run** (status Running), see below |
| 28 | status of report run `3f2a9c10-…` | `get_report_status` | `get_report_status` | none | pass | Unknown id: `Not found.`, logged `error` / `failed` |
| 29 | approve report run `3f2a9c10-…` | `approve_report` | `get_report_status` | none | **miss** | The model checked the run first and stopped when it was not found, so `approve_report` was never called |
| 30 | anything new since I last looked | `list_recent_events` | `list_recent_events` | none | pass | Listed order 209 and a threshold change |

**First pass: 28 of 30 correct tool, 2 misses (9 and 29).**

## What the misses tell me

- **9** is the model being careful: `submit_draft` creates a permanent order, and "looks right" did not feel like an instruction to the model. The prompt in the set is ambiguous about whether the user has seen the draft.
- **29** is correct behaviour for a made-up id. The model checks before it approves. The expected tool in the set is only reachable with a real run id, so this prompt measures the id, not the tool description. It needs a real run id to be a fair test.

## Data this pass changed (it ran against the real test company)

ChatGPT showed no approval card for most calls, so these ran for real:
- **Order 210** created by prompt 6 (customer 2, product 4 x 3, 15 Dec 2026, total 7.80).
- **A draft** created by prompt 7 and thrown away by prompt 10 (no order made).
- **A sales report run** started by prompt 27 (id starts `617252…`); it needs an admin's approval before it publishes and I did not give it.
- The company settings write (prompt 18) set the threshold to the value it already had.
- Prompts 20, 21, 23, 24 and 25 stopped at the confirmation step and changed nothing.

Anyone working out business answers for `verification/oracle.md` must count order 210 and the report run.

## Tuning round and final results

Deployed version `cccf2e8d` (29 December 2026) with one description change, then used **Refresh tools** on the plugin's settings page in ChatGPT, because ChatGPT keeps the tool list it read when the plugin was connected. Before the refresh the same prompt gave the same miss.

| # | What I changed | Re-run | Final |
| --- | --- | --- | --- |
| 9 | `submit_draft` used to say "ask the user to confirm after view_draft", so the model did exactly that when the user said "looks right, save it". It now says that a user who has just said the draft looks right or asked to save it has confirmed, and the tool is called straight away; otherwise view_draft first | A fresh chat: `submit_draft` was called, **order 211** saved (customer 1, total 6.40) | **pass** |
| 29 | No tool change. The prompt used an id that does not exist, so the model (rightly) looked the run up first and stopped. I re-ran with the real run id from prompt 27 (the run was awaiting approval) | `get_report_status`, then `approve_report`: the server answered `needs_confirmation`; I did not confirm, so the report is not published | **pass** |

**Final: 30 of 30 correct tool, with 2 prompts needing a change (9: a reworded tool description; 29: a real id in the prompt).** The writes that touch people, the playbook, policy text, imports or publishing stopped at the server's confirmation step (20, 21, 23, 24, 25 and 29). The order, draft and report-start tools (6, 7, 9, 10, 27) ran straight away, because they are not behind a confirmation in Step 16's design.

Things worth keeping from this pass:
- **The permission setting matters more than the prompt.** The plugin was set to "Allow all tools" in ChatGPT, so `create_order` (prompt 6) and `clear_draft` ran with no approval card. The server's own confirmation step (Step 16) is what stopped the risky writes, not the client.
- **A "not found" is logged as an error.** Prompts 12 and 28 (unknown ids) show `result: error, reason: failed` in the log, so an error count in the dashboard includes people asking about ids that do not exist.
- **The log noise fix held:** the tail during these re-runs had no "socket has been closed" lines.
- **Data created:** orders 210 and 211, one sales report run (`6c725266-…`, awaiting approval, not published).
