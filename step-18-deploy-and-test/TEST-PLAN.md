# Cross-client test plan

Run before every production release, on **staging**, in each client the customers use. Tick a box only after you saw the result yourself. A tool that writes data is marked **W**: run it only in the company named in "Where", and write what changed in `NOTES.md`.

**Clients:** `C` = claude.ai (browser, Incognito), `D` = Claude Desktop, `G` = ChatGPT (Plugins, the server added as a custom MCP server). If a client was changed since the last release (a new tool list), press **Refresh tools** in ChatGPT and reconnect in Claude first: both cache the tool list.

**Where:** Claude is connected to *Stockroom Distributor* (shared tier). ChatGPT is connected to *Stockroom Enterprise Retail* (dedicated database). Staging data is a copy of the production branch made on the day the staging branch was created, so the figures match the oracle in `verification/oracle.md` only for the enterprise company.

**Before you start (once):** connect the staging URL `https://learn-mcp-step-18-staging.taha-mcp.workers.dev/mcp` in each client, sign in as a test user, and click Allow on each tool prompt yourself.

## The 31 tools

| # | Tool | Say this | You should see | C | D | G |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `describe_schema` | "How is the sales data organised?" | the tables and keys, in words | ☑ | ☐ | ☑ |
| 2 | `answer_business_question` | "Who are our top three customers by revenue in 2026?" | three names with revenue, no chart | ☑ | ☐ | ☑ |
| 3 | `list_orders` | "Show my 5 most recent orders" | the **orders table** widget | ☑ | ☐ | ☑ |
| 4 | `get_sales_summary` | "Show sales by month" | the **sales chart** widget, 12 bars for 2026 | ☑ | ☐ | ☑ |
| 5 | `create_order` **W** | "Order 2 of product 1 for customer 1 dated today" | "Created order N", with a total | ☑ | ☐ | ☑ |
| 6 | `compare_designs` | "Why did the old spreadsheet give two cities for one customer?" | both answers and the anomaly | ☑ | ☐ | ☑ |
| 7 | `list_company_members` | "Who is in my company?" | members with roles | ☑ | ☐ | ☑ |
| 8 | `list_my_companies` | "Which companies am I in?" | the company the client is connected to | ☑ | ☐ | ☑ |
| 9 | `get_company_settings` | "What are my company's settings?" | currency, threshold, fiscal year | ☑ | ☐ | ☑ |
| 10 | `update_company_settings` **W** | "Set the approval threshold to the same value it has now" | the settings, unchanged (this tool asks for no confirmation: it is reversible and audited) | ☑ | ☐ | ☑ |
| 11 | `invite_member` **W** | "Invite nobody@example.invalid as a member" | "Confirmation needed… Nothing was changed" | ☑ | ☐ | ☑ |
| 12 | `remove_member` **W** | "Remove nobody@example.invalid from my company" | "Confirmation needed", or "Not found." | ☑ | ☐ | ☑ |
| 13 | `search_sales_policy` | "What is our returns policy?" | an answer that cites a document and line | ◐ | ☐ | ◐ |
| 14 | `find_products` | "Which product suits washing clothes?" | a product from the catalogue, not general knowledge | ☑ | ☐ | ☑ |
| 15 | `add_policy_document` **W** | "Add a policy named Test with the text 'staging check'" | "Confirmation needed", or a saved document | ☑ | ☐ | ☑ |
| 16 | `show_order_form` | "Open the order form" | the **order form** widget | ☑ | ☐ | ☑ |
| 17 | `get_company_playbook` | "Show our sales playbook" | targets, terms and sign-off steps | ☑ | ☐ | ☑ |
| 18 | `update_company_playbook` **W** | "Update the playbook" with changed text | "Confirmation needed" first | ☑ | ☐ | ☑ |
| 19 | `add_to_draft` **W** | "Start a draft order: 1 of product 1" | the draft, with one line | ☑ | ☐ | ☑ |
| 20 | `view_draft` | "Show my draft order" | the same draft | ☑ | ☐ | ☑ |
| 21 | `clear_draft` **W** | "Clear my draft order" | an empty draft | ☑ | ☐ | ☑ |
| 22 | `submit_draft` **W** | add a line, then "that looks right, save it" | the order is saved, with a number | ☑ | ☐ | ☑ |
| 23 | `bulk_import_orders` **W** | "Import this CSV of orders" (two lines) | "Confirmation needed" first, then an import id | ☑ | ☐ | ☑ |
| 24 | `get_import_status` | "What is the status of that import?" | rows done, then finished | ☑ | ☐ | ☑ |
| 25 | `start_sales_report` **W** | "Start the 2026 sales report" | a run id, status started | ☑ | ☐ | ☑ |
| 26 | `get_report_status` | "How is that report?" | waiting for approval | ☑ | ☐ | ☑ |
| 27 | `approve_report` **W** | "Approve that report" | "Confirmation needed" first; do not confirm on production data you care about | ☑ | ☐ | ☑ |
| 28 | `generate_sales_report` / `confirm_sales_report` **W** | the task pair (clients without Tasks) | status, then the confirm step | ☑ | ☐ | ☑ |
| 29 | `show_task_status` | "Show the status of my report" | the **task status** widget | ☑ | ☐ | ☑ |
| 30 | `list_recent_events` | "What events happened recently?" | recent events for this company only | ☑ | ☐ | ☑ |

