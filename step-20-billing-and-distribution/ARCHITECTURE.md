# Architecture: the boundaries of the Stockroom server

These are the few rules every change must stay inside. They exist because coding agents write most of this code and nobody reads every line, so the shape of the server is governed by rules that a script checks (`scripts/check-architecture.sh`, run in CI on every push and by `npm run check:architecture`).

**The rules are mine.** I decided each one after Claude described what the code did today and proposed it. An agent may propose a change to a rule, but a rule and the code it governs are never changed in the same commit: change the rule alone first, with a reason, then the code.

## The rules

| # | Rule | Why | What the check looks for |
| --- | --- | --- | --- |
| **A1** | Only `src/db.ts` may import the `pg` driver (`import type` is allowed anywhere), and only `src/db.ts` (and the script helper `src/seed.ts`) may open a transaction or call `set_config`. Everything else gets a tenant-bound client from `forTenant` or `data.run` | One place sets the company for row-level security. If a file connected on its own, it could forget to | A runtime `import … from "pg"`, `new Client(` or `new Pool(` outside `db.ts`; `set_config` or `begin` outside `db.ts` and `seed.ts` |
| **A2** | KV keys and Durable Object names are built only by `tenantKey` and `tenantObjectName` in `src/tenant.ts`. `idFromName` appears only in `user-state-client.ts`, with `tenantObjectName(...)`; KV is used only in `company-tools.ts`, with keys from `tenantKey(...)` | The company is in every key, and the helpers refuse a company or user id that could be used to reach into another's name | `idFromName(` outside `user-state-client.ts` or without `tenantObjectName(`; `KVNamespace` or `SETTINGS` outside `index.ts` and `company-tools.ts`; a `kv.get`, `put` or `delete` whose key is not `key` or `tenantKey(…)`, and a `key` not made by `tenantKey(` |
| **A3** | Secrets are read from `env` only in `src/index.ts` and in `src/db.ts` and `src/router.ts` (database connections). Everything else receives what it needs as an argument. (`src/seed.ts` is a script helper and is exempt) | A secret that only three files can name is a secret that cannot be logged or returned by a tool by mistake | `BETTER_AUTH_SECRET`, `REQUEST_STATE_SECRET`, `DATABASE_URL`, `ENTERPRISE_DATABASE_URL` or `.connectionString` in any other `src/` file (comment lines are ignored) |
| **A4** | `src/index.ts` is imported by nothing. `src/` never imports from `test/`, `scripts/` or `widgets/` (only the built `widgets-dist`). Widgets never import from `src/`. The five tool modules never import `confirm`, `scopes` or `audit`: the guards are applied only in `index.ts`, so a tool cannot skip or change them | The guards wrap `registerTool` in one place. If a tool could reach them it could also bypass them | Those imports, by pattern |
| **A5** | No tool input schema has an `orgId`, `org_id`, `userId` or `user_id` field. The company and the person come only from the verified token | A tool that takes a company as input lets a caller name another company | `org_id`, `orgId`, `user_id` or `userId` followed by `z.` in a tool module; and a test that reads every published tool schema (`test/architecture.test.ts`) |

The tool modules are `tools.ts`, `company-tools.ts`, `draft-tools.ts`, `playbook-tools.ts`, `search-tools.ts` `dashboard-tools.ts` (Step 19) and, new in Step 20, `billing-tools.ts` (`get_my_plan`, `upgrade_plan`), and, new in Step 19, `dashboard-tools.ts` (`get_kpi_summary`, `get_sales_forecast`). It is listed in `scripts/check-architecture.sh` like the others, so it may not import the database driver or build tenant keys by hand. The date and forecast arithmetic is in `src/dashboard.ts`, which is pure: it imports nothing and touches no data.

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
