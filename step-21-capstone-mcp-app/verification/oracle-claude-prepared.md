# Oracle: the business answers, worked out without the server

This is level 4 of `VERIFICATION.md`. Each case is a question taken from one of the client's five acceptance tests (`CLIENT.md`). **Name: Taha Saif.** The expected answers come from AI-run read-only SQL against the company's data in Neon, without calling the server. I have not checked them independently.

## Setup

- **Company asked about:** `Stockroom Distributor (shared)`
- **Where the answers were worked out:** the production shared database (the Step 10 Neon branch), with a read-only transaction
- **Data read on:** 31 December 2026 (last stock movement recorded 28 December). Nothing should write to this company before the run.
- **Match rule** (set before the run): counts exact, money exact to the cent, lists hold the same items in any order.
- **Not allowed:** the agent that drives the browser must not see the answers before it has copied what the app shows, and an answer is never changed to fit the app.

## The cases

| # | Kind | Question to ask in the app (from acceptance test N) | How it was worked out | Expected answer |
| --- | --- | --- | --- | --- |
| 1 | Count and reorder point | How many bags of Portland cement do we have, and do we need more? | Sum of `stock_movements` for D-CEM-50, compared with its reorder point | 140 bags on hand, reorder point 200, so yes, it needs ordering |
| 2 | List | What should we reorder this week? | Active products whose summed stock is at or below the reorder point | 6 products: D-CEM-50 (140 of 200), D-FAS-ANCH (55 of 60), D-FAS-N75 (110 of 150), D-PNT-MAG (22 of 25), D-STL-10 (220 of 250), D-TOOL-GLV (50 of 80) |
| 3 | Money | What is our stock worth? | Sum of stock on hand times unit cost over active products | 21,541.00 USD (2,847 units, 25 products) |
| 4 | Status | Which purchase orders are waiting for a manager, and which have been sent? | `purchase_orders` rows by status | Order 1 is waiting for approval; order 2 is sent |
| 5 | Setting | Above what order total does a manager have to approve? | `company_settings.approval_threshold` | Above 500.00 USD (a total of exactly 500.00 does not need a manager) |