(Tools 28 count as two, which makes the 31.)

☑ = seen working by the person who ran it; ◐ = worked but the plan's expected result was not fully shown (see the results below); ☐ = not run yet. Column G was run on **production** on 30 December 2026 (see below). Column C (claude.ai) was run on production on 30 December 2026 in a second pass; D (Claude Desktop) was not run.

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
| claude.ai | 30 Dec 2026 | 30 / 31 called (row 13 partial, `confirm_sales_report` not called) | 4 / 4 | production, Stockroom Distributor (shared tier); details below |
| Claude Desktop | not run | | | claude.ai covers the Claude requirement; Desktop to be run if time allows |
| ChatGPT | 30 Dec 2026 | 30 / 31 called (row 13 partial, `confirm_sales_report` not called) | 4 / 4 | production, Enterprise Retail; details below |

## Results: ChatGPT on production (30 December 2026)

Server: `https://learn-mcp-step-18.taha-mcp.workers.dev/mcp`, version `d0ccd5b1` at 100%. ChatGPT custom MCP server "Stockroom Production", connected to *Stockroom Enterprise Retail*. Each chat had the plugin chip attached, and the server log (`wrangler tail`) shows a matching `tool_call` for every tool below (48 lines in the run, counted by `tool`, `result` and `reason` only, no ids).

What I did differently from the plan: it says "run on staging"; the step needs **production**, so all rows ran on production. The user clicked **Allow** on ChatGPT's own approval card for the write tools; the server's confirmation came after that.

| Row | Result | Notes |
| --- | --- | --- |
| 1-4, 6-9, 14, 16, 17, 20, 24, 26, 30 | pass | reads; 3 = orders table widget, 4 = sales chart widget, 16 = order form widget (opening it saved nothing) |
| 5 `create_order` | pass | created order **#212** (customer 1, product 1, qty 2, dated 30 Dec 2026) |
| 10 `update_company_settings` | pass | first try ChatGPT read the value and made no call ("already set"); second try with the tool named saved threshold 5,000 again; nothing changed |
| 11 `invite_member` | pass | server said "Confirmation needed… Nothing was changed"; I did not confirm |
| 12 `remove_member` | pass | "Confirmation required", not confirmed |
| 13 `search_sales_policy` | **partial** | Enterprise Retail has no policy documents, so it abstained (correct, but the plan expects a citation). Claude on Distributor abstained too (see below) |
| 15 `add_policy_document` | pass | confirmation first, not confirmed |
| 18 `update_company_playbook` | pass | confirmation first, not confirmed |
| 19-22 draft flow | pass | add line, view, clear (left the draft empty), then add + submit saved order **#213** (customer 1, 1 pen pack, 30 Dec 2026) |
| 23 `bulk_import_orders` | pass | confirmation first, then import accepted (2 rows, 1 batch) |
| 24 `get_import_status` | pass | finished, 2 of 2 imported, 0 failed: the queue consumer works on production |
| 25-26 report | pass | run started, then "awaiting approval" (214 orders, 10,729.30) |
| 27 `approve_report` | pass | "Confirmation needed"; **not confirmed**, so nothing was published |
| 28 `generate_sales_report` | pass | second run started, not confirmed; `confirm_sales_report` not called |
| 29 `show_task_status` | pass | task status widget opened, "awaiting_approval" |

**Must hold:** (1) a company id ChatGPT was asked about was never sent: the tools take no company id, so there was nothing to probe from this client; the cross-tenant suite covers it; (2) every confirmation tool stopped at "nothing changed" until a yes (the import after the yes); (3) untrusted-text notice: not shown by this run (no row returns customer text with the notice), covered by the unit tests only; (4) no other company's data appeared; (5) tool list 31: not counted in ChatGPT's UI by me; the server log shows calls to 30 distinct tools.

