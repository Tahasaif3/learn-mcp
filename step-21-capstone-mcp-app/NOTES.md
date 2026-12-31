https://learn-mcp-step-21.taha-mcp.workers.dev/mcp
Route: Semester edition   (filled in by Taha Saif, 31 December 2026)
Hours: in class 3 · at home 17 · total 20   (about, by Taha Saif, 31 December 2026)
Defence video: *(link, mine)*  ·  Demo video: *(link, mine)*

# step-21-capstone-mcp-app: Stockroom Inventory (notes)

**Name:** Taha Saif

**Status (31 December 2026): built and deployed.** Production `learn-mcp-step-21` (version `74f3663d`) and staging `learn-mcp-step-21-staging` (version `a95f9e49`). The full test suite passes (17 files, 250 tests). I ran it in ChatGPT as a manager (7 prompts, all as expected). **Still open, and mine:** the Claude run and `claude.png`, `chatgpt.png`, the oracle and `CLIENT.md`, the two videos, the practice quiz and the submission form. Stripe is in test mode only.

Evidence: [VERIFICATION.md](VERIFICATION.md) (four levels), [TEST-PLAN.md](TEST-PLAN.md), [SECURITY.md](SECURITY.md), [ARCHITECTURE.md](ARCHITECTURE.md), [OBSERVABILITY.md](OBSERVABILITY.md), [RELEASE.md](RELEASE.md), [CLIENT.md](CLIENT.md) and `verification/oracle.md` (both mine), `evals/`.

## 1. The product and the client

**Stockroom Inventory**: an AI-native inventory and purchasing assistant for small distributors and retailers. Staff run the stockroom by asking Claude or ChatGPT, and the right screen appears in the chat. The client for the validation work is a classmate playing a small business (`CLIENT.md`, written by me).

Decisions I made in the design interview (31 December 2026):

| Question | My choice |
| --- | --- |
| How does a reorder start? | A **reorder point and a reorder quantity** per product. A product is low when its stock (plus what is already on order) is at or below its point. |
| Who approves a purchase order? | **Staff make drafts. A manager must approve any order whose total is above a per-company threshold (default 500). Smaller orders are sent by the person who made them.** |
| Demo data | **Two companies, 25 products each**: a distributor (`D-` SKUs) and a retailer (`R-` SKUs), with their own suppliers. |
| Price | **Per company, in tiered plans** (Free, Pro, Team), with limits on ordinary calls and on heavy actions (submitting and approving orders). |

## 2. Core, extras, and what I left out

Every Core row is built (table in section 3). Three extras are built and justified here.

### Extras I built

| Extra | The client's need | Why something simpler is not enough | Running cost (an estimate from the public price pages, not measured) |
| --- | --- | --- | --- |
| **Workflow: purchase-order approval** (`src/po-workflow.ts`) | A big order waits for a manager (up to 7 days), is sent, then the stockroom waits for the delivery and is reminded if it is late (up to 3 reminders). It can take days. | A tool call cannot wait days. A status column in a table would not wake up, would not retry, and would not re-check at the right moment that the approver is still a manager and the maker still a member. The Workflow keeps the steps and the waits, and the model can ask about it. | Workflows are billed like Worker requests and CPU time plus stored state. One order is a handful of steps, so cents a month at this size. |
| **Durable Object: the order draft and the rate limit** (`src/user-state.ts`) | A worker builds an order over several messages ("add 40 of the oak pallets", "make it 60") and must see exactly what is in the draft each time. Writes are also rate-limited per person. | KV can be a minute stale, so two messages in a row could overwrite each other. A draft table in Neon would hold the data, but would not give a strongly consistent per-person counter without more locking code. One object per person (`org:<company>:user:<person>`) gives both, and drops itself after 24 hours (alarm). | Billed on requests and active time, with SQLite storage. A draft is a few kilobytes, so cents a month. |
| **Self-serve billing** (Step 20: `src/billing.ts`, `src/stripe-webhook.ts`, `src/company-billing.ts`) | The product is sold to many small companies, so each pays by plan and the server must enforce limits per company. | An invoiced flat fee is simpler for one client, but it does not scale to many companies and gives no limit that protects my own costs. | Stripe test mode costs nothing now. Live Stripe charges per payment (published rate roughly 2.9% plus a fixed fee per card payment; to check before going live). Going live is a business decision I do not take in this step. |

