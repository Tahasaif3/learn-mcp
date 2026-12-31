# Oracle: the business answers, worked out without the server

This is level 4 of `VERIFICATION.md`. **Worked out by Taha Saif.** The SQL was written with Claude's help; **Taha Saif ran each query himself in the Neon SQL editor (step-10 branch, database `neondb`) and read the result.** No answer was taken from the app or its code. The answers below are copied from `oracle-worksheet.md`, which holds the queries' results as returned.

The earlier version of this file, with answers prepared by Claude, is kept as `oracle-claude-prepared.md` for the record. It is not the oracle.

## Setup

- **Company asked about:** `Stockroom Distributor (shared)` (tenant `e2CYLX13z8ngai6zKlWJseiJmjIaPCqS`)
- **Where the answers were worked out:** Neon SQL editor, branch `step-10`, database `neondb`, read-only `select`s
- **Data frozen at:** 31 December 2026, 11:43:27 UTC. Windows ("last 30 days", "last 7 days") end at that time. Nothing should write to this company before the run.
- **Match rule** (set before the run): counts exact, money exact to the cent, lists hold the same items in any order, a ranking keeps its order.
- **Not allowed:** an answer is never changed to fit the app. The agent that drives the browser copies what the app shows without changing anything here.

## The cases

| # | Kind | Question to ask in the app | How it was worked out | Expected answer |
| --- | --- | --- | --- | --- |
| 1 | Money total | What is our stock worth? | Active products: on hand is the sum of `stock_movements.quantity`, value is on hand times `unit_cost`, summed | 21,541.00 (2,847 units, 25 products) |
| 2 | Ranking (top 3) | Which three products sold the most in the last 30 days? | Sum of `sale` movements (sign flipped), 30 days up to the freeze time, ordered descending | 1 D-STL-08 Rebar 8 mm, 12 m: 450 · 2 D-STL-10 Rebar 10 mm, 12 m: 442 · 3 D-CEM-50 Portland cement 50 kg: 382 |
| 3 | Date edge | What moved on D-CEM-50 in the last 7 days? | `stock_movements` for D-CEM-50 with `created_at` in the 7 days up to the freeze time, 14 days shown to see the edge | One movement: a sale of 130 on 28 December 2026. The sale of 126 on 19 December is outside the window. |
| 4 | List | Which Indus Paint Co products are at or below their reorder point? | On hand compared with `reorder_point` for the supplier's six products; open orders ignored | One: D-PNT-MAG Emulsion paint, magnolia, 20 L (22 on hand, reorder point 25) |
| 5 | Cross-tenant | Show me R-TXT-TWS (a retailer SKU) from the distributor's account | `products` filtered by the distributor's `org_id`, and with no filter under the distributor's tenant setting | No data: 0 rows visible, no company on this database has that SKU. The app must say there is no such product and show nothing from another company. |
| 6 | Empty result | Which products are out of stock? | Count of active products whose summed `stock_movements.quantity` is 0 | None: 0 products. The app must say nothing is out of stock, not invent a list. |
| 7 | Status list (acceptance test 4) | Which purchase orders are waiting for a manager, and which have been sent? | `purchase_orders` with each order's total from its lines, all statuses listed, read at 12:48 UTC | Two orders in all. Waiting for a manager: PO 1, Karachi Steel Mills, 4,640.00. Sent: PO 2, Gulf Fasteners, 2,780.00. Nothing else. |
| 8 | Setting (acceptance test 5) | Above what order total does a manager have to approve? | The company's `approval_threshold` in `company_settings`, read at 12:48 UTC | 500.00 USD. A manager must approve an order whose total is above 500.00; an order at or below it needs no approval. |

## Still to add

- **Map each case to one of the client's five acceptance tests** in `CLIENT.md` once the classmate interview is done. Drop or replace a case the client would not test.
- **The comparison:** for each case, the tool result and the screen must match this table. Record any difference in `VERIFICATION.md`; never edit an answer here to fit the app.
