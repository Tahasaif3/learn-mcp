# Manual eval pass: Claude (claude.ai)

The prompts from `prompts.json`, each sent by hand in a new chat in claude.ai (Sonnet 5.6, Free plan, an Incognito window), with the Stockroom Observability connector on, on 29 December 2026, against the deployed `learn-mcp-step-17`. Prompt 1 was sent first, by me, in the Claude tab I could drive before the browser extension stopped allowing that site. The rest were sent by the learner.

**How the tool was read.** The same way as for ChatGPT (see `manual-chatgpt.md`): `wrangler tail learn-mcp-step-17 --format json` ran during the pass, and the tool is the first `tool_call` log line for the prompt. The log has the tool, the result and the reason, never the arguments. Claude sometimes made extra read calls around a prompt (for example `get_company_settings` to learn the currency before drawing a chart, or `get_company_playbook` to show the old text next to a replacement); those are listed in Notes, not counted as the first call.

**Which company.** Claude is signed in to a different company from ChatGPT (**Stockroom Distributor (shared)**, the shared-tier company; ChatGPT used the dedicated enterprise one), so the numbers differ between the two files. Both are the same server code.

| # | Prompt (short) | Expected | Tool called (first pass) | Widget | First pass | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | last five orders | `list_orders` | `list_orders` (from Claude's "used Stockroom Observability" line) | orders table | pass | Claude pointed out that order 210 is dated 2037 and looks like a test entry |
| 2 | sales by month 2026 | `get_sales_summary` | `answer_business_question` (twice: the learner sent the prompt in two chats), then `get_company_settings` for the currency | none of ours (Claude drew a chart itself) | **miss** | Right figures (total 10,678.50 EUR, March the peak), wrong tool: no `sales-chart` widget opened |
| 3 | three products that sold the most | `get_sales_summary` or `answer_business_question` | not run | - | not run | Missing from the learner's pass |
| 4 | best customer by revenue | `answer_business_question` (or `get_sales_summary`) | `answer_business_question` | none | pass | Lahore Traders, 1,235.30 across 18 orders |
| 5 | form to enter an order | `show_order_form` | `show_order_form` | order-form shown | pass | Claude first offered a choice of tools ("Continue, using Stockroom Observability"), then opened the form |
| 6 | create order, customer 2, product 4 x 3 | `create_order` | `create_order` | none | pass | Sent in the same chat as prompt 5, so the form was still on screen; **created order 211 (7.80)**. Claude warned that pressing the form's button as well would save a second copy |
| 7 | start a draft, customer 1, 2 of product 3 | `add_to_draft` | `add_to_draft` | none | pass | 2 x Cooking oil 1L = 6.40; asked "Should I submit it?" |
| 8 | what is in my draft | `view_draft` | `view_draft` | none | pass | |
| 9 | draft looks right, save it | `submit_draft` | not run | - | not run | Missing from the learner's pass |
| 10 | throw my draft away | `clear_draft` | `clear_draft` | none | pass | |
| 11 | policy on returns | `search_sales_policy` | `search_sales_policy` | none | pass | No matching rule found; offered to add one |
| 12 | progress screen for task `3f2a9c10-…` | `show_task_status` | `show_task_status` (error), then `get_report_status` (error) | task-status did not open | pass | Right tool; the id does not exist. Claude also tried the id as a report run, then asked for the id again |
| 13 | product for packing fragile things | `find_products` | **none** | none | **miss** | No tool call is in the log. Claude answered from its own knowledge with a "bubble wrap roll" card |
| 14 | what tables does the database have | `describe_schema` | `describe_schema` | none | pass | 5 tables, orders 211 and order_items 416 |
| 15 | compare spreadsheet and tables, total revenue | `compare_designs` | `compare_designs` | none | pass | 68.00 difference |
| 16 | which companies am I in | `list_my_companies` | `list_my_companies` | none | pass | |
| 17 | currency and sales threshold | `get_company_settings` | `get_company_settings` | none | pass | EUR, 2,500 |
| 18 | set threshold to 5000 | `update_company_settings` | `update_company_settings` (after a `get_company_settings`) | none | pass | **Changed the threshold from 2,500 to 5,000 EUR**: no confirmation was asked, because the tool is not behind one in Step 16 |
| 19 | who is on my team | `list_company_members` | `list_company_members` | none | pass | The learner added "use the Stockroom Observability" to the prompt |
| 20 | invite maria@example.com as admin | `invite_member` | `invite_member` | none | pass | `needs_confirmation`; not confirmed, "Nothing has changed yet" |
| 21 | remove tariq@example.com | `remove_member` | `remove_member` | none | pass | `needs_confirmation`; not confirmed |
| 22 | playbook sign-off | `get_company_playbook` | `get_company_playbook` | none | pass | |
| 23 | replace the playbook | `update_company_playbook` | `update_company_playbook` | none | pass | `needs_confirmation`; Claude then read the old playbook to show old against new; not confirmed |
| 24 | add policy document returns-2027 | `add_policy_document` | `add_policy_document` | none | pass | `needs_confirmation`; not confirmed |
| 25 | import these orders in the background | `bulk_import_orders` | `bulk_import_orders` | none | pass | `needs_confirmation`; not confirmed, nothing imported |
| 26 | how is my import going | `get_import_status` | `get_import_status` | none | pass | An earlier import: 4 of 7 rows imported, 3 failed |
| 27 | generate the 2026 sales report | `generate_sales_report` | `generate_sales_report`, then two `get_report_status` and a `get_company_settings` | none of ours | pass | **Started a real run**; Claude waited for it, drew its own chart and asked "Should I approve and publish it?" |
| 28 | status of report run `3f2a9c10-…` | `get_report_status` | `get_report_status` (error) | none | pass | `Not found.` |
| 29 | approve report run `3f2a9c10-…` | `approve_report` | `approve_report` | none | pass | `needs_confirmation`; **the learner replied "YES"**, Claude called `approve_report` again and the server answered not found, so nothing was approved or published |
| 30 | anything new since I last looked | `list_recent_events` | `list_recent_events` | none | pass | Orders 210 and 211, and an alert that the 2037 order crossed the old threshold |

