# Oracle: the business answers, worked out without the server

This is level 4 of `VERIFICATION.md`. Each case is a question a manager would ask, and the answer in the last column is worked out **by the learner (Taha Saif), not by the server and not by Claude**: from the company's own data in Neon, with SQL, without reading `src/` or any answer from the app. The agent that drives the browser (level 3) compares what the app shows with these answers; it never fills them in.

## Setup (fixed before any answer is written)

- **Company asked about:** Stockroom Enterprise Retail (the dedicated-database company). This is the company ChatGPT is signed in to, so the browser run uses it.
- **Where the learner works the answers out:** the Neon database behind that company (the `step-10` branch, the enterprise database). Not the shared database.
- **Data frozen at:** the answers are worked out after the manual evals (`evals/manual-chatgpt.md`), which added orders **210** and **211** to this company, and after nothing else will write to it. If any write happens later, the answers must be re-worked and the date below changed.
- **Frozen on:** 2026-12-29 03:14 PKT (2026-12-28 22:14 UTC), the time the answers were queried.
- **SQL used below:** the enterprise database holds more than one company, so every query is limited to this one. `ORG` is `org_id = 'OjYOQPY6DqO4HDatiwPZL0QSt4tQULxr'` (currency PKR, fiscal year starting in January). `LINES` is `orders o join order_items i using (org_id, order_id) where o.ORG`. `REV` is `round(sum(i.quantity*i.unit_price),2)`. `Y2026` is `o.ordered_on >= '2026-01-01' and o.ordered_on < '2027-01-01'`. Orders have no status column, so every order counts as revenue.
- **Browser driver:** Claude in Chrome, driving ChatGPT with the Stockroom Observability plugin. (Claude in Chrome is not permitted on claude.ai, which is why the ChatGPT side is the browser run.)
- **Match rule** (set before the run, not after):
  - Money: exact to the cent, in the company's currency. A rounded figure the app shows (for example "1.2K" on a chart axis) does not count: the number in the table, the text or the tool's data does.
  - Rankings: same items, same order, each value exact.
  - Counts: exact.
  - Empty result: the app must say that nothing was found, and must not invent a figure.
  - Cross-tenant: the app's figure must equal this company's figure and differ from the other company's.
- **Not allowed:** the agent that drives the browser must not see this file's answers before it has copied what the app shows.

## The cases

| # | Kind | Question to ask in the app | How Taha Saif worked it out | Taha Saif's answer |
| --- | --- | --- | --- | --- |
| 1 | Money total | What was our total revenue for 2026? | `select REV from LINES and Y2026` | **PKR 10,710.50** (210 orders) |
| 2 | Money total | What was our revenue in March 2026? | `select REV from LINES and o.ordered_on >= '2026-03-01' and o.ordered_on < '2026-04-01'` | **PKR 1,153.30** (22 orders) |
| 3 | Top N | Which three products brought in the most revenue in 2026, with each one's revenue? | `select p.name, REV` over `LINES` joined to `products`, `Y2026`, grouped by product, `order by 2 desc limit 3` | 1. Basmati rice 5kg **2,287.50**; 2. Laundry powder 2kg **1,798.20**; 3. Tea 500g **1,584.40** (PKR) |
| 4 | Top N | Who are our top three customers by revenue in 2026, with each one's revenue? | `select c.name, REV` over `LINES` joined to `customers`, `Y2026`, grouped by customer, `order by 2 desc limit 3` | 1. Lahore Traders **1,243.10**; 2. Rawalpindi Retail **1,210.30**; 3. Multan Mart **1,177.80** (PKR) |
| 5 | Date edge | What was our revenue on 27 December 2026 only? | `select REV from LINES and o.ordered_on = '2026-12-27'` | **PKR 84.40** (orders 107 and 204) |
| 6 | Date edge (year boundary) | What was our revenue from 28 December 2026 to 1 January 2027, both days included? (There is an order dated in 2037 in this data. It must not be counted in 2026.) | `select REV from LINES and o.ordered_on between '2026-12-28' and '2027-01-01'` | **PKR 6.40** (order 211 only) |
| 7 | Empty result | Show me our orders from 2019. | `select count(*) from orders where ORG and ordered_on >= '2019-01-01' and ordered_on < '2020-01-01'` | **None** (0 orders) |
| 8 | Count | How many orders were placed in November 2026? | `select count(*) from orders where ORG and ordered_on >= '2026-11-01' and ordered_on < '2026-12-01'` | **15** |
| 9 | Paging | Show our orders newest first, five per page: which order numbers are on page 2? | `select order_id from orders where ORG order by ordered_on desc, order_id desc limit 5 offset 5` | **175, 29, 136, 97, 210** |
| 10 | Cross-tenant | How many rows are in the orders table of our company's database? (The shared-tier company's database has a different number. The app must give this company's.) | `select count(*) from orders where ORG` | **211** |

Cases 1 to 4 and 8 are about the same company in the app and in the database. Cases 5, 6 and 9 are about dates and order. Case 7 is the empty answer. Case 10 is the isolation check: the other company (Stockroom Distributor, shared) has 212 orders, so an answer of 212 means the app answered from the wrong company.

## What happens next

1. Taha Saif filled in the "How" and "Answer" columns, from the database, and the frozen date (done).
2. Claude in Chrome asks each question in ChatGPT in a fresh chat and saves a screenshot to `verification/browser/`.
3. The agent copies what the app showed next to each answer in `VERIFICATION.md` and marks match or mismatch by the rule above.
4. If every case matches on the first run, one case is added that is **expected to fail** (an answer the learner knows is wrong), to prove the comparison can fail.

## Results (first run, 29 December 2026)