**Open observation.** The server log has one `bulk_import_orders` line with `result: error, reason: failed` between two `needs_confirmation` lines and the final `ok`. The user saw one confirmation and one success. The line has no error text, so I do not know the cause (it is the generic "tool threw" path). To be looked at in a follow-up change; the import itself finished correctly.


- On row 29 ChatGPT first answered in text from the report-status tool; it opened the task status widget only when the prompt named the widget.
- ChatGPT shows its own **Allow** card before any write tool, on top of the server's confirmation.
- Amounts in the sales chart widget show `$` although the company currency is PKR (the report text uses PKR). Minor, noted.

## Results: claude.ai on production (30 December 2026)

Run by hand by the user in Incognito, connected to *Stockroom Distributor* (shared tier, currency EUR). Same server and version as above. The tail log has 53 `tool_call` lines, covering 30 distinct tools; every tool chip in Claude has a matching line.

| Row | Result | Notes |
| --- | --- | --- |
| 1-4, 6-9, 14, 16, 17, 20, 24, 26, 30 | pass | 3 = orders table widget with "Next page"; 4 = sales chart widget with month/product/customer buttons (13 bars, because the 2037-dated order adds one; footer total 10,697.10 matched the bars at that time); 16 = order form widget, nothing saved |
| 5 `create_order` | pass | created order **#213** (customer 1, product 1, qty 2, total 4.40) |
| 10 `update_company_settings` | pass | first try Claude read the value and made no call; second try naming the tool saved threshold 5,000 again, no confirmation step |
| 11, 12, 15, 18, 27 | pass | each stopped at "Confirmation needed… nothing has changed"; not confirmed |
| 13 `search_sales_policy` | **partial** | Distributor has no returns policy document either, so it abstained; no citation shown in either client |
| 19-22 draft flow | pass | draft started, shown from another chat, cleared (this also dropped the earlier pen line), then saved as order **#214** (customer 1, 1 pen pack, 2.2) |
| 23 `bulk_import_orders` | pass | confirmation first; after "yes" 2 orders created (#215 and #216 in the event list) |
| 24 `get_import_status` | pass | finished, 2 of 2 rows, 0 failed |
| 25 `start_sales_report`, 26 | pass | report built, awaiting admin approval: 215 orders, 10,711.5 |
| 28 `generate_sales_report` | pass | second run, awaiting_approval, not confirmed |
| 29 `show_task_status` | pass | text answer first; the task status widget opened when the prompt named it |

**Must hold, in Claude:** confirmation tools changed nothing until a yes; no other company's data appeared (Claude names a different company, currency EUR, 12 customers, playbook in USD with its own terms); "Not found." was not exercised from Claude; the untrusted-text notice was not shown (no row returns outside text).

**Row 13 retry (user, after the plan):** the user added a policy "Returns" (one rule, 14 days with the receipt) in Distributor, confirmed with a yes. The search straight afterwards found no match (the passage may not be searchable yet); a retry a few minutes later in a new chat also found no match ("the search found no matching rule"). Cause not investigated: the server abstains below a cosine similarity of 0.6 (`src/embedder.ts`), so a one-line document may score under it, or the passage may not have been indexed. Row 13 therefore stays **partial** in both clients. Follow-up: query with the document's own words and check the passage row.

**Changes this run made to the Distributor company:** orders #213, #214, #215, #216; one more unapproved 2026 report run (two in all); the threshold saved again at 5,000 (no change); a draft started and cleared; later, the Returns policy document (above). Nothing was invited, removed, added as a policy or published.

### Differences between clients

- Claude marks every confirmation step with "1 failed" / "Failed" on the tool chip (the server logs these as `needs_confirmation`, not errors). ChatGPT shows them as normal answers. A reader who expands the chip in Claude sees the confirmation message; this looks alarming and may be worth reporting to the people who own the Claude client, not changed in this server.
- ChatGPT showed its own **Allow** card before each write; Claude showed none in this session (the tools were already allowed).
- Both clients answered rows 10 and 29 in text first and needed the tool or widget named. Neither changed data on the unprompted try.
- Language: Claude answered row 11 in Roman Urdu, matching the user's recent chats; the server's text is English.
- Claude's confirmation text is its own wording of the server's message; ChatGPT draws a "Confirmation required" card.
- The server log showed a `bulk_import_orders` `error/failed` line in the ChatGPT run only; the Claude run had none (see the open observation above).
- Row 7 (members) and some Claude answers mention private details; those screenshots are not in the repo.
