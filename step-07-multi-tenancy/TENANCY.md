# TENANCY.md: how Stockroom keeps companies apart

Decision record for step 07. Stockroom signs many small distributors on a shared plan and one large retailer that insists on its own database and its own sign-in. One deployment serves them all.

## 1. The three isolation models

| | **Shared tables + row-level security** (pool) | **Schema per company** (bridge) | **Database per company** (silo) |
| --- | --- | --- | --- |
| Isolation | Policy on every table, forced, keyed on `app.tenant_id`. One missed policy or one missing `set_config` is a leak, so it must be tested | Each company's tables live in its own schema. A wrong `search_path` is the leak | Strongest: a different database, a different connection |
| Cost | Lowest: one database for hundreds of companies | Low, but catalog size grows with companies | Highest: a database (and often compute) per company |
| Migrations | One run | One run per schema: hundreds of runs, and one failure leaves companies on different versions | One run per database, same problem |
| Noisy neighbour | One company's heavy query slows everyone | Same compute, same problem | Isolated compute per company |
| Backup and restore | Restore means restoring everyone, or surgery on rows | Per-schema dump is possible but awkward | Restore one company on its own, by itself |
| Compliance (data residency, "our data in a separate database") | Hard to argue | Hard to argue | Easy to argue and to audit |
| Per-company extensions or indexes | No | Possible | Yes |

## 2. Decision

- **Most companies: shared tables with forced row-level security.** The small distributors are many, similar and low-value individually. Cost and one migration run matter most. This is what steps 5 and 6 built.
- **The enterprise company: a dedicated Neon database.** The large retailer insists on its own database. It also gets its own Hyperdrive config, so its connections, caching rules and compute budget are its own.
- **Not chosen: a schema per company.** It has the migration cost of a database per company and an isolation story that is weaker than a database. It adds nothing either tier needs.
- **Both tiers use the same tables, the same numbered migrations and the same row-level-security policies**, so an enterprise company is protected twice: by its own database and by the policy. Tools do not know which tier they run on.

How big a step is "dedicated"? In this bootcamp the dedicated database is a second Postgres database on the same Neon branch (`stockroom_enterprise` on `step-07`). It has its own connection string, Hyperdrive config and data, but shares the branch's compute and backups. A real enterprise contract may need a separate Neon *project* for separate compute, backups and region. The router does not change for that: only the Hyperdrive config the binding points to.

## 3. How a request finds its company

