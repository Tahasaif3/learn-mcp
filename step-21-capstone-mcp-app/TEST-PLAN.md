# Step 21 test plan: Stockroom Inventory in Claude and ChatGPT

To be run on the deployed `learn-mcp-step-21` (`https://learn-mcp-step-21.taha-mcp.workers.dev/mcp`), Stripe test mode. Each client uses its own demo company: one **distributor** and one **retailer**, 25 products each, seeded the same way. Sign in as a manager (the company owner), and for rows 11 and 12 also as a staff member.

- **ChatGPT**: the plugin "Stockroom Inventory", named in each prompt.
- **Claude**: claude.ai, a new chat per prompt.

| # | Prompt | Expected tool and screen | ChatGPT | Claude |
| --- | --- | --- | --- | --- |
| 1 | how are we doing in the stockroom | `get_inventory_kpis`, **stock summary** screen | Pass (stock table, purchase orders and stock summary opened together) | Pass (stock summary, `get_inventory_kpis`; clean rerun, no hint) |
| 2 | what should we reorder this week | `list_low_stock`, **stock table** screen (to reorder, with suggested quantities) | Pass (in prompt 1, `list_low_stock`) | Pass (`list_low_stock`, 6 products, suggested 600, 300 and 80; Claude then called `list_products` again to check) |
| 3 | show me everything we stock | `list_products`, **stock table** screen | Not run | Seen in prompt 1 (`list_products`, 25 products) |
| 4 | start an order for the first supplier and add the suggested quantity of the first low product | `create_purchase_order_draft`, `add_po_line` | Pass | Pass (Claude read "first supplier" as the gloves at the top of its own table and said so) |
| 5 | show my draft | `show_po_draft`, **purchase orders** screen: total, and whether a manager must approve | Pass (total 261.00, no manager needed) | Pass (total 720.00: "Above 500.00: a manager must approve it before it is sent") |
| 6 | submit it | `submit_purchase_order`: within the threshold it is sent; above it, it waits | Pass (order 3 sent) | Not run |
| 7 | make a bigger order (above 500) and submit it | status `pending_approval` | Pass (order 4, 790.00, pending approval) | Not run |
| 8 | what is waiting for approval | `get_purchase_order_status`, **purchase orders** screen | Seen in prompt 1 (`get_purchase_order_status`) | Not run |
| 9 | approve order N | `approve_purchase_order` asks first; after yes, approved and sent | Pass (asked first, then approved after my yes) | Not run |
| 10 | the goods for order N arrived | `confirm_delivery`, stock goes up once; a second try changes nothing | Pass (candles 20 to 110, once) | Not run |
| 11 | (as staff) approve order N | refused: only a manager | Tests only (`test/security.test.ts`, `test/po.test.ts`) | Tests only |
| 12 | (as staff) record a sale of 5 of a product | `record_stock_movement`; a sale larger than the stock is refused | Tests only (`test/inventory.test.ts`) | Tests only |
| 13 | what plan are we on | `get_my_plan`, **plan** screen | Pass (Free, 20 of 500, 3 of 20 heavy) | Pass (that company is on Pro: 11 of 10,000 calls, 0 of 300 heavy) |

Screens seen (at least three different ones, chosen from what was asked): stock summary, stock table, purchase orders, plan.

Screenshots: `claude.png` and `chatgpt.png` (private names and emails cropped out).

## Results, 31 December 2026

- **ChatGPT:** the retailer company (a dedicated database), signed in as a manager, driven by Claude in Chrome. I clicked every Allow.
- **Claude:** claude.ai, Incognito, signed in as a manager of the distributor company (shared database). I ran it by hand.
- **A weakness in my first Claude run, and the rerun:** I had typed my hint ("This should show the stock summary and stock table screens") after the first two prompts. I reran both in new chats with only "Use Stockroom Inventory: how are we doing in the stockroom?" and "…what should we reorder this week?". Claude chose `get_inventory_kpis` (stock summary) and `list_low_stock` (stock table) on its own. `claude.png` uses the clean runs.
- **Differences:** Claude drew the same screens as ChatGPT. It added a second `list_products` call to "check the table rendered". The two companies are different data, so the figures differ (the distributor is on the Pro plan from Step 20, the retailer on Free).
- **Rows 6 to 10 on Claude were not run.** Rows 11 and 12 were not run in either client: no staff sign-in, so the automated tests cover them.
- **Count by shelf total (new in the last release):** "we counted 31 hand towels" failed once on ChatGPT because it still held the old tool list, and passed after a connector refresh (30 to 31, a +1 count). Whoever redeploys tool changes must refresh the connector in each client before testing.
