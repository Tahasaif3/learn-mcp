# Architecture: the boundaries of the Stockroom Inventory server

These are the few rules every change must stay inside. They exist because coding agents write most of this code and nobody reads every line, so the shape of the server is governed by rules that a script checks (`scripts/check-architecture.sh`, run in CI on every push and by `npm run check:architecture`).

**The rules are mine.** I decided each one after Claude described what the code did today and proposed it. An agent may propose a change to a rule, but a rule and the code it governs are never changed in the same commit: change the rule alone first, with a reason, then the code.

## The rules

| # | Rule | Why | What the check looks for |
| --- | --- | --- | --- |
| **A1** | Only `src/db.ts` may import the `pg` driver (`import type` is allowed anywhere), and only `src/db.ts` (and the script helper `src/seed.ts`) may open a transaction or call `set_config`. Everything else gets a tenant-bound client from `forTenant` or `data.run` | One place sets the company for row-level security. If a file connected on its own, it could forget to | A runtime `import … from "pg"`, `new Client(` or `new Pool(` outside `db.ts`; `set_config` or `begin` outside `db.ts` and `seed.ts` |
| **A2** | KV keys and Durable Object names are built only by `tenantKey` and `tenantObjectName` in `src/tenant.ts`. `idFromName` appears only in `user-state-client.ts`, with `tenantObjectName(...)`; this product has no KV cache at all (see Step 21 below), so no file may use KV | The company is in every key, and the helpers refuse a company or user id that could be used to reach into another's name | `idFromName(` outside `user-state-client.ts` or without `tenantObjectName(`; any `KVNamespace` or `SETTINGS` |
| **A3** | Secrets are read from `env` only in `src/index.ts` and in `src/db.ts` and `src/router.ts` (database connections). Everything else receives what it needs as an argument. (`src/seed.ts` is a script helper and is exempt) | A secret that only three files can name is a secret that cannot be logged or returned by a tool by mistake | `BETTER_AUTH_SECRET`, `REQUEST_STATE_SECRET`, `DATABASE_URL`, `ENTERPRISE_DATABASE_URL` or `.connectionString` in any other `src/` file (comment lines are ignored) |
| **A4** | `src/index.ts` is imported by nothing. `src/` never imports from `test/`, `scripts/` or `widgets/` (only the built `widgets-dist`). Widgets never import from `src/`. The five tool modules never import `confirm`, `scopes` or `audit`: the guards are applied only in `index.ts`, so a tool cannot skip or change them | The guards wrap `registerTool` in one place. If a tool could reach them it could also bypass them | Those imports, by pattern |
| **A5** | No tool input schema has an `orgId`, `org_id`, `userId` or `user_id` field. The company and the person come only from the verified token | A tool that takes a company as input lets a caller name another company | `org_id`, `orgId`, `user_id` or `userId` followed by `z.` in a tool module; and a test that reads every published tool schema (`test/architecture.test.ts`) |

The tool modules are `company-tools.ts`, `inventory-tools.ts` and `po-tools.ts` (listed in `TOOLS=` in the check script). `billing-tools.ts` (`get_my_plan`, `upgrade_plan`) is not in that list because it must import `confirm` for the sealed state it needs; it is reviewed by hand and covered by `test/billing.test.ts`.

## What the check does not prove

It looks at text, not meaning. It will not catch a boundary crossed through a re-export, a dynamic import, or a string built at run time, and it cannot tell that a tool passes the right tenant to a helper. The tests (the cross-tenant suite and `test/security.test.ts`) check the behaviour; this check only keeps the shape.

## Running it

```
npm run check:architecture
```

It prints each violation as `rule, file:line, the line`, and exits with 1 if there is any. It needs only `bash`, `grep` and `sed`, so it runs the same on a laptop and in CI.

## Step 20: where billing sits

- **The plan guard is a guard like the others.** `limitPlan` (`src/plan-guard.ts`) is applied only in `index.ts`, innermost of the guards, after `confirmTools`, so a confirmation round is not counted twice. A tool cannot skip it (A4).
- **Counting lives in one Durable Object per company**, `CompanyBilling` (`src/company-billing.ts`), named `org:<orgId>` by `companyBillingFor` in `src/user-state-client.ts` (A2). Its name is checked against the company it is asked about.
- **The webhook is the only thing that changes a plan.** `src/stripe-webhook.ts` verifies the signature, finds the company from the stored checkout record (never from Stripe metadata), and applies the change in `src/billing-store.ts`. `upgrade_plan` only creates a checkout session.
- **Pure arithmetic is separate** in `src/billing.ts` (plans, costs, limits) and `src/stripe.ts` (signature and event reading), both unit tested.
- **Secrets:** `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` are read in `index.ts` only, like the others (A3).

## Step 21: purchase orders, and one rule change

- **A purchase order is saved in Neon, and a Workflow lives it.** `submit_purchase_order` (`src/po-tools.ts`) writes the order and its lines in one tenant transaction, then starts `PurchaseOrderWorkflow` (`src/po-workflow.ts`) through the `PO_WORKFLOW` binding. The Workflow gets only the tenant envelope (company, person, request id), the order id and two flags. Everything it does goes through the tenant router with row-level security, like a tool.
- **Authority is re-checked at run time.** Right before it marks an order sent, the Workflow asks the sign-in database again whether the approver is still an admin and whether the person who made the order is still a member. A manager who is demoted or removed while an order waits cannot get it sent.
- **The draft is in the user's own Durable Object** (`UserState`, named `org:<orgId>:user:<userId>`, A2). It holds product ids and quantities only. The order records `draft_id`, unique per company, so submitting the same draft twice saves one order.
- **Approval is a tool and an event.** `approve_purchase_order` is admin only and goes through the confirmation guard; it updates the row and sends the approval event to that order's Workflow. If the event cannot be delivered, the row is put back to `pending_approval`.
- **Stock cannot go negative.** A trigger on `inventory.stock_movements` refuses a movement that would take stock below zero, so the rule holds even if a tool forgets to check it. The tools check first, for a friendlier message.
- **The rule change (A2): the KV cache was removed.** Step 20 cached company settings in KV. Step 21's settings are one small row, read straight from `inventory.company_settings` under row-level security, so there is no cache and nothing can be stale (a stale stock-or-approval setting is worse than a slow read). The A2 rule now says no file may use KV, instead of allowing it in one file. **Honest note:** the rule and the code it governs (`company-tools.ts`) were changed in the same working session and will land in the same commit for this step, which breaks my own rule above. The reason is that the step is one new product copied from Step 20 and nothing earlier is affected. I would not do this in a live project.
