# Production plan (Step 18): read it, then approve or change it

Nothing in this plan has been done yet. The code was copied from Step 17 and renamed to `learn-mcp-step-18`; no cloud resource exists for Step 18. **Each item under "What I will create" needs your yes, one at a time.**

## Changes to the plan (2026-12-29, decided by Taha Saif: "keep all resources")

The free plan is full on D1 (10 of 10) and on Hyperdrive (10 of 10), and Taha Saif chose to keep every earlier step's resources. So two rows of the table below changed, and they are **known gaps**, not hidden ones:

- **G1. Staging uses production's sign-in D1** (`learn-mcp-step-13-auth`), not a D1 of its own. Users, companies and sign-in keys are shared between staging and production, and staging needs the same `BETTER_AUTH_SECRET`. This weakens the checklist item "no tenant data or settings are shared between environments" for the sign-in data only. Business data (Neon branch), settings (KV), queues, workflow and Durable Objects are separate.
- **G2. Staging has no dedicated-database (enterprise) binding.** A Hyperdrive config can reach one database only, and there was no slot for a second staging config. A company on the dedicated tier fails closed on staging ("No database is configured for HYPERDRIVE_ENTERPRISE"). The cross-tenant suite in CI still covers the enterprise tier, because the tests connect to the enterprise test database directly. Staging must never be bound to production's enterprise config.
- **A consequence to solve (not yet done):** the oracle in `verification/oracle.md` is about *Stockroom Enterprise Retail*, which is on the dedicated tier, so the oracle and browser check cannot run on staging as it stands. The planned fix is to copy that company's rows from the staging branch's `stockroom_enterprise` database into the staging branch's shared database (same company id, so the frozen answers still apply) and set that company's tier to shared **on the staging branch only**. It writes to the staging branch only, needs its own approval, and makes the staging oracle run valid. If it is not done, the release gate cannot be met for this release.
- Created so far: KV (2), queues (8), Neon branch `step-18-staging`, and one Hyperdrive config `learn-mcp-step-18-staging` (id in `wrangler.jsonc`). Not created, because of the limits: a staging D1 and a staging enterprise Hyperdrive config.
- Wrangler prints a warning on a staging deploy that `HYPERDRIVE_ENTERPRISE` is missing from `env.staging`. That is G2 on purpose.

## What stays the same

The server, its tools, the security layers of Step 16 and the logs and traces of Step 17 do not change. This step changes where and how the server is released, not what it does. The only code edits are the server name, the config and the CI.

## Decisions already made

| Question | Decision |
| --- | --- |
| Config tool | **Wrangler `env` blocks** in `wrangler.jsonc` (`staging`, `production`), as in Steps 4 to 17. The README says `cf --mode`; `cf` is not installed here and moving to it would rewrite the build. NOTES.md will say so. |
| Domain | **workers.dev** for both environments. The custom-domain block is written in the config but commented out, and NOTES.md says it was not attached. |
| Release method | `wrangler versions upload`, then `wrangler versions deploy` (10 percent, then 100 percent), and `wrangler rollback`. This gives a gradual rollout and a one-line rollback without a rebuild. |

## The three environments

| | dev (laptop and tests) | staging | production |
| --- | --- | --- | --- |
| Worker | `wrangler dev`, vitest | `learn-mcp-step-18-staging` | `learn-mcp-step-18` (the URL I submit) |
| URL | local | `https://learn-mcp-step-18-staging.taha-mcp.workers.dev/mcp` | `https://learn-mcp-step-18.taha-mcp.workers.dev/mcp` |
| Sign-in D1 | local miniflare | **new** `learn-mcp-step-18-staging-auth` | `learn-mcp-step-13-auth` (shared with Steps 14 to 17, as before, with the same `BETTER_AUTH_SECRET`) |
| Neon data | the test branch from `.dev.vars` | **new branch** `step-18-staging`, copied from `step-10` | branch `step-10` (shared with Steps 10 to 17, as before) |
| Hyperdrive (shared and enterprise) | local connection strings | **2 new configs** for the staging branch, query cache off | the existing two configs (shared with Steps 10 to 17) |
| KV (settings) | local | **new** `learn-mcp-step-18-staging-settings` | **new** `learn-mcp-step-18-settings` |
| Queues | local | **4 new** (`-staging-order-imports`, `-staging-events`, and a dead-letter queue each) | **4 new** (`learn-mcp-step-18-order-imports`, `-events`, and a dead-letter queue each) |
| Workflow and Durable Object | local | `learn-mcp-step-18-staging-sales-report`, its own `UserState` | `learn-mcp-step-18-sales-report`, its own `UserState` |
| Secrets | `.dev.vars` | own `BETTER_AUTH_SECRET` and `REQUEST_STATE_SECRET` | `BETTER_AUTH_SECRET` (same as Step 13) and its own `REQUEST_STATE_SECRET` |

