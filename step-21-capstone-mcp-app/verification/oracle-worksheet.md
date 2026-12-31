# Oracle worksheet (Taha Saif): queries run in the Neon SQL editor, step-10 branch, database neondb

Queries were written with Claude's help. **Taha Saif ran each one himself in the Neon SQL editor and read the result.** Results are copied as returned, with no comparison to the app yet. Company: `Stockroom Distributor (shared)`, tenant `e2CYLX13z8ngai6zKlWJseiJmjIaPCqS`.

| # | Question | Run at (UTC) | Result as returned |
| --- | --- | --- | --- |
| 1 | What is our stock worth? (active products; on hand = sum of `stock_movements.quantity`; value = on hand times `unit_cost`) | 2026-12-31 11:43:27 | products 25 · units on hand 2847 · stock value 21541.00 |
| 2 | Top three products by units sold in the last 30 days (sum of `sale` movements, 30 days up to 2026-12-31 11:43:27 UTC) | 2026-12-31 (cutoff fixed at 11:43:27) | 1 D-STL-08 Rebar 8 mm, 12 m: 450 (3 sales) · 2 D-STL-10 Rebar 10 mm, 12 m: 442 (3) · 3 D-CEM-50 Portland cement 50 kg: 382 (3) · 4th D-FAS-N75: 296 (3) · 5th D-STL-12: 251 (3). No tie at third place. |
| 3 | What moved on D-CEM-50 in the last 7 days (7 days up to 2026-12-31 11:43:27 UTC; 14 days shown to see the edge) | 2026-12-31 (cutoff fixed at 11:43:27) | 2026-12-28 04:22:17 UTC sale -130 (inside the 7 days) · 2026-12-19 04:22:17 UTC sale -126 (outside, 12 days earlier). One movement in the window. |
| 4 | Indus Paint Co products at or below their reorder point (on hand at or below `reorder_point`; open orders ignored) | 2026-12-31 | Six Indus Paint Co products. At or below: D-PNT-MAG Emulsion paint, magnolia, 20 L (on hand 22, reorder point 25). Above: D-PAL-DRM 8 vs 5, D-PNT-PRM 40 vs 25, D-PNT-THN 35 vs 30, D-PNT-VAR 30 vs 20, D-PNT-WHI 40 vs 30. |
| 5 | Retailer's SKU R-TXT-TWS asked for from the distributor's company | 2026-12-31 | A (distributor, filtered): 0 rows visible. B (distributor tenant set, no org filter): no rows, no company on this database has that SKU. The retailer's data is on a different (dedicated) database. |
| 6 | Which products are out of stock (on hand = 0, active products)? | 2026-12-31 | `products_out_of_stock` = 0. Empty result. |
| 7 | Purchase orders by status (acceptance test 4: waiting for a manager, and sent) | 2026-12-31 12:48:12 | Two orders in all. PO 1 Karachi Steel Mills, `pending_approval`, 4640.00. PO 2 Gulf Fasteners, `sent`, 2780.00. No order is approved, received, rejected or cancelled. |
| 8 | Approval threshold (acceptance test 5: above what order total does a manager have to approve?) | 2026-12-31 12:48:40 | `company_settings` row for the distributor: currency USD, `approval_threshold` 500.00. |
