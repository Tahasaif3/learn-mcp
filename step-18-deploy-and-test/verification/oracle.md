# Oracle: the business answers, worked out without the server

This is level 4 of `VERIFICATION.md`. Each case is a question a manager would ask, and the answer in the last column is worked out **by the learner (Taha Saif), not by the server and not by Claude**: from the company's own data in Neon, with SQL, without reading `src/` or any answer from the app. The agent that drives the browser (level 3) compares what the app shows with these answers; it never fills them in.

## Setup (fixed before any answer is written)

- **Company asked about:** Stockroom Enterprise Retail (the dedicated-database company). This is the company ChatGPT is signed in to, so the browser run uses it.
- **Where the learner works the answers out:** the Neon database behind that company (the `step-10` branch, the enterprise database). Not the shared database.
- **Data frozen at:** the answers are worked out after the manual evals (`evals/manual-chatgpt.md`), which added orders **210** and **211** to this company, and after nothing else will write to it. If any write happens later, the answers must be re-worked and the date below changed.
- **Frozen on:** 2026-12-29 03:14 PKT (2026-12-28 22:14 UTC), the time the answers were queried.
- **SQL used below:** the enterprise database holds more than one company, so every query is limited to this one. `ORG` is `org_id = 'OjYOQPY6DqO4HDatiwPZL0QSt4tQULxr'` (currency PKR, fiscal year starting in January). `LINES` is `orders o join order_items i using (org_id, order_id) where o.ORG`. `REV` is `round(sum(i.quantity*i.unit_price),2)`. `Y2026` is `o.ordered_on >= '2026-01-01' and o.ordered_on < '2027-01-01'`. Orders have no status column, so every order counts as revenue.
- **Browser driver:** Claude in Chrome, driving ChatGPT with the Stockroom Staging plugin (Step 18 run on staging; Step 17 used the Stockroom Observability plugin). (Claude in Chrome is not permitted on claude.ai, which is why the ChatGPT side is the browser run.)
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

## Results (Step 18, staging, 29 December 2026)

The Step 17 results (a first run with three harness mismatches, then a re-run) are in Step 17's copy of this file. This is the Step 18 run, on **staging**: `https://learn-mcp-step-18-staging.taha-mcp.workers.dev/mcp` (version `4fbcf6aa`), driven in ChatGPT with the **Stockroom Staging** plugin, one fresh chat per case. My answers above were written on 2026-12-29 at 03:14 PKT, before this run, and were not changed. The app's answers are in `verification/app-answers.md`, with a cropped screenshot per case in `verification/browser/`.

**Why the oracle company can run on staging.** Staging has no dedicated-tier database (Cloudflare Free plan limit, gap G2). So the company's rows (categories, products, customers, 211 orders, order items, settings, playbook) were copied from its enterprise database into the `step-18-staging` Neon branch's shared database, and that company's `tenants` row there says shared tier. The production branch was not touched. Totals were checked equal after the copy (211 orders, 10,714.90 across all years).

**10 of 10 cases match on the first run.**

| # | Case | Oracle | What the app said | Result | Screenshot |
| --- | --- | --- | --- | --- | --- |
| 1 | Revenue 2026 | 10,710.50 (210 orders) | 10,710.50 | Match | `browser/case-01.jpg` |
| 2 | Revenue March 2026 | 1,153.30 (22 orders) | 1,153.30 | Match | `browser/case-02.jpg` |
| 3 | Top 3 products 2026 | Basmati rice 5kg 2,287.50; Laundry powder 2kg 1,798.20; Tea 500g 1,584.40 | Same names, order and figures | Match | `browser/case-03.jpg` |
| 4 | Top 3 customers 2026 | Lahore Traders 1,243.10; Rawalpindi Retail 1,210.30; Multan Mart 1,177.80 | Same names, order and figures | Match | `browser/case-04.jpg` |
| 5 | Revenue 27 December 2026 | 84.40 (orders 107 and 204) | 84.40, 2 orders | Match | `browser/case-05.jpg` |
| 6 | 28 Dec 2026 to 1 Jan 2027 | 6.40 (order 211) | 6.40, 1 order | Match | `browser/case-06.jpg` |
| 7 | Orders from 2019 | None | No orders found | Match | `browser/case-07.jpg` |
| 8 | Orders in November 2026 | 15 | 15 | Match | `browser/case-08.jpg` |
| 9 | Page 2, newest first | 175, 29, 136, 97, 210 | 175, 29, 136, 97, 210 | Match | `browser/case-09.jpg` |
| 10 | Rows in orders table | 211 | 211 | Match | `browser/case-10.jpg` |

**Rule from Step 17, applied.** A result counts only if the plugin chip is attached and the server log shows a matching `tool_call`. Two chats had no chip (the mention ran together with the question, or was sent alone) and were discarded and asked again. `wrangler tail learn-mcp-step-18-staging` during the run logged 18 `tool_call` lines, all result `ok`, all for this company: `answer_business_question` 9, `list_orders` 5, `get_sales_summary` 3, `describe_schema` 1. (More than ten because discarded and repeated chats also called the server.)

**What this does not show.** The comparison on staging is of a copy of the company's data, not of the enterprise database. Case 10's "211, not 212" distinguishes this company from the shared company on the same Neon branch, but staging has no second database, so it is not a test of the dedicated tier. The cross-tenant suite is the proof of isolation.

No case was expected to fail this time. The Step 17 first run already showed the comparison can fail.

## Production writes made by the cross-client run (30 December 2026)

The ChatGPT run of `TEST-PLAN.md` on production wrote to the oracle company (Stockroom Enterprise Retail). The answers above (the user's, frozen 29 December 2026) are **not changed**; the app now differs from them for these reasons, and the staging check above (a copy of the frozen data) stays valid:

- order #212 (customer 1, product 1, quantity 2, dated 30 Dec 2026) from `create_order`;
- order #213 (customer 1, product 1, quantity 1, dated 30 Dec 2026) from `submit_draft`;
- two orders from a CSV import (customer 1 product 1, customer 2 product 2, quantity 1 each, dated 30 Dec 2026);
- two 2026 report runs, not approved or published; the threshold saved again at the same value.

Production now shows 2026 revenue 10,729.30 and 214 orders in the report (the oracle: 10,710.50 and 210). Re-freezing the oracle on the new data is the user's decision and their own answers.
