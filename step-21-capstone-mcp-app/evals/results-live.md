# Live eval (automated, read-only prompts)

Server `learn-mcp-step-21.taha-mcp.workers.dev`, model `claude-sonnet-5-6`, run 2026-12-31T14:00:28.251Z. For each prompt the model chose a tool, the tool was **really called** on the server as a signed-in test user, and its result was checked against the seeded demo distributor. **11 of 12 passed.** The earlier conversations of prompts 2 and 3 are rebuilt from this company's own suppliers and products (ids are numbered across all companies, and the prompts' first catalog had a supplier and an M10 bolt SKU that the seeded company does not have). The write prompts (stock changes, purchase orders, approvals, invitations, plan upgrades) are not run here: they are covered by the tests and by the hand runs in TEST-PLAN.md.

| # | Who (asked as) | Expected | Chose | Result | What was wrong |
| --- | --- | --- | --- | --- | --- |
| 1 | staff | list_products | list_products | pass | - |
| 2 | staff | list_products | list_products | pass | - |
| 3 | staff | get_stock_level | list_products | FAIL | wrong tool (list_products) |
| 4 | staff | list_low_stock or list_products | list_low_stock | pass | - |
| 5 | manager | list_low_stock | list_low_stock | pass | - |
| 6 | manager | get_inventory_kpis | get_inventory_kpis | pass | - |
| 7 | staff | list_suppliers | list_suppliers | pass | - |
| 15 | staff | get_purchase_order_status | get_purchase_order_status | pass | - |
| 16 | manager | get_purchase_order_status | get_purchase_order_status | pass | - |
| 21 | manager | get_company_settings | get_company_settings | pass | - |
| 22 | manager | list_company_members | list_company_members | pass | - |
| 24 | manager | get_my_plan | get_my_plan | pass | - |
