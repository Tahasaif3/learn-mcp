# TENANCY.md: how screens keep companies apart (Step 09)

Steps 07 and 08 are unchanged: the company comes only from the verified token, the role is re-read on every request, a router picks the shared or the dedicated database, and row-level security is the last guard. This page covers only what Step 09 adds.

## 1. The screen holds no company data

A widget is the same HTML for everyone. It is a `ui://` resource, and a test checks that the HTML for company A and company B is byte for byte the same, contains no company id, and contains no customer names. Company data reaches a screen only as the result of a tool call.

## 2. Every tool a screen calls re-checks the company

A widget never reads the database. It can do only two things: show the result a tool gave it, and ask the host to call a tool of this same server.

| Widget | Tools it uses | How the company is fixed |
| --- | --- | --- |
| Orders table | `list_orders` (first page, then Next page) | `org_id = $1` from the verified token, plus forced row-level security |
| Sales chart | `get_sales_summary` | the same |
| Order form | `show_order_form` (customers and products to pick from), `create_order` (the Create order button) | the same, and `create_order` refuses a customer or product that is not the caller's company's with `Not found.` |

A tool called by a widget goes through the same `/mcp` endpoint, the same token and the same checks as a tool called by the model, so a widget cannot do more than the signed-in user. None of the tools takes a company or user id (`show_order_form` takes no input at all, and every input is a strict object, so an extra key is refused).

## 3. Tests (`test/widgets.test.ts`)

Company A gets one customer, one product and one order that exist nowhere else (the name "Zanzibar"). Then:

- the order form lists A's customer and product to A, and shows neither to B;
- B's orders table never shows A's order, and B's chart never groups under A's customer;
- B cannot create an order with A's customer or product: the answer is `Not found.` and nothing is written to A;
- an order created through the form's tool lands only in the caller's company;
- the form's queries, run with no `where` clause, still return only the caller's rows (row-level security on the connector role);
- the HTML is identical for both companies and loads nothing from outside.

The earlier suites (Step 07's cross-tenant tests and Step 08's search isolation) still pass: the whole suite is 9 files and 126 tests.

## 4. Checked on the deployed server

| Client | Company | Order form |
| --- | --- | --- |
| ChatGPT | Stockroom Enterprise Retail (dedicated) | 13 customers, including "Enterprise Only Ltd", 10 products |
| Claude | Stockroom Distributor (shared) | the distributor's own data |

## 5. A limit to remember

The widget sandbox keeps a screen from reaching the network, but it is the host that enforces this, not the server. The server's only defence is that the HTML contains nothing worth stealing and every call back is checked.
