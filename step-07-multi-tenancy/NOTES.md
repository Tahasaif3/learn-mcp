https://learn-mcp-step-07.taha-mcp.workers.dev/mcp

# step-07-multi-tenancy — notes

Isolation model, decision and test results: see [TENANCY.md](TENANCY.md).

## What I built

| Piece | File |
| --- | --- |
| One tenant context per request (`orgId`, `userId`, role, tier) and the key, object-name and envelope helpers | `src/tenant.ts` |
| Tenant router: shared database or the company's own dedicated database, behind one `data.run()` | `src/router.ts` |
| Company tools: `list_my_companies`, `get_company_settings`, `update_company_settings`, `invite_member`, `remove_member` | `src/company-tools.ts` |
| `tenants` and `company_settings` tables with forced row-level security | `db/migrations/0006_tenants_and_settings.sql` |
| Migrations across every tenant database; set a company's tier; seed a dedicated database | `scripts/migrate.ts`, `scripts/set-tier.ts`, `scripts/seed.ts --dedicated` |
| Cross-tenant suite (shared company A and dedicated company B) | `test/tenancy/cross-tenant.test.ts` |

## Resources for this step

- Worker `learn-mcp-step-07`, D1 `learn-mcp-step-07-auth`, KV `learn-mcp-step-07-settings`
- Neon branches `step-07` (from `step-06`) and `step-07-dev`, each with a shared database `neondb` and a dedicated database `stockroom_enterprise`
- Hyperdrive `learn-mcp-step-07-shared` and `learn-mcp-step-07-enterprise`, query caching off, connecting as the `stockroom_connector` role. The Worker holds no connection string.

## Client check

Two users in two companies, on the deployed server (screenshots `claude.png` and `chatgpt.png`):

| | Claude | ChatGPT |
| --- | --- | --- |
| Company and tier | Personal company, **shared** database | Personal company, **dedicated** database |
| Tools listed | company, settings, member and sales tools | the same |
| `describe_schema` customers | 12 | 13 (12 demo plus one only in the dedicated database) |
| Top customer | Lahore Traders, 1,235.30 over 18 orders | the same demo data |
| Admin changes settings | USD to EUR, threshold 0 to 2,500, read back | USD to PKR, threshold 0 to 5,000, read back |
| Argument naming another company (`company_id`, `company`) | refused: `Unrecognized key` | refused: `Unrecognized key` |
| After the other client changed its settings | unaffected | still PKR and 5,000 |

Problems hit: see the end of TENANCY.md section 6 (the owner role bypasses row-level security, so the isolation checks must use the connector role) and a Claude connector that skipped the sign-in page because an earlier session was still signed in on the same browser (fixed by connecting from a private window).

### A person in two companies (the company picker)

One Claude user belongs to two companies and picks each in turn when connecting (`claude-picker.png`). Connected to the **dedicated** company as a plain member, Claude showed 13 customers, and `update_company_settings` was refused with `403 Forbidden: only a company admin can change company settings`. The settings stayed PKR and 5,000, separate from the other company's EUR and 2,500.

**The picker looped on the deployed server** (it worked in every local test). A live request log (`wrangler tail`) showed `set-active` answering 200 and then the picker page reloading, with no `continue` request. Cause: the page sent the signed OAuth query with `set-active`, and the sign-in service answers any call carrying that query with `{"redirect": true, "url": "/select-company?..."}`, which the page followed. Fix: `set-active` carries no OAuth query; only `continue` does. `test/picker.test.ts` walks the page's calls and guards the page script. My earlier tests had called `set-active` without the query, so they never took the looping path.

## Practice

Practice: 1 D, 2 B, 3 A, 4 C, 5 B, 6 D, 7 C, 8 A, 9 B, 10 C

10 of 10 correct, answered on my own one question at a time, before the key was shown. Questions 1, 8 are Domain 1; 2 to 5 are Domain 7; 6 is Domain 2; 7 is Domain 4; 9 is Domain 3; 10 is Domain 8.

## Reflection

Taha Saif

- **What I learned:** the company must come only from the verified token, and every layer then has to carry it: one tenant context per request, a router that picks the shared or the dedicated database so tools never know the tier, company-scoped KV keys, and forced row-level security as the last guard.
- **What was hard and how I got past it:** my first isolation tests failed because I ran them as Neon's owner role, which bypasses row-level security, so I moved the Worker and the checks to the least-privilege connector role. Then the company picker looped only on the deployed server; I read a live `wrangler tail` log, saw `set-active` answer 200 with no `continue` after it, and found that sending the OAuth query with `set-active` made the sign-in service redirect back to the picker. I fixed the page and added a regression test.
- **What I will learn next on my own:** adding email verification before an invitation can be accepted (today anyone who signs up with an invited address can accept it), and per-company limits so one company's heavy use cannot slow the others.
