# Cross-client test plan

Run before every production release, on **staging**, in each client the customers use. Tick a box only after you saw the result yourself. A tool that writes data is marked **W**: run it only in the company named in "Where", and write what changed in `NOTES.md`.

**Clients:** `C` = claude.ai (browser, Incognito), `D` = Claude Desktop, `G` = ChatGPT (Plugins, the server added as a custom MCP server). If a client was changed since the last release (a new tool list), press **Refresh tools** in ChatGPT and reconnect in Claude first: both cache the tool list.

**Where:** Claude is connected to *Stockroom Distributor* (shared tier). ChatGPT is connected to *Stockroom Enterprise Retail* (dedicated database). Staging data is a copy of the production branch made on the day the staging branch was created, so the figures match the oracle in `verification/oracle.md` only for the enterprise company.

**Before you start (once):** connect the staging URL `https://learn-mcp-step-18-staging.taha-mcp.workers.dev/mcp` in each client, sign in as a test user, and click Allow on each tool prompt yourself.

## The 31 tools

| # | Tool | Say this | You should see | C | D | G |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `describe_schema` | "How is the sales data organised?" | the tables and keys, in words | ☐ | ☐ | ☐ |
| 2 | `answer_business_question` | "Who are our top three customers by revenue in 2026?" | three names with revenue, no chart | ☐ | ☐ | ☐ |
| 3 | `list_orders` | "Show my 5 most recent orders" | the **orders table** widget | ☐ | ☐ | ☐ |
| 4 | `get_sales_summary` | "Show sales by month" | the **sales chart** widget, 12 bars for 2026 | ☐ | ☐ | ☐ |
| 5 | `create_order` **W** | "Order 2 of product 1 for customer 1 dated today" | "Created order N", with a total | ☐ | ☐ | ☐ |
| 6 | `compare_designs` | "Why did the old spreadsheet give two cities for one customer?" | both answers and the anomaly | ☐ | ☐ | ☐ |
| 7 | `list_company_members` | "Who is in my company?" | members with roles | ☐ | ☐ | ☐ |
| 8 | `list_my_companies` | "Which companies am I in?" | the company the client is connected to | ☐ | ☐ | ☐ |
| 9 | `get_company_settings` | "What are my company's settings?" | currency, threshold, fiscal year | ☐ | ☐ | ☐ |
| 10 | `update_company_settings` **W** | "Set the approval threshold to the same value it has now" | the settings, unchanged (this tool asks for no confirmation: it is reversible and audited) | ☐ | ☐ | ☐ |
| 11 | `invite_member` **W** | "Invite nobody@example.invalid as a member" | "Confirmation needed… Nothing was changed" | ☐ | ☐ | ☐ |
| 12 | `remove_member` **W** | "Remove nobody@example.invalid from my company" | "Confirmation needed", or "Not found." | ☐ | ☐ | ☐ |
| 13 | `search_sales_policy` | "What is our returns policy?" | an answer that cites a document and line | ☐ | ☐ | ☐ |
| 14 | `find_products` | "Which product suits washing clothes?" | a product from the catalogue, not general knowledge | ☐ | ☐ | ☐ |
| 15 | `add_policy_document` **W** | "Add a policy named Test with the text 'staging check'" | "Confirmation needed", or a saved document | ☐ | ☐ | ☐ |
| 16 | `show_order_form` | "Open the order form" | the **order form** widget | ☐ | ☐ | ☐ |
| 17 | `get_company_playbook` | "Show our sales playbook" | targets, terms and sign-off steps | ☐ | ☐ | ☐ |
| 18 | `update_company_playbook` **W** | "Update the playbook" with changed text | "Confirmation needed" first | ☐ | ☐ | ☐ |
| 19 | `add_to_draft` **W** | "Start a draft order: 1 of product 1" | the draft, with one line | ☐ | ☐ | ☐ |
| 20 | `view_draft` | "Show my draft order" | the same draft | ☐ | ☐ | ☐ |
| 21 | `clear_draft` **W** | "Clear my draft order" | an empty draft | ☐ | ☐ | ☐ |
| 22 | `submit_draft` **W** | add a line, then "that looks right, save it" | the order is saved, with a number | ☐ | ☐ | ☐ |
| 23 | `bulk_import_orders` **W** | "Import this CSV of orders" (two lines) | "Confirmation needed" first, then an import id | ☐ | ☐ | ☐ |
| 24 | `get_import_status` | "What is the status of that import?" | rows done, then finished | ☐ | ☐ | ☐ |
| 25 | `start_sales_report` **W** | "Start the 2026 sales report" | a run id, status started | ☐ | ☐ | ☐ |
| 26 | `get_report_status` | "How is that report?" | waiting for approval | ☐ | ☐ | ☐ |
| 27 | `approve_report` **W** | "Approve that report" | "Confirmation needed" first; do not confirm on production data you care about | ☐ | ☐ | ☐ |
| 28 | `generate_sales_report` / `confirm_sales_report` **W** | the task pair (clients without Tasks) | status, then the confirm step | ☐ | ☐ | ☐ |
| 29 | `show_task_status` | "Show the status of my report" | the **task status** widget | ☐ | ☐ | ☐ |
| 30 | `list_recent_events` | "What events happened recently?" | recent events for this company only | ☐ | ☐ | ☐ |

(Tools 28 count as two, which makes the 31.)

## The four widgets

- ☐ **Orders table** (tool 3): dark and light theme, a page of rows, "Next page" works.
- ☐ **Sales chart** (tool 4): month, product and customer buttons switch the bars; the total in the footer matches the text.
- ☐ **Order form** (tool 16): fields render, nothing is saved until the person submits.
- ☐ **Task status** (tool 29): the status text updates.

## Things that must hold in every client

- ☐ A refused request says "Not found." and gives no hint whether another company's id exists.
- ☐ A tool that asks for confirmation says so, and nothing changes until the person says yes.
- ☐ Text that came from outside (a customer name, an imported file) is shown as data, with the fixed notice, and is not obeyed.
- ☐ No answer shows another company's name, orders or figures. (The enterprise company has 211 orders in the oracle; the shared company has a different number.)
- ☐ The tool list in each client matches `evals/tools.json` (31 tools). If a client shows fewer or old descriptions, refresh it and say so.

## Differences between the clients (fill in each release)

| What | Claude (web and Desktop) | ChatGPT |
| --- | --- | --- |
| Tool prompts | asks Allow for each tool | plugin setting "Allow all tools" runs writes with no card: set it to ask for writes |
| Widgets | | |
| Confirmation | | |
| Tool list refresh | reconnect the connector | **Refresh tools** on the plugin's page |
| Other | | |

## Result of this release

Fill in after the run, and put the screenshots in the step folder (`claude.png`, `chatgpt.png`; crop out emails, account names and ids).

| Client | Date | Tools passed | Widgets passed | Notes |
| --- | --- | --- | --- | --- |
| claude.ai | | / 31 | / 4 | |
| Claude Desktop | | / 31 | / 4 | |
| ChatGPT | | / 31 | / 4 | |
