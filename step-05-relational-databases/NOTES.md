https://learn-mcp-step-05.taha-mcp.workers.dev/mcp

# Step 05: a sales database in Neon, from a messy spreadsheet to 3NF

## What this is

The Step 04 server, now with a business database. Sign-in and companies stay in D1. The sales data lives in Neon Postgres (project `learn-mcp-stockroom`, branch `step-05`, with a `step-05-dev` branch for experiments and tests). The KV notes tools are gone. Four read-only tools sit on top:

| Tool | What it does |
| --- | --- |
| `describe_schema` | Tables, columns, keys and checks, and how many rows the caller's company has in each |
| `answer_business_question` | One of ten named questions, each a fixed, reviewed, parameterized query |
| `compare_designs` | Asks one question of the flat spreadsheet and of the normalized tables, and names the anomaly |
| `list_company_members` | Admin only (unchanged from step 4) |

The model picks a name from a list. It never writes SQL, and no tool takes a company or user id: the company comes from the verified token and is `$1` in every query.

## The spreadsheet and its anomalies

`db/migrations/0001_flat_sales.sql` loads `staging.flat_sales`: 404 rows, one per order line, repeating the customer's name, email and city and the product's name, category and price on every row. I put three kinds of damage in it on purpose:

1. **Update anomaly.** Multan Mart moved, but only orders above number 100 were updated. The spreadsheet holds two cities for one customer.
2. **A price rise.** Basmati rice went from 9.50 to 10.00 in July. Old rows keep the old price, which is right for those sales.
3. **1NF breakers.** Three cells hold a list of products, for example `Tea 500g, Orange juice 1L`, with one bundle price.