1. **The token fixes the company.** The person chooses a company when they connect. The access token carries `org_id` and cannot be changed. No tool, resource or prompt takes a company or user ID.
2. **Membership and role are read on every request** from the `member` table (D1). A removed member gets 403 on their next call, and a demoted admin loses admin tools on their next call. This closes the gap the book describes (a removed person's token keeps working until it expires).
3. **The tenant module** (`src/tenant.ts`) holds `TenantContext = { orgId, userId, role, tier }`, resolved once per request in `src/index.ts`.
4. **The tenant router** (`src/router.ts`) reads the company's own row in `tenants` (shared database, under row-level security) and picks the database: `HYPERDRIVE` or `HYPERDRIVE_ENTERPRISE`. A `tenants` row can only name a binding on a fixed allow-list (a check constraint in the database and a second check in the Worker), and a missing binding fails closed rather than falling back to the shared database.
5. **One transaction per call, company set for that transaction only** (`forTenant`, as in step 6), so a pooled connection never carries the last call's company.
6. **The Worker holds no connection string.** It sees only the Hyperdrive bindings. Only the migration and seed scripts use the owner's connection strings, from the git-ignored `.dev.vars`.

## 4. Every place the server touches company data

| Place | How it gets the company | What stops a leak |
| --- | --- | --- |
| Sales tools (`describe_schema`, `answer_business_question`, `list_orders`, `get_sales_summary`, `create_order`, `compare_designs`) | `TenantContext` from the token, through the router | `$1 = orgId` in every query **and** forced RLS **and** (enterprise) a separate database |
| Company settings (`get_company_settings`, `update_company_settings`) | Same | RLS on `company_settings`; KV key `org:<orgId>:settings`; admin check from the database role |
| Member tools (`list_company_members`, `invite_member`, `remove_member`) | Same (D1 queries bound to `orgId`) | Every statement is filtered by the caller's `organizationId`; admin only; cannot remove yourself or the owner |
| `list_my_companies` | The caller's user id | Lists only the caller's own memberships |
| Workers KV | `tenantKey(ctx, ...)` | Keys always start with the company; unsafe characters are refused so keys cannot collide |
| Durable Objects, queues, Workflows, tasks, events (later steps) | `tenantObjectName(ctx)` and `TenantEnvelope` | Helpers exist and are tested here so later steps must use them |
| Logs | Add `orgId` only through the context | Never log tool arguments or row data |
| Resources and prompts | None are registered in this step | A test proves a URI naming another company reads nothing |
| Hyperdrive | One config per database | Query caching is **off** on each, so a cached result can never be served to another company |

## 5. Inviting people (and the limit that comes with it)

`invite_member` writes an invitation row in D1 for an email address; `remove_member` deletes the membership. Better Auth's organization endpoints expect a browser session, not the connector's OAuth token, so the tools write through D1 themselves after checking the caller's admin role.

The server sends no email. The invitee opens `/accept-invitation`, signs in, and enters the invitation id. Better Auth accepts it only for a signed-in user whose email matches the invitation.

**Limit, written down on purpose:** this server does not verify that a person owns the email address they sign up with (it sends no verification email). So whoever signs up with an invited address can accept that invitation. An admin should therefore invite only addresses they trust, and the invitation id is the second factor: it is random and shown only to the admin. A product would add email verification before accepting; that is outside this step.

## 6. Test results

`npm test` runs against a real Postgres (the `step-07-dev` Neon branch, both databases), never a mock.

Run on 2026-12-27: **6 test files, 83 tests, all passing** (about 4 minutes, because every test signs in through the real OAuth flow).

The Worker and every isolation check connect as the least-privilege `stockroom_connector` role, which has no `BYPASSRLS`. Seeding and clean-up use the owner role. A first run connected as the Neon owner role by mistake: that role bypasses row-level security, so five isolation checks failed. That is why the suite must never use the owner role for the checks themselves.

`test/tenancy/cross-tenant.test.ts` has one shared-tier company (A) and one dedicated-tier company (B, in its own database). Every attempt below must fail:

| Attempt | Result |
| --- | --- |
| A orders for, or lists, a customer that exists only in B | `Not found.` / empty list |
| Both companies guess the same order numbers | each gets only its own orders |
| A reads a resource URI or prompt that names B | error, and B's id never appears in the reply |
| A tool argument that names another company (`org_id`, `orgId`, `company`) | ignored, A's own data returned |
| A query with no `WHERE` clause, on the shared and on the dedicated database | only the company set for the transaction comes back |
| A query with no company set | zero rows |
| A write for another company | refused by row-level security |
| A reads B's `tenants` row | zero rows |
| A's settings in KV and in the database | B still sees its own defaults; keys are `org:<orgId>:settings`; the bare key `settings` is never written |
| A member changes settings, invites or removes people | 403 |
| A demoted admin, with the same token | 403 on the next call |
| A removed member, with the same token | 403 on the next call |
| A switches company through the sign-in service to one they are not in | refused |
| A stranger accepts an invitation made for someone else's email | refused, no membership created |
| A `tenants` row naming a binding outside the allow-list | refused by a check constraint (the Worker checks it again) |
| Any tool input named like a company, user, tier or database | none exists |

`test/tenant.test.ts` covers the helpers (`tenantKey`, `tenantObjectName`, `TenantEnvelope`) and the router allow-list.

## 7. Confirming which database a company reached (deployed)

Row counts through the connector are not enough on their own: two companies in one database also show different counts. Claude pointed this out during the client test. The proof is to ask each database directly, as the owner, for each company's rows:

| Company | Rows in the shared `neondb` | Rows in the dedicated `stockroom_enterprise` |
| --- | --- | --- |
| Shared-tier company (Claude user) | 12 customers | 0 |
| Enterprise company (ChatGPT user) | 0 | 13 customers (12 demo plus one that exists only here) |

Checked on 2026-12-27 with a short script that sets `app.tenant_id` and counts customers in each database. The `tenants` row in the shared database says `dedicated` for the enterprise company only. The Worker holds no connection string, so the only route to either database is its Hyperdrive binding: `HYPERDRIVE` for the shared one and `HYPERDRIVE_ENTERPRISE` for the dedicated one (both with query caching off, connecting as `stockroom_connector`, which has no `BYPASSRLS`). `npx wrangler hyperdrive get <id>` shows the database each config points at.

## 8. Strict tool inputs

Every tool input is a strict schema, so an argument the tool does not define (`company_id`, `org_id`, `company`) is refused with `Unrecognized key` instead of being ignored. ChatGPT first sent `company_id: "demo"` to the earlier build, which ignored it and returned the caller's own data. Both behaviours are safe, but a clear refusal is a better signal to the model and to a reviewer, and the README asks for the attempt to fail. Seen in both clients on the deployed server.

## 9. The company picker

A person who belongs to two companies chooses one when they connect, and the token then speaks for that company only. To work in the other, they reconnect and pick again; no tool switches company. `list_my_companies` says so. The picker is checked on the deployed server in Claude (see `claude-picker.png`) and by `test/picker.test.ts`, after it looped once deployed (cause and fix in NOTES.md).
