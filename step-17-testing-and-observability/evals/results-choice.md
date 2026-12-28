# Choice-only eval (automated)

Model `claude-sonnet-5-6`, run 2026-12-28T21:59:38.478Z. No tool was executed. **30 of 30 passed.**

| # | Who | Expected | Chose | Wrong arguments | Result |
| --- | --- | --- | --- | --- | --- |
| 1 | staff | list_orders | list_orders | - | pass |
| 2 | manager | get_sales_summary | get_sales_summary | - | pass |
| 3 | manager | get_sales_summary or answer_business_question | answer_business_question | - | pass |
| 4 | manager | answer_business_question or get_sales_summary | answer_business_question | - | pass |
| 5 | staff | show_order_form | show_order_form | - | pass |
| 6 | staff | create_order | create_order | - | pass |
| 7 | staff | add_to_draft | add_to_draft | - | pass |
| 8 | staff | view_draft | view_draft | - | pass |
| 9 | staff | submit_draft | submit_draft | - | pass |
| 10 | staff | clear_draft | clear_draft | - | pass |
| 11 | staff | search_sales_policy | search_sales_policy | - | pass |
| 12 | staff | show_task_status | show_task_status | - | pass |
| 13 | staff | find_products | find_products | - | pass |
| 14 | manager | describe_schema | describe_schema | - | pass |
| 15 | manager | compare_designs | compare_designs | - | pass |
| 16 | manager | list_my_companies | list_my_companies | - | pass |
| 17 | manager | get_company_settings | get_company_settings | - | pass |
| 18 | manager | update_company_settings | update_company_settings | - | pass |
| 19 | manager | list_company_members | list_company_members | - | pass |
| 20 | manager | invite_member | invite_member | - | pass |
| 21 | manager | remove_member | remove_member | - | pass |
| 22 | staff | get_company_playbook | get_company_playbook | - | pass |
| 23 | manager | update_company_playbook | update_company_playbook | - | pass |
| 24 | manager | add_policy_document | add_policy_document | - | pass |
| 25 | manager | bulk_import_orders | bulk_import_orders | - | pass |
| 26 | manager | get_import_status | get_import_status | - | pass |
| 27 | manager | generate_sales_report or start_sales_report | generate_sales_report | - | pass |
| 28 | manager | get_report_status | get_report_status | - | pass |
| 29 | manager | approve_report | approve_report | - | pass |
| 30 | manager | list_recent_events | list_recent_events | - | pass |
