https://learn-mcp-step-09.taha-mcp.workers.dev/mcp

# step-09-generative-ui-mcp-apps — notes

Tenant isolation for the screens: see [TENANCY.md](TENANCY.md).

## What I built

| Piece | File |
| --- | --- |
| Three React widgets: orders table (with a Next page button), sales chart (month, product or customer), new-order form | `widgets/src/orders-table.tsx`, `sales-chart.tsx`, `order-form.tsx` |
| One hook that connects to the host and keeps the latest tool result; `callTool` for calling the server back through the host | `widgets/src/shared.tsx` |
| Build: each widget becomes one self-contained HTML file in `widgets-dist/` (script, styles and React inlined), because the sandboxed frame cannot load files | `scripts/build-widgets.mjs`, `npm run build:widgets` |
| `ui://stockroom/...` resources, and the new `show_order_form` tool | `src/widgets.ts` |
| `list_orders` and `get_sales_summary` now name their screen in `_meta.ui.resourceUri` and say in their descriptions when to use it | `src/tools.ts` |
| Widget tests (15) | `test/widgets.test.ts` |

Only the standard `@modelcontextprotocol/ext-apps` APIs are used (`useApp`, `useHostStyles`, `app.ontoolresult`, `app.callServerTool`, `registerAppTool`, `registerAppResource`). There is no `window.openai` call and nothing specific to Claude, so one bundle runs in both clients.

**How a screen gets its data.** The tool returns a text summary plus `structuredContent`. The host renders the linked `ui://` page in a sandboxed frame and sends it the tool result, and the widget draws it. When the user presses Next page, switches the chart to "product" or presses Create order, the widget asks the host to call a tool of this same server (`list_orders`, `get_sales_summary`, `create_order`). Because the model chooses the screen from the tool descriptions, I wrote each description to say which question it answers and which screen it shows (an orders table, a bar chart, a form), and `show_order_form` says to use `create_order` directly when the user has already given every detail.

**Fixed screens.** These are lesson 20.10's first kind: the model picks one of three fixed screens and fills it with data. It does not write HTML, which would be hard to keep safe.

**Safety in the widget.** Text from the database is rendered by React as text, never as HTML, so a customer named `<img onerror=...>` shows as text. The widgets ask for no outside domains, so the sandbox lets them reach nothing except through the host. The HTML holds no company data (a test shows it is identical for both companies).

**A text answer behind every screen.** Each of the three tools returns a text summary and structured data as well, so a client with no screens still works (checked in a test).

**Payload size.** Each widget file is about 440 KB, nearly all of it the MCP SDK and React, and it is fetched once as a resource. Tool results stay small: a page of orders is at most 50 rows, the chart is at most 50 rows (48 for months), the form lists at most 200 customers and 200 products.

## Resources for this step

- Worker `learn-mcp-step-09`, D1 `learn-mcp-step-09-auth`, KV `SETTINGS`, Workers AI binding `AI`
- Neon branch `step-09` (from `step-08`); no new migration, because screens add no tables
- Hyperdrive `learn-mcp-step-09-shared` and `learn-mcp-step-09-enterprise`, query caching off (checked with `hyperdrive get`), connecting as `stockroom_connector`. The only secret is `BETTER_AUTH_SECRET`.

## Client check

| | Claude | ChatGPT |
| --- | --- | --- |
| Company | Stockroom Distributor (shared) | Stockroom Enterprise Retail (dedicated) |
| "show me our 10 most recent orders" | orders table rendered (`claude-orders.png`), "Shown (10 orders)", total 585.50, Next page button | orders table rendered |
| "show me a chart of our sales by month" | bar chart rendered (`claude.png`), total 10,623.70 across 12 months | the same chart rendered |
| "I want to enter a new order. Show me the order form." | not run | form rendered (`chatgpt.png`): 13 customers and 10 products, including "Enterprise Only Ltd", which exists only in the retail company |
| Look and feel | light theme, the widget sits in a scrolling frame | dark theme, rendered inline |

The widget took its colours from each host, so the same file looked right in a light host and a dark host. Both companies start from the same demo data, so the same orders and chart totals appear in both. What differs is shown by the form (13 customers for retail, 12 for the distributor) and proved by the isolation tests. I did not press Create order on the deployed server, to avoid adding an order to real test data; the same call is tested in `test/widgets.test.ts`.

## Problems hit

- **A new error text.** Once the server registered resources, "resource not found" began repeating the address the caller sent (`Resource not found: org:<id>:settings`). My Step 07 isolation test failed because it looked for the other company's id anywhere in the reply. The id was the caller's own input, not leaked data, so I made the test stricter in the right way: the message must be exactly "Resource not found" plus the sent URI, with nothing else.
- **A test seed that broke a not-null column** (`customers.email`), and a too-large `limit` that comes back as a tool error result instead of a protocol error. Both were mistakes in my test, not in the server.
- **ChatGPT first connected as the wrong account** in Step 08, so for this step I reused the working logins by copying the users, companies and memberships into the new D1 database.

## Practice

Practice: 1 A, 2 B, 3 C, 4 D, 5 A, 6 B, 7 D, 8 C, 9 B, 10 C

10 of 10 correct, answered on my own one question at a time, before the key was shown. Questions 1, 5, 6 are Domain 8; 2 and 3 are Domain 2; 4 and 8 are Domain 3; 7 is Domain 7; 9 is Domain 6; 10 is Domain 4.

## Reflection

Taha Saif

- **What I learned:** a tool becomes a screen by pointing at a `ui://` resource in its metadata, the widget gets its data from the tool result and calls the server back through the host, and every screen still needs a text answer behind it and a server that re-checks the company on every call.
- **What was hard and how I got past it:** adding resources changed the "not found" error so my old cross-company test failed. Instead of weakening it, I worked out that the id in the message was the caller's own input, and tightened the test to demand the exact message and nothing more.
- **What I will learn next on my own:** testing a widget on its own in a test host with sample results, and shrinking the 440 KB bundles by leaving out the parts of the SDK the widgets do not use.