**No data or setting is shared between staging and production**: staging has its own D1, Neon branch, KV, queues and secrets, so a staging test cannot overwrite a production setting (practice question 14). Production shares the Neon branch, the Hyperdrive configs and the D1 with earlier steps on purpose, as Steps 14 to 17 did, to stay inside the free plan. That sharing is between production and my earlier steps, not between staging and production, and NOTES.md will say so.

### The one thing I need from you: a free D1 slot

The free plan allows 10 D1 databases and all 10 are used. Staging needs its own. **You delete one old step's sign-in database in the Cloudflare dashboard, and tell me which.** The cost is that the Worker for that step can no longer sign anyone in. If you would rather not break an earlier step, the fallback is staging sharing a D1 with production, which I would record as a known gap against the "nothing shared between environments" checklist item.

## What I will create (each with your yes first)

1. Neon branch `step-18-staging` from `step-10` (all databases on it, including the dedicated enterprise one). It is a copy of the data today, so the oracle answers of Step 17 are valid on it.
2. Two Hyperdrive configs for that branch. The command holds a database password, so I write the file without it and **you run the create command in your own terminal**.
3. D1 `learn-mcp-step-18-staging-auth`, with the auth migration applied (after you free a slot).
4. KV namespaces `learn-mcp-step-18-staging-settings` and `learn-mcp-step-18-settings`.
5. Eight queues (four for each environment).
6. Secrets on both Workers, set from local files without printing them. Staging gets new values. Production gets the same `BETTER_AUTH_SECRET` as Step 13 and a new `REQUEST_STATE_SECRET`.
7. First deploys: staging, then production. A deploy publishes a public URL.

## The pipeline (CI)

On every push to this folder: architecture check, type check, tests with the **cross-tenant suite as its own step** (as in Step 17). On a merge to `main`:

1. Deploy to **staging** (`wrangler deploy --env staging`).
2. Run the **cross-tenant suite against staging** and the **automated eval** against staging with a key kept only for the evals. If the pass rate drops below the baseline (30 of 30 on the choice-only run), the release stops here.
3. **Manual approval** (a GitHub environment named `production` with me as the required reviewer). Then `versions upload`, `versions deploy` at 10 percent, a smoke test, then 100 percent.

Things only you can do, and none of them goes through me: create a Cloudflare API token limited to this account's Workers (`CLOUDFLARE_API_TOKEN`, plus `CLOUDFLARE_ACCOUNT_ID`) and an Anthropic key used only for CI evals (`EVAL_ANTHROPIC_API_KEY`, not your personal key), add them as GitHub Actions secrets, and create the two GitHub environments. I write the workflow; I never see a token.

## The release gate and the review

- **Before production:** rerun the oracle comparison and the browser check on staging, and update `VERIFICATION.md` for the commit being released. The oracle answers stay yours; I run only the app side.
- **`REVIEW.md`:** the rules a release is reviewed against (plan followed with no change outside it; tenant isolation, permissions and secrets; `ARCHITECTURE.md`; tool schemas, descriptions and annotations; `VERIFICATION.md` matching the commit). Findings are marked blocking, important or minor. I draft it, you approve it, then I review this release against it.
- **Release checklist and cross-client test plan:** `RELEASE.md` (versioning, changelog, gradual rollout, rollback, what to watch in the logs and traces) and `TEST-PLAN.md` (every tool and widget in Claude and ChatGPT).

## Not doing

- No production deploy while any blocking finding or required check is open.
- No migration in this step. No change to a tool, schema or description unless the review finds a fault.
- No custom domain (see above). No `cf` CLI migration.