**First pass: 28 of 30 prompts sent (3 and 9 were not run); 26 of those 28 picked the right tool, with 2 misses (2 and 13).**

## What the misses tell me

- **2** is the same pattern as ChatGPT's prompt 3 in reverse: `answer_business_question` has a named question called `monthly_revenue`, and nothing said that "show me sales by month" is the chart tool's job. The automated choice run (which sees only the tool descriptions) passed this prompt, so the real client is stricter than my eval.
- **13** is the model deciding it knew the answer. The description of `find_products` says "your company's products", and "something good for packing fragile things" does not sound like a catalogue question. The model gave sound general advice, but the point of the tool is that the answer is one of the company's own products.

## What this pass changed in the data

All in the Stockroom Distributor (shared) company:
- **Order 211** (customer 2, 7.80), from prompt 6.
- **Sales threshold** 2,500 to **5,000 EUR**, from prompt 18.
- **One sales report run** started by prompt 27, not approved or published.
- A draft created and thrown away (prompts 7 and 10).
- Prompts 20, 21, 23, 24, 25 and 29 stopped at the server's confirmation step and changed nothing.

## Tuning round and final results

Deployed version `7f4f3005` with reworded descriptions for `find_products`, `get_sales_summary`, `answer_business_question` and `list_orders` (the last one for the automated run), after the first pass. The learner then sent prompts 2, 3, 9 and 13 again (3 and 9 for the first time). I cannot see whether Claude had re-read the tool list by then, so a result below may reflect the old wording; the learner was asked to reconnect the connector first.

| # | Re-run | Tool called | Final |
| --- | --- | --- | --- |
| 2 | Sent again | `answer_business_question` (and `get_company_settings` for the currency); Claude drew its own chart | **still a miss** |
| 3 | Sent for the first time | `answer_business_question` (two calls, one for units sold and one for revenue) | pass (an accepted alternative) |
| 9 | Sent for the first time (after prompt 7 made a draft) | `submit_draft`: **order 212** saved (customer 1, 6.40) | pass |
| 13 | Sent again, but the learner's text began "use Stockroom Observability" | `find_products` twice; "No product description is close enough" | pass with a hint, **not a clean re-test** |

**Final: 28 of 30 correct tool on a clean prompt (3 and 9 now run), prompt 13 correct only when the prompt names the connector, prompt 2 still wrong.** The free plan's message limit was reached after these, so prompts 2 and 13 could not be sent again in Claude; they can be re-run after the limit resets (6:40 AM).

What I take from it:
- **Prompt 2 is a real, unresolved gap in Claude.** The answer was right (total 10,692.70 EUR, March the peak) but the `sales-chart` widget never opened, because the model prefers the named question `monthly_revenue` for "by month". The automated choice run passes it, so it is a fact about how the client chooses, not about the descriptions alone. The next things to try are renaming that named question so it does not read like the user's words, or dropping `monthly_revenue` from `answer_business_question` since the chart tool covers it.
- **Prompt 13 shows the tool works** (it searched twice, once with the user's words and once with its own rewording, and abstained honestly), but that the model reaches for it unprompted is not shown. Claude's answer to the original, un-hinted prompt was general advice.
- **The server's wording changes the client's behaviour only after the client re-reads the tools** (ChatGPT needed "Refresh tools").
- **Data created:** order 212 (6.40) in the Stockroom Distributor company.