An insert anomaly (a customer cannot exist until they order) and a delete anomaly (deleting a customer's only order deletes the customer) follow from the same layout: there is nowhere to store a customer or product without an order line.

## Normalizing, one form at a time

| Form | Rule | Which columns break it | Migration |
| --- | --- | --- | --- |
| 1NF | One value per cell, no repeating groups | `product_name` holds a list in 3 rows | `0002_first_normal_form.sql` splits each list into one row per product: 404 rows become 407. A bundle's price cannot be split, so split rows take the product's most recent single-product price. Key: `(org_id, order_id, product_name)` |
| 2NF | Every column depends on the whole key | `order_date` and `customer_*` depend on `order_id` alone. `category` depends on `product_name` alone | `0003_second_normal_form.sql` makes `orders_2nf`, `products_2nf` and `order_lines_2nf`. Only `quantity` and `unit_price` depend on order and product together |
| 3NF | No column depends on another non-key column | In `orders_2nf`, `customer_name` and `customer_city` depend on `customer_email`, not on the order. In `products_2nf`, the category is a fact of its own | `0004_third_normal_form.sql` creates `customers`, `categories`, `products`, `orders` and `order_items` and loads them |

Counts after loading: 12 customers, 4 categories, 10 products, 203 orders, 407 order items. Totals: 1NF 10,623.70 and 3NF 10,623.70 agree. The flat sheet gives 10,622.70, which is the bundle price problem: it cannot price each product in a list.

**The copy kept on purpose.** `order_items.unit_price` breaks 3NF deliberately. It is the price at the time of sale. `products.list_price` is today's price. Raising a price in July must not change what a June sale was worth. A test doubles every list price inside a transaction and checks the revenue total does not move.

**Settling the Multan Mart contradiction.** The `customers` row takes the city from the customer's highest-numbered order, so it is Islamabad. That is a business rule I chose, not a fact the data proves, and a real client should confirm it.

## ER diagram

Every key starts with `org_id` and every foreign key includes it, so a row can never point at another company's row.

```mermaid
erDiagram
    categories ||--o{ products : "has"
    customers  ||--o{ orders : "places"
    orders     ||--|{ order_items : "contains"
    products   ||--o{ order_items : "sold as"

    categories {
        text org_id PK
        int category_id PK
        text name "unique per company"
    }
    customers {
        text org_id PK
        int customer_id PK
        text name
        text email "unique per company"
        text city
    }
    products {
        text org_id PK
        int product_id PK
        int category_id FK
        text name "unique per company"
        numeric list_price "today's price"
    }
    orders {
        text org_id PK
        int order_id PK
        int customer_id FK
        date ordered_on
    }
    order_items {
        text org_id PK
        int order_id PK
        int product_id PK
        int quantity "greater than 0"
        numeric unit_price "price at sale, kept on purpose"
    }
```

## How the server reaches Neon

- `pg` (node-postgres), one short-lived connection per request, with an `error` listener on every client so a dropped connection is logged instead of crashing the request. Step 6 puts Hyperdrive in front of it.
- The connection string is the Wrangler secret `DATABASE_URL` (and `.dev.vars` locally, git-ignored). I copied it from Neon with the Copy button and a local script moved it into `.dev.vars`, so it was never printed or typed. Neon's string asks for `channel_binding`, which is removed before connecting.
- Migrations are numbered files in `db/migrations/`. `npm run migrate` applies the ones not yet recorded in `schema_migrations`, each in its own transaction. I chose a small runner in the project over a framework because it is about forty lines a learner can read.
- `npm run seed -- <company id>` copies the demo company's rows into another company. Ids are numbered per company, so the copy only changes `org_id`.

## Security review

| Item | Result |
| --- | --- |
| SQL from the model | Impossible: the model sends an enum name, a year and a limit. A test sends `drop table orders` and `select * from customers` as the question; both are refused and the table still has 203 rows |
| Company scope | `$1` is `caller.orgId` from the verified token in every query. No tool input names a company or user. Tested with three companies, one of them empty |
| Cross-company references | Every foreign key includes `org_id`. A test tries to insert an order for a customer id that exists only in another company and the database refuses it |
| Row-level security | Not added yet: that is step 6. Until then the filter is in the queries, so a query that forgot `org_id` would leak. The tests cover the ten questions and three comparisons, not future ones |
| Secrets | `DATABASE_URL` and `BETTER_AUTH_SECRET` are Wrangler secrets. `.dev.vars` is git-ignored. Only `.dev.vars.example` with placeholders is committed |
| Tests write to a real database | They use the `step-05-dev` branch, never `step-05`, and remove every company they create |
| Currency | The data has no currency. ChatGPT added "Rs." to its answer on its own. The tools do not say a currency |

## Testing

`npm test`: 42 tests in the Workers runtime against real Postgres (not a mock), covering the full OAuth sign-in, the five-table schema and its composite keys, all ten questions, a total checked against a direct query, company isolation, the three spreadsheet comparisons and the database constraints (zero quantity, duplicate email in one company, the same email allowed in another company, list price change leaving sales alone). A mock could not catch a wrong SQL statement; one early test run did catch a real mistake in my data: the product formula in migration 0001 only produced six of the ten products, so the 1NF split found no price for some. I fixed the formula and re-ran everything on a clean branch.

```
npm install
npm run typecheck
npm test
npm run migrate          # DATABASE_URL in .dev.vars
npm run seed -- <company id>
npm run deploy
```

Compatibility date is 2026-12-08, the newest this Wrangler version's local runtime accepts. Today in UTC is later, and 2026-12-10 was rejected by the test runtime.

## Client check

Checked on 10 December 2026 with one test account.

| Client | Result |
| --- | --- |
| ChatGPT (custom MCP server, free plan) | Connected through the OAuth pages and explained the schema from the real tables with the exact row counts (`chatgpt-schema.png`). Answered "top 3 customers" and "top 3 products in 2026", and explained the Multan Mart anomaly (`chatgpt.png`). I checked the customer and product figures against a direct SQL query and they match. ChatGPT identified itself with a Client ID Metadata Document (`https://chatgpt.com/oauth/client.json`), not Dynamic Client Registration |
| claude.ai (free plan) | Added as a custom connector and signed in with the same account. It asked approval before the first tool call. It explained the schema with the same row counts (`claude-schema.png`) and listed the top 3 customers with order counts and revenue, which match a direct SQL query: 18, 17 and 17 orders, 1,235.30, 1,210.30 and 1,177.80 (`claude.png`). It noticed that no currency is stated and that Multan Mart is listed in Islamabad |

Problems I hit and what they taught me:

- **Expired sign-in link.** The sign-in page is reached through a signed link that lasts 10 minutes. Creating the account after that gave a 400 with no message. The page now says the link has expired.
- **"Sign in" before "Create account".** Several Sign in attempts for an account that did not exist hit the sign-in rate limit (429) for a minute. The limit is working as designed.
- **ChatGPT's Connect button stuck.** After the failed attempt, Connect spun for minutes and nothing reached the server. Uninstalling did not free the name, so I created a second plugin with a different name ("Stockroom Sales") and it connected at once.
- **Bare numbers in the text reply.** On its first try Claude said the tool returned numbers without column headers and that it was guessing which was the order count and which the revenue. Some clients show the model only the text part of a result, so my text had to name its columns. I added a header row to every table in the text, added a test for it, redeployed, and asked again: Claude then labelled Orders and Revenue correctly with no caveat.
- **A reply is not proof.** An early reply in ChatGPT looked helpful but said the tools were unavailable. A real tool call is shown by the exact row counts and by a figure I can check against the database.

## Practice

Practice: 1 C, 2 A, 3 D, 4 B, 5 A, 6 C, 7 B, 8 D, 9 A, 10 C. Score 10 of 10. Question 6 (never edit an applied migration) was the one I broke myself in this step: I edited `0001_flat_sales.sql` in place, which was only safe because it had been applied to nothing but my own dev branch, which I reset first.

## Project defence

Not applicable: step 5 is not a milestone step.

## Reflection

Taha Saif

- **What I learned:** Each fact should live in one place, and the model should choose a named question, never write SQL. Putting `org_id` in every key and foreign key means a row cannot point at another company's row, and `order_items.unit_price` is a copy kept on purpose so a price rise does not rewrite old sales.
- **What was hard and how I got past it:** Connecting ChatGPT failed because my sign-in link had expired after 10 minutes and the Connect button then got stuck, so I made the page say the link expired and created the plugin again under a new name. Claude also told me my tool's text had no column headers, so I added a header row and a test.
- **What I will learn next on my own:** How row-level security enforces the company in the database itself, so a query that forgets `org_id` cannot leak, and how to choose between shared and dedicated databases for different customers.
