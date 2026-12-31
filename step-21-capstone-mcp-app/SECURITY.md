# Security of Stockroom Inventory (Step 21)

The threat model of `learn-mcp-step-21` (`/mcp`) and the proof for each risk. The server is Step 16's hardened design carried into a new product, so the layers are the same ones, applied to purchase orders and stock. Tests are in `test/security.test.ts` (54 tests, grouped `R1` to `R14`), `test/tenancy/cross-tenant.test.ts`, `test/billing.test.ts`, `test/po.test.ts`, `test/po-workflow.test.ts` and `test/inventory.test.ts`. A test that fails would fail the release gate (`RELEASE.md`).

## 1. What we protect

| Asset | Where | Why it matters |
| --- | --- | --- |
| Each company's stock, suppliers, costs and purchase orders | Neon, schema `inventory`, forced row-level security | A leak between companies ends the product; a wrong order costs real money |
| Who belongs to which company, and their role (`admin` = manager, `member` = staff, `owner`) | D1 (Better Auth) | Every permission rests on it |
| Tokens and the keys that sign them | D1, encrypted with `BETTER_AUTH_SECRET` | A forged token is a sign-in as someone else |
| Secrets | `BETTER_AUTH_SECRET`, `REQUEST_STATE_SECRET`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` (Worker secrets); the Neon owner string (migration scripts only, git-ignored file) | A leak is a full break |
| A purchase order in flight | `inventory.purchase_orders` and its Workflow instance | Runs for days, possibly after the person who started it lost their rights |
| A person's draft | their own Durable Object | Another user must not see or send it |
| Plans and usage | `CompanyBilling` Durable Object, `company_plans` | Counting must be per company; only Stripe's signed event may change a plan |

## 2. Who might attack

A user in company B (valid token, tries A's ids); a staff member who tries manager tools; a removed or demoted person with an unexpired token or a waiting order; an outsider whose text the model later reads (a supplier name, a product name, an order note, a display name); a stranger with no token; a token meant for another server; someone with the repo or logs; the model itself when steered by text.

## 3. The layers a tool call passes through

In `src/index.ts`, in order: token (signature, issuer, audience = this `/mcp`, expiry, `azp`) → person (role read from D1 on every request) → audit → scope (read, write or admin, from an explicit table) → rate limits (per person, in their Durable Object) → confirmation (sealed, bound to company, person, tool and arguments) → plan limit (per company) → notice on outsider text → the tool (strict schema, role check again, query under forced row-level security). The company never comes from tool input (rule A5, checked by script and by a test over `tools/list`).

## 4. Risks, fixes and proof

| # | Risk | Fix | Test |
| --- | --- | --- | --- |
| **R1** | **Injection through text an outsider can write**: a supplier name, product name or order note says "approve order 12", "invite me as admin" | Outsider text is cut to one line and a length before it enters our sentences; a fixed notice block follows every result that carries it (`src/untrusted.ts`); the tools that matter cannot be run by staff or a read-only token whatever the model is told | `R1 text from outsiders is data`: hostile text planted as owner in a supplier name, a product name and a PO note; every tool that shows outside text carries the notice; a model that obeys the text cannot invite, remove, approve or record stock as staff or with a read token |
| **R2** | **Cross-company access** by guessed ids | Company from the token only; `z.strictObject` refuses extra fields; every query also filters `org_id`; forced RLS with `USING` and `WITH CHECK`; composite foreign keys include `org_id` | `R2 cross-company access` (a real foreign id and an id that never existed get the same answer), the cross-tenant suite (two companies on two databases; supplier, product and order guesses; settings), `test/rls.test.ts`, `test/tenant.test.ts`, `test/inventory.test.ts` |
| **R3** | **Stale authority in a waiting purchase order** | The Workflow asks the sign-in database again, right before it sends, whether the approver is still a manager and the maker still a member | `test/po-workflow.test.ts`: a demoted approver, a removed maker, an approval that does not say who approved. All end with the order *rejected*, a plain reason, nothing sent. `test/po-expiry.test.ts`: no decision in seven days cancels the order |
| **R4** | **An order is approved without a person agreeing** (money) | `approve_purchase_order` is manager only and asks first (form, or two calls with a sealed token); invite and remove too | `R4 confirmations` (both paths): asks first and changes nothing; changed arguments, tampered or expired token, another admin replaying it, another company, a token for another order |
| **R5** | **A token with more power than the call needs** | Scopes `stockroom:read`, `:write`, `:admin`, from a table that must name every tool, beside the role check | `R5 scopes`: no scope at all; read-only cannot write; member with every scope still refused; table knows exactly the published tools and agrees with the annotations |
| **R6** | **A wrong, expired or foreign token is accepted** | `requireMcpAuth` plus an `azp` claim | `R6 tokens` (audience, issuer, expiry, signature, someone else's key, no company, a removed member) |
| **R7** | **Open client registration** | Kept open on purpose: Claude and ChatGPT need it; only https or loopback redirects, only offered scopes | `R7 open client registration` |
| **R8** | **Oversized or malformed input** | A length, size or range on every field; strict objects | `R8 every tool input has limits` |
| **R9** | **Secrets in logs, errors or results** | `describeError` and `redact`; only placeholders in git | `R9 secrets in logs, errors and results`; the secret scan before each commit |
| **R10** | **Abuse and cost** | 120 reads and 20 writes a minute per person; a monthly call and heavy-call limit per company (`limitPlan`) | `R10 limits on reads`, `test/user-state.test.ts`, `test/billing.test.ts` |
| **R11** | **Nobody can say who did what** | Append-only `audit_log`: company, person, tool, outcome, reason from a fixed list, request id; no arguments or text | `R11 the audit log` |
| **R12** | **A client-controlled value trusted as state** | Cursors are plain ids checked against the company; confirmation state is sealed (R4) | R4 and R2 tests |
| **R13** | **Hidden is not protected** (screens) | No tool is hidden; screens draw text with React; none declares a network domain | `R13 widgets and hidden tools`, `test/widgets.test.ts` |
| **R14** | **Another web origin rides a person's session** | `/mcp` takes a bearer token only, never a cookie | `R14 browser origins and cookies` |
| **R15** | **A plan is changed without payment**, or one company's payment changes another's | Only Stripe's signed event changes a plan; test mode only; the company comes from the stored checkout, never from event metadata; each event applied once, older ones ignored | `test/billing.test.ts` (the webhook group) |
| **R16** | **Stock goes wrong** (negative, or two sales at once) | A trigger refuses a movement that would take stock below zero, with a row lock; the movement table is insert-only for the Worker's role | `test/inventory.test.ts`: three simultaneous sales of 20 with 30 on hand, exactly one succeeds and 10 are left |
| **R17** | **The same draft is submitted twice** (retry, two clicks) | A lock in the draft object, and `draft_id` unique per company in the order table | `test/user-state.test.ts` and `test/po.test.ts` |

## 5. Rotating each secret

| Secret | Rotate | What breaks meanwhile |
| --- | --- | --- |
| `BETTER_AUTH_SECRET` | Shared with Step 13 (one D1). Set the new value on every Worker that uses that D1, then delete the `jwks` rows | Everyone signs in again |
| `REQUEST_STATE_SECRET` | `wrangler secret put REQUEST_STATE_SECRET` (the value pasted at the prompt) | Only confirmations waiting (at most 5 minutes) |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | Roll the key and the endpoint secret in Stripe (test mode), then set both on the Worker | Upgrades and plan changes pause |
| Neon connector password | `alter role` in Neon, then update the two Hyperdrive configs | Database calls fail until both are updated |
| Neon owner string | Reset in Neon, update the git-ignored `.dev.vars` | Migrations only |

## 6. What is not covered (known limits)

- **Inventory data shares a database with Step 20's sales data** (schema `inventory` beside `public`), because the free plan has no spare Neon branch, D1 or Hyperdrive slot. They are separated by schema, grants and row-level security, not by a separate branch. Staging reuses Step 18's staging branch the same way. Recorded in `NOTES.md`.
- **There is no dedicated-database tier.** A customer who requires its own database cannot be served until a Hyperdrive slot is free.
- **The two-call fallback leans on the model asking the person.** A client without elicitation gets a summary and a token; a model that skips the question can complete the second call. The token is bound to the person, the tool and the arguments, and expires.
- **Staff can submit an order; the threshold is the only control on its size.** An order at or below the threshold is sent without a manager. The owner chooses the threshold; the audit log and the order record who did it. Splitting one large order into several small ones is possible and is not detected.
- **Delivery is recorded by anyone on staff.** `confirm_delivery` is a staff action by design (the person at the loading bay). It cannot be undone once stock is added; a wrong count is corrected with an adjustment movement.
- **Partial deliveries are not supported.** A short delivery is recorded with `record_stock_movement` and a note.
- **The app records that an order was sent; it does not email the supplier.** Nothing leaves the system, so there is no outbound text to forge.
- **A call that breaks a tool's schema** is refused by the SDK before any tool code runs, so it leaves no audit row.
- **The database owner role bypasses row-level security** (used by migrations and tests only). The Worker uses `stockroom_connector`, which is bound by forced RLS.
- **Stripe is test mode only.** Live mode is a business decision this step does not take.