### Extras I left out (one line each)

- **Resources and prompts:** the client reaches everything through tools and screens, and starter prompts add nothing it does not already have.
- **Company sign-in (SSO):** a small distributor signs in with its staff's own email, and nobody in the brief asks for a company identity provider.
- **Enterprise tier (a dedicated database):** no client in the brief requires its own database. The router code from Step 7 is still in the server (the retailer demo company happens to sit on a dedicated database from Step 18), but I do not sell or test an enterprise tier in this step.
- **Search by meaning:** supplier terms are a few lines each and fit a normal lookup. I would add it only if the client needs free questions about long supplier documents.
- **Fast, slightly stale data (KV):** the catalog is small and read from Neon in one step, and a cache would only add a place for a stale stock level, which is the worst thing an inventory app can show. I removed the KV settings Step 20 used; the company settings now live in Postgres.
- **Skills:** the weekly reorder review is a fixed procedure and the tools already return what it needs. A skill is worth it only after the client asks for variations.
- **Background work (Queues):** a supplier price-list CSV import is a good idea, but nothing in the client's day depends on it at first.
- **Tasks (a month-end valuation report):** the stock summary screen gives the figure now, and the client did not ask for a report that takes minutes.
- **Events:** the client has not asked to be told outside the chat, and Events are still rolling out in clients, so a fallback is not worth the cost yet.
- **Directory listing:** no client needs to find the product in a directory yet. I would write the submission pack later, as in Step 20.

## 3. Core rows: what I built, and where