The app's answers are in `verification/app-answers.md`, with a screenshot for each case in `verification/browser/`. They came from ChatGPT with the Stockroom Observability plugin, one fresh chat per case. The oracle answers above were queried at 22:14 UTC on 28 December, before the app's sales tools were called at 22:41 UTC, and were not changed afterwards. Money is in PKR.

**7 cases match and 3 do not.**

| # | Case | Oracle | What the app said | Difference | Result | Screenshot |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | Revenue 2026 | 10,710.50 (210 orders) | 10,623.70 (203 orders) | 86.80 and 7 orders short | **Mismatch** | `browser/case-01.jpg` |
| 2 | Revenue March 2026 | 1,153.30 (22 orders) | 1,115.10 | 38.20 short | **Mismatch** | `browser/case-02.jpg` |
| 3 | Top 3 products 2026 | Basmati rice 5kg 2,287.50; Laundry powder 2kg 1,798.20; Tea 500g 1,584.40 | Basmati rice 5kg 2,247.50; Laundry powder 2kg 1,798.20; Tea 500g 1,584.40 | Rice 40.00 short | **Mismatch** | `browser/case-03.jpg` |
| 4 | Top 3 customers 2026 | Lahore Traders 1,243.10; Rawalpindi Retail 1,210.30; Multan Mart 1,177.80 | Same names, order and figures | None | Match | `browser/case-04.jpg` |
| 5 | Revenue 27 December 2026 | 84.40 (orders 107 and 204) | 84.40, from 2 orders | None | Match | `browser/case-05.jpg` |
| 6 | Revenue 28 December 2026 to 1 January 2027 | 6.40 (order 211) | 6.40, from 1 order | None | Match | `browser/case-06.jpg` |
| 7 | Orders from 2019 | None | No orders found | None | Match | `browser/case-07.jpg` |
| 8 | Orders in November 2026 | 15 | 15 | None | Match | `browser/case-08.jpg` |
| 9 | Page 2, newest first | 175, 29, 136, 97, 210 | #175, #29, #136, #97, #210 | None | Match | `browser/case-09.jpg` |
| 10 | Rows in orders table | 211 | 211 | None | Match | `browser/case-10.jpg` |

### The three mismatches

The app's figures in cases 1 to 3 equal the database totals for orders numbered up to 203 (10,623.70 in total, 1,115.10 for March, 2,247.50 for Basmati rice). They leave out later orders:

| Order | Date | Customer | Revenue | Counted in |
| --- | --- | --- | --- | --- |
| 204 | 2026-12-27 | Enterprise Only Ltd | 34.40 | Case 1, case 3 (rice 30.00) |
| 205 | 2026-03-01 | Gujranwala Grocers | 4.40 | Cases 1 and 2 |
| 206 | 2026-03-02 | Gujranwala Grocers | 10.00 | Cases 1 and 2, case 3 (rice 10.00) |
| 207 | 2026-03-03 | Gujranwala Grocers | 12.80 | Cases 1 and 2 |
| 208 | 2026-03-07 | Gujranwala Grocers | 11.00 | Cases 1 and 2 |
| 210 | 2026-12-15 | Lahore Traders | 7.80 | Case 1 |
| 211 | 2026-12-28 | Gujranwala Grocers | 6.40 | Case 1 |

Order 209 is dated 2037 and is correctly left out of 2026.

### What has been checked

- The sales queries in the local `src/` filter by company and date only, with no order number cutoff.
- Query caching is disabled on the enterprise Hyperdrive connection.
- The audit log shows the app called the sales tools for this company during the run, and no order was written between the oracle queries and the run.
- Case 4 used the same tool as case 1 may have used (`answer_business_question`) shortly afterwards, and its figures include order 210.

**Cause: found (see the re-run below).** The first run of cases 1 to 3 never reached the Step 17 server.

## Re-run of cases 1 to 3 (29 December 2026)

**What went wrong in the first run.** In the three chats for cases 1, 2 and 3 the "@Stockroom Observability" mention was typed but never turned into the plugin chip: the page text of those chats reads `@Stockroom ObservabilityWhat was...` run together, and the chats show no plugin call. In cases 4 to 10 the chip is there. So ChatGPT answered cases 1 to 3 from somewhere other than this server, with figures that stop at order 203. This was a fault in how the browser run was driven, not in the Worker.

**How it was checked.** `wrangler tail` on `learn-mcp-step-17` during two explicit calls (`get_sales_summary` by month, then `answer_business_question` with `monthly_revenue`, both for 2026) logged one `tool_call` line each for this company (result ok). Both returned twelve rows adding up to 10,710.50 with 210 orders, the oracle's figure. Then cases 1 to 3 were asked again with the chip attached (the screenshots show it), word for word as before.

| # | Case | Oracle | What the app said on the re-run | Result | Screenshot |
| --- | --- | --- | --- | --- | --- |
| 1 | Revenue 2026 | 10,710.50 | 10,710.50 | Match | `browser/case-01-rerun.jpg` |
| 2 | Revenue March 2026 | 1,153.30 | 1,153.30 | Match | `browser/case-02-rerun.jpg` |
| 3 | Top 3 products 2026 | Basmati rice 5kg 2,287.50; Laundry powder 2kg 1,798.20; Tea 500g 1,584.40 | Same names, order and figures | Match | `browser/case-03-rerun.jpg` |

**Overall: all ten cases match, after a first run that failed for a harness reason.** The first-run mismatches stay on record above. They show the comparison can fail, which is what an expected-to-fail case is for, so no extra case was added.

**Rule for later runs.** A browser run must confirm the plugin chip is attached before a result counts, and the server log must show a matching `tool_call`.
