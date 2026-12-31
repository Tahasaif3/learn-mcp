# Choice-only eval (automated)

Model `claude-sonnet-5-6`, run 2026-12-31T05:22:13.067Z. No tool was executed. **25 of 25 passed.**

| # | Who | Expected | Chose | Wrong arguments | Result |
| --- | --- | --- | --- | --- | --- |
| 1 | staff | list_products | list_products | - | pass |
| 2 | staff | list_products | list_products | - | pass |
| 3 | staff | get_stock_level | get_stock_level | - | pass |
| 4 | staff | list_low_stock or list_products | list_low_stock | - | pass |
| 5 | manager | list_low_stock | list_low_stock | - | pass |
| 6 | manager | get_inventory_kpis | get_inventory_kpis | - | pass |
| 7 | staff | list_suppliers | list_suppliers | - | pass |
| 8 | staff | record_stock_movement | record_stock_movement | - | pass |
| 9 | staff | record_stock_movement | record_stock_movement | - | pass |
| 10 | staff | record_stock_movement | record_stock_movement | - | pass |
| 11 | staff | create_purchase_order_draft | create_purchase_order_draft | - | pass |
| 12 | staff | add_po_line | add_po_line | - | pass |
| 13 | staff | show_po_draft | show_po_draft | - | pass |
| 14 | staff | submit_purchase_order | submit_purchase_order | - | pass |
| 15 | staff | get_purchase_order_status | get_purchase_order_status | - | pass |
| 16 | manager | get_purchase_order_status | get_purchase_order_status | - | pass |
| 17 | manager | approve_purchase_order | approve_purchase_order | - | pass |
| 18 | manager | approve_purchase_order | approve_purchase_order | - | pass |
| 19 | staff | confirm_delivery | confirm_delivery | - | pass |
| 20 | manager | update_company_settings | update_company_settings | - | pass |
| 21 | manager | get_company_settings | get_company_settings | - | pass |
| 22 | manager | list_company_members | list_company_members | - | pass |
| 23 | manager | invite_member | invite_member | - | pass |
| 24 | manager | get_my_plan | get_my_plan | - | pass |
| 25 | manager | upgrade_plan | upgrade_plan | - | pass |
