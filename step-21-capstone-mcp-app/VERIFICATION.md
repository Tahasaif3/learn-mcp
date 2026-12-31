# Verification: Stockroom Inventory, 31 December 2026

**Name:** Taha Saif

Commit: *(filled in after I commit; I tag `step-21-done` on it)*. Production Worker `learn-mcp-step-21` version `14b1f5e8`, staging `learn-mcp-step-21-staging` version `a95f9e49`. The browser run at level 3 was on an earlier production version (`74ed40f4`), before a count took `counted_total`.

| Level | What ran | Result | Evidence |
| --- | --- | --- | --- |
| 1. Source code | `tsc --noEmit` (server and widgets), `npm run check:architecture` (rules A1 to A5), my review of the diff | pass | `ARCHITECTURE.md`, `scripts/check-architecture.sh`, `test/architecture.test.ts` |
| 2. Automated tests | the whole suite in the Workers runtime: 17 files, 250 tests, including the cross-tenant suite (23), security (54), billing (21 + 33), purchase orders (14 + 4 + 1) and the eval-set checks | 250 of 250 pass | the run on 31 December 2026; per-file counts below |
| 3. Browser | Claude in Chrome drove ChatGPT with the deployed connector, signed in by me as a manager of the retailer company | 7 of 7 prompts as expected (see below) | `TEST-PLAN.md`, `chatgpt.png`; Claude run: see `claude.png` |
| 4. Domain | eight oracle cases, worked out by me in the Neon SQL editor (queries written with Claude's help, run and read by me), compared with what Claude (claude.ai) showed | 8 of 8 match; case 6 matched only after a fix (first run partial) | `verification/oracle.md`, `oracle-worksheet.md`, `app-readings.md` |

## Level 1: source code

- **Typecheck:** `tsc --noEmit` is clean for the Worker and for the widgets (`tsc -p widgets`).
- **Architecture check:** five rules, checked by a script and by `test/architecture.test.ts` (A1 only `db.ts` talks to Postgres and sets the tenant; A2 no Workers KV anywhere; A3 a Durable Object is reached only through `user-state-client.ts`; A4 secrets are read from the environment in three files only; A5 no tool input names a company or a person; tool modules never import the confirmation, scope or audit code). It passes.
- **My review of what changed in this step:** the purchase-order tools (`src/po-tools.ts`), the Workflow (`src/po-workflow.ts`), the draft Durable Object (`src/user-state.ts`) and the company settings, now in Postgres and no longer in KV.
  - One rule changed in the same commit as the code: A2 used to say how KV may be used, and now says KV is not used. `ARCHITECTURE.md` records it.

## Level 2: automated tests

| File | Tests | What it covers |
| --- | --- | --- |
| `test/tenancy/cross-tenant.test.ts` | 23 | two companies; one never sees the other's products, suppliers, orders, drafts, approvals, plan or members, through every tool |
| `test/security.test.ts` | 54 | the risks R1 to R17 of `SECURITY.md`: bad tokens, scope and role, confirmations and their replay, injection in supplier and order notes, rate limits, secrets in logs |
| `test/inventory.test.ts`, `inventory-math.test.ts` | 20 + 10 | stock is the sum of movements, a sale below zero is refused, low-stock and suggested quantities, KPIs |
| `test/po.test.ts`, `po-workflow.test.ts`, `po-expiry.test.ts` | 14 + 4 + 1 | draft over several messages, submit once (a repeat does not make a second order), above or at the threshold, approve and reject, a demoted approver or a removed maker stops the order, delivery counted once, reminders, the seven-day expiry |
| `test/user-state.test.ts` | 23 | the draft Durable Object and its rate limit |
| `test/billing.test.ts`, `billing-math.test.ts` | 21 + 33 | plans, the heavy meter for submit and approve, the Stripe webhook |
| `test/observability.test.ts` | 11 | the log line and spans, and that nothing private is logged |
| `test/evals.test.ts` | 3 | the 25-prompt set is well formed, matches the published tools (a snapshot, `evals/tools.json`), and every expected tool exists |
| `test/widgets.test.ts`, `rls.test.ts`, `tenant.test.ts`, `auth.test.ts`, `architecture.test.ts` | 3 + 2 + 11 + 10 + 2 | the four screens build and hold no script from outside, row-level security, the tenant helper, sign-in |

- **Totals:** 17 files, 250 tests, 250 passed (239 in the one shared run, which lost `tenant.test.ts` to a runner "internal error" that was not a failed test; that file's 11 passed on their own right after). The database tests use a Neon test branch (`step-20`), never production data.
- **Live eval (the tools are really called):** **11 of 12** read-only prompts passed (31 December 2026, production `learn-mcp-step-21`, `claude-sonnet-5-6`; `scripts/evals-live.ts`, results in `evals/results-live.md` and `.json`). The model picks a tool, the tool is called on the deployed server as a signed-in test user, and the result is checked against the seeded demo distributor (stock value 21,541, 6 low products, approval limit 500 USD, orders pending and sent, and so on). The one miss is **prompt 3** ("how many of the M10 hex bolts do we have left, and what moved in the last few days?"): the model chose `list_products` instead of `get_stock_level` in both full runs after the history was fixed (the first run failed on the bad history instead), so the second half of the question would go unanswered. I did not reword the tool descriptions to make it pass. The same prompt missed once in the choice eval before I reworded `get_stock_level`, so the weakness is real. **How I got to 11:** the first live run was 9 of 12, and all three misses turned out to be faults in my eval, not in the server: my check for prompt 5 demanded a suggestion for every low product (a product already on an open order correctly gets none), and prompts 2 and 3 carried an earlier conversation written for another catalog (a supplier and an M10 SKU the seeded company does not have, and ids numbered in another company, which the server rightly refused). I fixed the checks and rebuilt those two histories from the live company's own data, then reran. **What it does not cover:** the write prompts (stock changes, purchase orders, approvals, invitations, upgrades) are not run live; they are covered by the tests and by the hand runs in `TEST-PLAN.md`. All prompts run as one admin test user, so manager and staff are not told apart. The test account (an `@example.test` address) lives in the real sign-in database and its company on the production database.
- **Eval of tool and screen choice:** **25 of 25** (31 December 2026, `claude-sonnet-5-6`); the release gate of 25 **passes**. The first run scored 21 and the second 23. Between runs, `record_stock_movement` took a counted total for a count, the descriptions of `get_stock_level` and `submit_purchase_order` were reworded, and prompts 2, 3 and 14 were given the earlier conversation (prompt 2 no longer accepts `list_suppliers`). Because tools and cases changed after I saw the failures, the scores are not a like-for-like comparison. The full test suite was rerun on the final code (after the descriptions, the count change and the `out_of_stock` filter): 250 of 250 passed (see Totals).
- **A quirk I know about:** the purchase-order tests live in three files, not one. One large file crashed the test runner's worker at the very end although every test in it passed, so I split it. Nothing is skipped.

## Level 3: the running app in a browser

- **Tool and why:** Claude in Chrome, driving ChatGPT with the deployed connector. It runs in my own Chrome with my sign-in, and ChatGPT is a client the grader can also open. It could not drive claude.ai (the extension refuses that site), so the Claude run is mine, by hand, in an Incognito window.
- **Who I was:** one real test user, a manager of the retailer company (`Stockroom Enterprise Retail`, which sits on its own database). I did not use any real customer data.
- **What the agent was not allowed to do:** type a password, or click ChatGPT's own permission cards. I signed in and clicked.
- **What it saw** (copied from the screens, not judged):

| # | Prompt | What the screen showed | Result |
| --- | --- | --- | --- |
| 1 | "how are we doing in the stockroom?" | three screens: a **stock table** of 6 products to reorder, a **purchase orders** card (order 1 waiting, order 2 sent) and the **stock summary** (stock value 4,115.60, 499 units, 25 products, 614 sold in 30 days, 6 low) | pass |
| 4 to 5 | "start a purchase order for Cairo Homeware Imports, add the suggested 90 large candles, and show me the draft" | **purchase orders** screen: total 261.00, "within 500.00 it is sent without a manager's approval" | pass |
| 6 | "submit that draft order" | order 3 approved and sent to the supplier, approval required: No | pass |
| 7 | "start a purchase order for Delta Kitchenware, add 100 frying pans 24 cm, then submit it" | order 4, total 790.00, above the 500 threshold: "A manager must approve this order", status pending approval, nothing sent | pass |
| 9 | "approve purchase order 1" | the server asked first (order, supplier, 1,432.00 total); after my "yes" it was approved and sent | pass |
| 10 | "the goods for order 3 arrived" | large candles 20, +90, now 110; order marked received | pass |
| 13 | "what plan are we on?" | the **plan** screen: Free, 20 of 500 calls, 3 of 20 heavy calls | pass |
| 14 | "we counted 31 hand towels (R-TXT-TWS) on the shelf, record that count" (after production `14b1f5e8`) | **First try failed:** ChatGPT looked up the stock, worked out +1 itself and the server refused the call; nothing changed. ChatGPT was still using the tool list from before the redeploy. After I refreshed the connector, the same prompt recorded a count: 30 before, 31 after, a +1 `count` movement, and the screen said it was still low (reorder point 40). | pass after a connector refresh |

- **Server log for the same calls** (`wrangler tail`, no tool arguments in it): `list_products` ok 620 ms, `get_purchase_order_status` ok 853 ms, `get_stock_level` ok 699 ms, and `approve_purchase_order` with `result: needs_confirmation` in 140 ms. The company and person ids are in the real lines and left out here.
- **What failed and what I changed:**
  - The plan screen still said "reports, imports, search by meaning" for heavy calls, a leftover of Step 20. I changed the label and the tool text, redeployed, and ChatGPT showed the new label after I refreshed the connector.
  - ChatGPT keeps its own copy of a screen until the connector is refreshed. That is a client behaviour, not a server fault.
- **The agent's runs changed the data.** Orders 3 and 4 exist, order 1 was approved, and the large candle stock is 110 in the retailer company. The oracle must use a company state I freeze first (`verification/oracle.md`, Setup).

## Level 4: domain verification

**Oracle:** `verification/oracle.md`. Eight cases for the company `Stockroom Distributor (shared)`, frozen at 31 December 2026 11:43:27 UTC. Each answer comes from a read-only SQL query that **I ran myself** in the Neon SQL editor (branch `step-10`) and read. Claude helped write the queries, so this is not a fully independent check, and Claude had read the app's code. The results are in `verification/oracle-worksheet.md` as they were returned. Match rule, set before the run: counts exact, money exact to the cent, lists hold the same items, a ranking keeps its order.

**What the app showed:** `verification/app-readings.md`, copied from claude.ai (Sonnet 5.6) as a manager of the same company. Claude (the agent) had read the oracle before it wrote the readings file, so the rule "copy the app before seeing the answers" was not met; the readings are copied as shown.

| # | Case | Oracle (mine) | App showed | Result |
| --- | --- | --- | --- | --- |
| 1 | Money total | 21,541.00; 2,847 units; 25 products | 21,541.00; 2,847; 25 | match |
| 2 | Top 3 sold, 30 days | D-STL-08 450; D-STL-10 442; D-CEM-50 382 | Rebar 8 mm 450; Rebar 10 mm 442; Portland cement 382 | match (the order and the numbers agree; Claude said "since 1 December" where my window was 30 days up to 11:43 on 31 December) |
| 3 | Date edge | One sale of 130 on 28 December; the 126 sale on 19 December is outside the window | One movement in the last 7 days: a sale of 130 bags on 28 December | match |
| 4 | List | One: D-PNT-MAG (22 on hand, reorder point 25) | One row: D-PNT-MAG, 22, 25, Low | match |
| 5 | Cross-tenant | Nothing visible (0 rows) | "No product with the SKU R-TXT-TWS in Stockroom Distributor's records"; no retailer data | match |
| 6 | Empty result | None out of stock (0) | First run: text "None… out of stock" over a table of the six low-stock products. **After I added an `out_of_stock` filter** (production `74f3663d`): "Stock (0), no products match" and "Nothing is out of stock right now." | **match after the fix** (first run: partial) |
| 7 | Status list (acceptance test 4) | PO 1 Karachi Steel Mills 4,640.00 waiting for a manager; PO 2 Gulf Fasteners 2,780.00 sent; no other orders | Table of two orders: #1 Karachi Steel Mills, waiting for approval, 4,640.00; #2 Gulf Fasteners, sent, 2,780.00; Claude said the same in words | match |
| 8 | Setting (acceptance test 5) | Approval threshold 500.00 USD, manager approves above it | "Any purchase order with a total above USD 500 needs a manager's approval before it's sent" | match |

**What this level found**
- **Case 6.** First run: the words were right but the screen listed the six low-stock products, because `list_products` had no out-of-stock filter. I added `out_of_stock` to `list_products` (with a new test) and deployed it (production `74f3663d`). The rerun, in a new chat after refreshing the connector, showed no products and said nothing is out of stock. The other five cases were not rerun after this deploy.
- **Cases 7 and 8** were added after the classmate's acceptance tests were set, because tests 4 and 5 had no oracle case. Both matched on the first run. Both were read on 31 December 2026 at 12:48 UTC and shown to me at about 17:50 local time; no order was created or approved in between that I know of.
- **Case 2.** There is no tool that ranks sales. Claude assembled the ranking itself from product lists and stock movements, and the result happened to agree with my SQL. `get_stock_level` returns only the ten most recent movements per product, so on a longer history this could come out wrong. It agreed here because each product has three sale movements.

**What was not compared:** the tool's structured result (level 2 style, over MCP) for each case. I compared what the app showed to a person, not the raw tool output.

**The oracle's cases and the client's acceptance tests:** the first six cases were picked before the five acceptance tests were set, and cases 7 and 8 were added to cover tests 4 and 5. My classmate accepted the tests as written and reported all five as passed (31 December 2026). The mapping is in `NOTES.md`: tests 3, 4 and 5 are fully covered, tests 1 and 2 only partly.

## What this does not prove

- **No staff user at level 3.** The refusals for a staff member (approving an order, a sale larger than the stock) are proven only at level 2, by tests.
- **Claude at level 3** is my own hand run, recorded in `TEST-PLAN.md` and `claude.png`, not driven by an agent.
- **Staging** was deployed and passes the smoke test (the server answers 401 with its own metadata), but I did not run the prompts on it.
- **Oracle independence.** The eight oracle answers come from SQL that Claude helped write and that I ran. They are not an independent check by someone who had never seen the app. Tests 1 and 2 are only partly covered (a movements case and one supplier's low stock, not the whole reorder list).
- **The release pipeline** (`.github/workflows/step-21-ci.yml`) is written and its config check passes locally, but it has never run on GitHub: it needs my secrets and environments there.
- **Real volumes and live Stripe.** Seeded companies of 25 products; Stripe in test mode only. Nothing here says how it behaves with thousands of products or a real payment.
- **The webhook** was registered and the secrets set. I did not pay with a test card in this step, so the plan change by webhook is proven by the tests of Step 20 and Step 21 (`test/billing.test.ts`), not on the deployed server.