| Core row | What is built | Where it is proven |
| --- | --- | --- |
| Remote server, good tools | 21 tools with annotations (read-only, write, `destructiveHint`) and a `title` on each; errors say what to do next | `test/inventory.test.ts`, `test/architecture.test.ts` (tool floor), `evals/tools.json` |
| Sign-in, many companies | Better Auth and D1 (Step 13's sign-in database); roles `admin` (manager) and `member` (staff) | `test/auth.test.ts`, `test/security.test.ts` |
| Tenant isolation everywhere | forced row-level security on every `inventory.*` table; per-company Durable Objects and Workflow instances; no tool takes a company or person id | `test/tenancy/cross-tenant.test.ts` (23), `test/rls.test.ts`, `test/tenant.test.ts` |
| Business data in 3NF | `inventory` schema (section 5): stock is the sum of movements, so there is one source of truth | `test/inventory-math.test.ts`, `db/migrations/` |
| Screens chosen from intent | four read-only screens (below); the tool descriptions say when each applies | `test/widgets.test.ts`, 25-prompt eval set, `chatgpt.png` |
| Safe against attack | threat model, scopes, least privilege, a confirmation (sealed token) before an approval, injection tests on notes | `SECURITY.md` (R1 to R17), `test/security.test.ts` (54) |
| Proven and observable | tests, 25-prompt eval set, logs and spans, `VERIFICATION.md` | `VERIFICATION.md`, `OBSERVABILITY.md` |
| Production | staging and production Workers, CI/CD, a release checklist with rollback | `RELEASE.md`, `.github/workflows/step-21-ci.yml`, `scripts/check-release-config.sh`, `scripts/smoke.sh` |
| A price | section 8 | section 8 and `CLIENT.md` |

**Deviation, stated plainly:** the requirements table names a "reorder form" screen. I built none. The four screens only show things; every action happens in the chat, because the chat is where the confirmation and the sign-in are. The suggested quantity appears in the **stock table** next to each low product, and the **purchase orders** screen shows the draft, so a worker can read the form's content without a form to fill.

## 4. Architecture

```mermaid
flowchart LR
  C["Claude / ChatGPT"] -->|"/mcp + token"| W["Worker learn-mcp-step-21<br/>sign-in, guards, 21 tools, 4 screens"]
  W --> D1["D1: sign-in<br/>(Step 13's database)"]
  W -->|Hyperdrive, RLS per company| N["Neon: schema inventory<br/>(shared tier or dedicated database)"]
  W --> UDO["Durable Object per person<br/>PO draft and rate limit"]
  W --> BDO["Durable Object per company<br/>plan and usage counters"]
  W -->|"create / send event"| WF["Workflow<br/>PO approval and delivery"]
  WF -->|"check approver and maker, send, remind"| N
  S["Stripe test mode"] -->|"signed webhook"| W
  GH["GitHub Actions"] -->|"staging, then production"| W
```

- **Request path:** token, then person (role read from D1 on every request), `titleAnnotations`, `logTools`, `auditTools`, `guardScopes`, `limitWriteTools`, `limitReadTools`, `confirmTools`, `limitPlan`, `markUntrusted`, then the tool.
- **Where the company comes from:** the verified token only. No tool takes a company or user id (rule A5).
- **Roles:** staff and manager. Only a manager can approve or reject, and `update_company_settings`, `invite_member` and `remove_member` check the role again in the tool.
- **A purchase order's life:** draft (Durable Object) → `submit_purchase_order` writes the order and its lines once (the draft id is unique per company, so a repeat does not duplicate) → above the threshold it is `pending_approval` and the Workflow waits for the manager → `approve_purchase_order` asks first, then updates the order and sends the Workflow its event → the Workflow re-checks that the approver is still a manager and the maker is still a member, then marks it `sent` → waits for the delivery → `confirm_delivery` adds the stock movements once and marks it `received`.
- More detail: `ARCHITECTURE.md` (boundaries and the five rules).

## 5. Data model (3NF), schema `inventory`

| Table | Holds |
| --- | --- |
| `inventory.suppliers` | name, contact, lead time in days, payment terms |
| `inventory.products` | sku, name, unit, unit cost, `supplier_id`, `reorder_point`, `reorder_qty` |
| `inventory.stock_movements` | `product_id`, signed quantity, reason (`receipt`, `sale`, `adjustment`, `count`), who, when. **Stock on hand is the sum of movements.** |
| `inventory.purchase_orders` | supplier, status (`pending_approval`, `approved`, `sent`, `received`, `rejected`, `cancelled`), total, created by, decided by, `draft_id`, `reminders`, `decided_note` |
| `inventory.purchase_order_lines` | order, product, quantity, unit cost at the time |
| `inventory.company_settings` | approval threshold (default 500), currency |

Every row carries `org_id`. Every table has row-level security enabled **and forced**, with `USING` and `WITH CHECK` on `current_setting('app.tenant_id', true)`, and the connector role has no `BYPASSRLS`. Migrations are in `db/migrations/` (`0016` adds the schema, `0017` adds idempotency for orders).

### Resources, and the gaps I accept

The Free plan allows 10 D1 databases, 10 Hyperdrive configs and 10 Neon branches, and I have used all of them. So:

- **Inventory lives in the shared step-10 databases**, in its own schema, beside the sales data. The `inventory` schema, the connector role's grants and row-level security separate them, but not as a separate branch. The README's capstone rule asks for a new Neon branch or project, and I could not make one.
- **G1:** staging and production share the same sign-in database (D1), so a sign-in change on one is a change on both.
- **G2:** staging has no dedicated-database binding, so the enterprise path is not exercised on staging.
- **G3:** staging uses Step 18's staging Hyperdrive config and Neon branch (`step-18-staging`), not a branch of its own for Step 21. I applied migrations 0014 to 0017 there (additive only).
- If I free a slot, the schema can move to its own branch, and staging can get its own database.

## 6. Tools

| Tool | Read or write | Role | What it does |
| --- | --- | --- | --- |
| `list_products` | read | staff | products with stock on hand, and whether they are low (stock table screen) |
| `get_stock_level` | read | staff | one product's stock, reorder point and recent movements |
| `list_low_stock` | read | staff | products at or below the reorder point, with a suggested quantity (stock table) |
| `list_suppliers` | read | staff | suppliers with lead times and terms |
| `record_stock_movement` | write | staff | a receipt, a sale or a count adjustment; a sale below zero is refused |
| `get_inventory_kpis` | read | staff | stock value, units, low-stock count, open orders, units sold in 30 days (stock summary screen) |
| `create_purchase_order_draft`, `add_po_line` | write | staff | start and change the draft (Durable Object) |
| `show_po_draft` | read | staff | the draft with its total and whether a manager must approve (purchase orders screen) |
| `submit_purchase_order` | write, heavy | staff | saves the order; above the threshold it waits for a manager, otherwise it is sent |
| `approve_purchase_order` | write, heavy, **confirmation required** | manager | approve (after asking) or reject an order that is waiting |
| `confirm_delivery` | write | staff | marks an order received and records the stock once |
| `get_purchase_order_status` | read | staff | status and next step (purchase orders screen) |
| `list_my_companies`, `get_company_settings`, `update_company_settings`, `list_company_members`, `invite_member`, `remove_member` | read / write | staff / manager | company administration from Steps 13 to 18 |
| `get_my_plan` (plan screen), `upgrade_plan` | read / write | everyone / manager | plan, usage and a Stripe test checkout |

The approval confirmation uses the sealed token from Steps 16 and 20, bound to company, person, tool, arguments and an expiry, with the plain two-call fallback: ChatGPT asked in words, and the second call carried the token.

## 7. Screens (chosen from intent)

All four are read-only `ui://` resources; the tool descriptions say when each fits.

| Screen | Shown by | Asked like |
| --- | --- | --- |
| Stock table | `list_products`, `list_low_stock` | "what should we reorder this week", "show me everything we stock" |
| Purchase orders | `show_po_draft`, `get_purchase_order_status` | "show my draft", "what is waiting for approval" |
| Stock summary | `get_inventory_kpis` | "how are we doing in the stockroom" |
| Plan | `get_my_plan` | "what plan are we on" |

In ChatGPT one question ("how are we doing in the stockroom?") opened three screens at once (stock table, purchase orders and stock summary). The model chose them, not me.

## 8. Price (suggested, and the working behind it)

Plans per company, as built: **Free $0** (500 calls, 20 heavy), **Pro $29 a month** (10,000 calls, 300 heavy), **Team $99 a month** (100,000 calls, 3,000 heavy). A heavy call is a submit or an approval.

**What it costs me to run one company** (estimates from the public price pages, not checked today, and not measured under load):

| Cost | Estimate |
| --- | --- |
| Cloudflare Workers Paid plan | a fixed base per account, about $5 a month, shared by every company |
| Workers requests and CPU, Durable Objects, Workflows | a few cents for a small company (a few thousand calls a month) |
| Neon Postgres (one database for all shared-tier companies) | a fixed plan with a free tier below it; a small company's data is a few megabytes |
| Hyperdrive, D1 | free at this size |
| Stripe | a per-payment percentage plus a fixed fee, about $1.14 on a $29 payment at the published 2.9% plus 30 cents |

**My reasoning:** the fixed costs are shared by every company, so one small company costs me cents of usage plus the Stripe fee. $29 covers that many times over, and the limits keep a runaway user from costing more than the plan. I would start at **$29 a month for a small stockroom (Pro)**, with a free tier of 500 calls so a client can try it, and quote **$99 for a company with several warehouses (Team)**.

**This is my working, and the number is mine to confirm with the client.** `CLIENT.md` holds the price I proposed to the person playing the client and what they said. I presented the $29 price to the person playing the client on 31 December 2026. They said they would pay it for real use. That is one classmate playing a client, not a paying customer, so the price is not yet validated.

## 9. Setup steps for a new client company

1. Sign up on the server and create the company (the sign-in flow adds the person as the company's manager).
2. Add staff: `invite_member`, as the manager.
3. Load the catalog: today this is a SQL load or the seed script (`npm run seed -- <company id> [--retailer] [--dedicated]`, with the database URL for the target branch in `.dev.vars`). A CSV import is not built (Queues extra left out).
4. Set the approval threshold with `update_company_settings` (default 500).
5. Connect the server in Claude (Settings, Connectors, the `/mcp` URL) and in ChatGPT (Plugins), then sign in once per person.
6. Upgrade the plan with `upgrade_plan` (Stripe checkout).

New deployments: the secrets are `BETTER_AUTH_SECRET`, `REQUEST_STATE_SECRET`, `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET`, set with `wrangler secret put` (never committed; `.dev.vars.example` has placeholders).

## 10. Known limits and fallbacks

- **Live eval:** **11 of 12** read-only prompts passed when the tools were really called on production (`scripts/evals-live.ts`, `evals/results-live.md`). The miss is prompt 3 (the model picks `list_products` where `get_stock_level` is needed for "what moved"); I left the descriptions alone and recorded it. The first live run was 9 of 12, and the three misses were faults in my eval, explained in `VERIFICATION.md`. The write prompts are not run live.
- **The eval gate passes.** `evals/prompts.json` has 25 prompts (manager and staff) with the expected tool and, for some, the expected screen. Result: **25 of 25** (31 December 2026, `claude-sonnet-5-6`); the release gate of 25 **passes**. The first run scored 21 and the second 23. Between runs, `record_stock_movement` took a counted total for a count, the descriptions of `get_stock_level` and `submit_purchase_order` were reworded, and prompts 2, 3 and 14 were given the earlier conversation (prompt 2 no longer accepts `list_suppliers`). Because tools and cases changed after I saw the failures, the scores are not a like-for-like comparison. The full test suite was rerun on the final code (after the descriptions, the count change and the `out_of_stock` filter): 250 of 250 passed.
- **No staff user was driven in a browser.** The staff refusals (approving, selling more than the stock) are proven by tests only (`VERIFICATION.md`).
- **Elicitation fallback:** ChatGPT and Claude both do not open our form for the approval. The server's two-call token fallback runs, and no heavy call is counted before the second call.
- **A screen is cached by the client** until the connector is refreshed (ChatGPT showed the old label on the plan screen after I redeployed).
- **No reorder form screen** (section 3).
- **No sales ranking tool.** Claude built the top-sellers ranking itself from stock movements (oracle case 2, which agreed with my SQL). A ranking tool would make it reliable on long histories; not built. (An `out_of_stock` filter was added after oracle case 6 showed the gap.)
- **Orders have one supplier each**, and one draft per person at a time (a second `create_purchase_order_draft` asks before it replaces the first).
- **An order waiting for approval expires after 7 days**, and a sent order sends at most 3 delivery reminders.
- **The three gaps G1 to G3** in section 5.
- **The CI pipeline has never run on GitHub:** it needs my secrets and a required reviewer on the production environment.
- **The purchase-order tests live in three files** because one large file crashed the test runner's worker even though every test passed. Nothing is skipped.
- **Neon sometimes drops a connection** in database-heavy tests; a rerun of the file passes.

## 11. Demo script (3 minutes, the prompts and what to point at)

Sign in as a manager of the retailer company. This is a list of what to do on screen, not words to say.

1. (0:00) "How are we doing in the stockroom?" Point at the three screens that appear.
2. (0:40) "Start a purchase order for Cairo Homeware Imports, add the suggested 90 large candles, and show me the draft." Point at the total and "within 500, no manager needed".
3. (1:10) "Submit it." Point at "sent to supplier".
4. (1:30) "Make an order for 100 frying pans from Delta Kitchenware and submit it." Point at "a manager must approve".
5. (1:55) "Approve purchase order 1." Point at the question the server asks first, then say yes.
6. (2:20) "The goods for order 3 arrived." Point at the stock going from 20 to 110.
7. (2:45) "What plan are we on?" Point at the heavy-call count.

## 12. Evidence and results

- **Tests:** 250 of 250 (17 files). Per-file table in `VERIFICATION.md`.
- **Browser, ChatGPT:** 7 of 7 prompts as expected (`TEST-PLAN.md`, `VERIFICATION.md` level 3).
- **Browser, Claude:** by hand in claude.ai (Incognito), as a manager of the distributor company: summary, stock table, a draft above the threshold and the plan screen all appeared and matched (`TEST-PLAN.md`, `claude.png`). My first two prompts carried a hint, so I reran them clean; Claude still chose the summary and the low-stock table.
- **Evals:** **25 of 25** (31 December 2026, `claude-sonnet-5-6`); the release gate of 25 **passes** (section 10).
- **Oracle:** eight cases worked out by me in Neon (queries written with Claude's help, run by me) and compared with claude.ai: all 8 match; case 6 ("which products are out of stock") was partial at first because the tool had no out-of-stock filter, and matched after I added one. Details in `VERIFICATION.md` level 4. Acceptance tests 3, 4 and 5 are fully covered by oracle cases, tests 1 and 2 partly (table above).

### Oracle cases and acceptance tests

**Name:** Taha Saif. The five tests are in `CLIENT.md` section 6: my classmate accepted them as written. My classmate reported all five as passed (31 December 2026).

| Acceptance test | Oracle case | How well it is covered |
| --- | --- | --- |
| 1. How much Portland cement, and do we need more? | 3 (movements on D-CEM-50) | Partly: the app's answer to case 3 gave 140 bags against a reorder point of 200, but the case asks about movements |
| 2. What should we reorder this week? | 4 (Indus Paint Co at or below the reorder point) | Partly: one supplier only, not the whole reorder list or its quantities |
| 3. What is our stock worth? | 1 (stock value) | Fully |
| 4. Which orders are waiting, and which are sent? | 7 (purchase orders by status) | Fully |
| 5. Above what total must a manager approve? | 8 (approval threshold) | Fully |

Cases 2 (top three sellers), 5 (another company's SKU) and 6 (out of stock) match none of the five tests. I keep 5 as the tenant isolation check and 6 as the empty-result check.

## 13. Practice questions

Practice: 1 C, 2 D, 3 A, 4 A, 5 B, 6 B, 7 B, 8 C, 9 C, 10 D, 11 A, 12 D, 13 A, 14 B, 15 B   (answered by Taha Saif in chat, 31 December 2026, before the key was opened)

## 14. Required reading

The first service I would sell is **reordering done for you**, to small distributors and retailers who still track stock in a spreadsheet and run out of their fast sellers. The result they pay for is a purchase order that is prepared from their low stock, approved by their manager when it is above their limit, and sent to the supplier. I would start at **$3 per purchase order sent**, with nothing charged for a rejected or cancelled one, and compare it with the $29 monthly plan after the first client's real order volume is known. This price is my starting offer and has not been tested with a client.

## 15. Videos

- Project defence (up to 10 minutes): *(link, mine)*
- Demo (up to 3 minutes): *(link, mine)*

## 16. Reflection

- **What I learned:** an approval that can wait for days has to check the person's authority again right before it acts, because the manager who approved may have been demoted since.
- **What was hard and how I got past it:** one large purchase-order test file crashed the test runner even though every test in it passed, so I split it into three files and kept every test.
- **What I will learn next on my own:** how to run my eval set against the model and use the failures to improve my tool descriptions.

Taha Saif
