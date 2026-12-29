https://learn-mcp-step-18.taha-mcp.workers.dev/mcp

# step-18-deploy-and-test — notes

**Status (30 December 2026): production is live (version d0ccd5b1 at 100%), staging is live, the pipeline has run end to end, and ChatGPT passed the cross-client plan on production.** The Claude run, screenshots, practice quiz, defence and reflection are still to do. Sections marked *pending* are filled in as the work happens, and nothing below claims a result that has not happened.

Evidence for this step is in: [plan.md](plan.md) (approved before any work), [REVIEW.md](REVIEW.md) (the rules a release is reviewed against, approved before the release) and [REVIEW-RESULT.md](REVIEW-RESULT.md) (the review of this release), [RELEASE.md](RELEASE.md) (the checklist, what to watch, rollback), [TEST-PLAN.md](TEST-PLAN.md) (the cross-client plan), [VERIFICATION.md](VERIFICATION.md) (the four levels, rerun on staging), [OBSERVABILITY.md](OBSERVABILITY.md) and [ARCHITECTURE.md](ARCHITECTURE.md).

## What I built

The server is Step 17's, unchanged except for its name (no tool, schema, description or migration changed, so `evals/tools.json` stayed the same). This step adds the way it is released.

| Piece | File |
| --- | --- |
| Two environments in one config: production (top level) and `env.staging`, each with its own KV, queues, workflow, Neon branch, Hyperdrive config and secrets | `wrangler.jsonc` |
| A guard that refuses a placeholder id, or any id shared between staging and production except the one known gap, or a staging binding to the enterprise database | `scripts/check-release-config.sh`, `npm run check:release:staging` / `:production` |
| Deploy scripts that run the guard first; a bare `npm run deploy` refuses and says which to use | `package.json` |
| A smoke test: an unsigned `POST /mcp` must return 401 with a `resource_metadata` link on the same host, and the protected-resource document must name that host's `/mcp` | `scripts/smoke.sh` |
| An eval gate: `npm run evals` exits 1 below `min_passed` in `evals/baseline.json` (30 of 30, from Step 17) | `scripts/evals.ts`, `evals/baseline.json` |
| The pipeline: architecture, type check, tests (cross-tenant suite as its own step), then deploy to staging, verify staging (smoke, cross-tenant suite on the staging branch, evals), then production only after a person approves: upload a version, 10 percent, smoke, 100 percent, smoke | `.github/workflows/step-18-ci.yml` (at the repo root, because GitHub reads workflows only there) |
| Release checklist, rollback steps, what to watch | `RELEASE.md` |
| Cross-client test plan: 30 tool rows and 4 widgets per client | `TEST-PLAN.md` |

## Resources for this step

Production Worker `learn-mcp-step-18` (first deploy by hand, then versions), staging Worker `learn-mcp-step-18-staging` (`https://learn-mcp-step-18-staging.taha-mcp.workers.dev/mcp`). Both have workers.dev on and preview URLs off.

| | Production | Staging |
| --- | --- | --- |
| KV settings | `learn-mcp-step-18-settings` (new) | `learn-mcp-step-18-staging-settings` (new) |
| Queues (each with a dead-letter queue) | `learn-mcp-step-18-order-imports`, `-events` | `learn-mcp-step-18-staging-order-imports`, `-events` |
| Workflow | `learn-mcp-step-18-sales-report` | `learn-mcp-step-18-staging-sales-report` |
| Neon | branch `step-10` (shared with Steps 10 to 17 on purpose) | branch `step-18-staging` (new, from `step-10`) |
| Hyperdrive | the Step 10 configs (shared, on purpose) | `learn-mcp-step-18-staging` (new, caching off) |
| Secrets | `BETTER_AUTH_SECRET`, `REQUEST_STATE_SECRET` | the same two names, `REQUEST_STATE_SECRET` a new random value on each |

8 queues, 2 KV namespaces, 1 Neon branch and 1 Hyperdrive config were created for this step, and I asked before each.

### The two gaps I accepted (G1 and G2)

The Cloudflare Free plan allows 10 D1 databases and 10 Hyperdrive configs, and all are used by Steps 4 to 17. Every earlier step must stay deployed, so I chose not to delete any. Instead:

- **G1: staging shares production's sign-in D1** (`learn-mcp-step-13-auth`). Users and organisation membership are therefore the same in both. Business data, settings, queues and the Neon branch are separate.
- **G2: staging has no dedicated-database binding.** A company on the enterprise tier fails closed there. To still run the oracle on staging, I copied the oracle company's rows into the staging branch's shared database (211 orders, totals checked equal) and set its tenant row there to the shared tier. Production's branch was not touched.

Both are in `plan.md`, `REVIEW.md` (reported as important, not blocking, in every review) and `VERIFICATION.md` under "what this does not prove". Removing them needs a free D1 slot and a free Hyperdrive slot, and a release of its own.

## Verification on staging

The oracle and browser check were rerun on staging for this release: ten fresh ChatGPT chats with the Stockroom Staging plugin, each with its chip attached and a matching `tool_call` in `wrangler tail`. **10 of 10 match** my own answers from `verification/oracle.md`, which I wrote before the run and did not change. Screenshots are in `verification/browser/` (account name cropped off). Details and limits in `VERIFICATION.md`.

## Review

`REVIEW-RESULT.md` (updated 30 December): production was approved and released with no blocking finding open. Released commit `0a514a3bfabb743972122b1d9a1e8ecdd7443600`, Worker version `d0ccd5b1`. New findings recorded there: CI tests write into production's Neon data branch, a flaky `events.test.ts`, the `https://learn-mcp-step-18.taha-mcp.workers.dev/mcp

# step-18-deploy-and-test — notes

**Status (30 December 2026): production is live (version d0ccd5b1 at 100%), staging is live, the pipeline has run end to end, and ChatGPT passed the cross-client plan on production.** The Claude run, screenshots, practice quiz, defence and reflection are still to do. Sections marked *pending* are filled in as the work happens, and nothing below claims a result that has not happened.

Evidence for this step is in: [plan.md](plan.md) (approved before any work), [REVIEW.md](REVIEW.md) (the rules a release is reviewed against, approved before the release) and [REVIEW-RESULT.md](REVIEW-RESULT.md) (the review of this release), [RELEASE.md](RELEASE.md) (the checklist, what to watch, rollback), [TEST-PLAN.md](TEST-PLAN.md) (the cross-client plan), [VERIFICATION.md](VERIFICATION.md) (the four levels, rerun on staging), [OBSERVABILITY.md](OBSERVABILITY.md) and [ARCHITECTURE.md](ARCHITECTURE.md).

## What I built

The server is Step 17's, unchanged except for its name (no tool, schema, description or migration changed, so `evals/tools.json` stayed the same). This step adds the way it is released.

| Piece | File |
| --- | --- |
| Two environments in one config: production (top level) and `env.staging`, each with its own KV, queues, workflow, Neon branch, Hyperdrive config and secrets | `wrangler.jsonc` |
| A guard that refuses a placeholder id, or any id shared between staging and production except the one known gap, or a staging binding to the enterprise database | `scripts/check-release-config.sh`, `npm run check:release:staging` / `:production` |
| Deploy scripts that run the guard first; a bare `npm run deploy` refuses and says which to use | `package.json` |
| A smoke test: an unsigned `POST /mcp` must return 401 with a `resource_metadata` link on the same host, and the protected-resource document must name that host's `/mcp` | `scripts/smoke.sh` |
| An eval gate: `npm run evals` exits 1 below `min_passed` in `evals/baseline.json` (30 of 30, from Step 17) | `scripts/evals.ts`, `evals/baseline.json` |
| The pipeline: architecture, type check, tests (cross-tenant suite as its own step), then deploy to staging, verify staging (smoke, cross-tenant suite on the staging branch, evals), then production only after a person approves: upload a version, 10 percent, smoke, 100 percent, smoke | `.github/workflows/step-18-ci.yml` (at the repo root, because GitHub reads workflows only there) |
| Release checklist, rollback steps, what to watch | `RELEASE.md` |
| Cross-client test plan: 30 tool rows and 4 widgets per client | `TEST-PLAN.md` |

## Resources for this step

Production Worker `learn-mcp-step-18` (first deploy by hand, then versions), staging Worker `learn-mcp-step-18-staging` (`https://learn-mcp-step-18-staging.taha-mcp.workers.dev/mcp`). Both have workers.dev on and preview URLs off.

| | Production | Staging |
| --- | --- | --- |
| KV settings | `learn-mcp-step-18-settings` (new) | `learn-mcp-step-18-staging-settings` (new) |
| Queues (each with a dead-letter queue) | `learn-mcp-step-18-order-imports`, `-events` | `learn-mcp-step-18-staging-order-imports`, `-events` |
| Workflow | `learn-mcp-step-18-sales-report` | `learn-mcp-step-18-staging-sales-report` |
| Neon | branch `step-10` (shared with Steps 10 to 17 on purpose) | branch `step-18-staging` (new, from `step-10`) |
| Hyperdrive | the Step 10 configs (shared, on purpose) | `learn-mcp-step-18-staging` (new, caching off) |
| Secrets | `BETTER_AUTH_SECRET`, `REQUEST_STATE_SECRET` | the same two names, `REQUEST_STATE_SECRET` a new random value on each |

8 queues, 2 KV namespaces, 1 Neon branch and 1 Hyperdrive config were created for this step, and I asked before each.

### The two gaps I accepted (G1 and G2)

The Cloudflare Free plan allows 10 D1 databases and 10 Hyperdrive configs, and all are used by Steps 4 to 17. Every earlier step must stay deployed, so I chose not to delete any. Instead:

- **G1: staging shares production's sign-in D1** (`learn-mcp-step-13-auth`). Users and organisation membership are therefore the same in both. Business data, settings, queues and the Neon branch are separate.
- **G2: staging has no dedicated-database binding.** A company on the enterprise tier fails closed there. To still run the oracle on staging, I copied the oracle company's rows into the staging branch's shared database (211 orders, totals checked equal) and set its tenant row there to the shared tier. Production's branch was not touched.

Both are in `plan.md`, `REVIEW.md` (reported as important, not blocking, in every review) and `VERIFICATION.md` under "what this does not prove". Removing them needs a free D1 slot and a free Hyperdrive slot, and a release of its own.

## Verification on staging

The oracle and browser check were rerun on staging for this release: ten fresh ChatGPT chats with the Stockroom Staging plugin, each with its chip attached and a matching `tool_call` in `wrangler tail`. **10 of 10 match** my own answers from `verification/oracle.md`, which I wrote before the run and did not change. Screenshots are in `verification/browser/` (account name cropped off). Details and limits in `VERIFICATION.md`.

## Review

 on a PKR chart, Claude showing confirmations as "Failed", one unexplained `bulk_import_orders` error line, and two token exposures from my own screenshots.

## CI

Pipeline `.github/workflows/step-18-ci.yml`, run `52595091983` on `0a514a3`: architecture check, type check, tests (cross-tenant suite as its own step), deploy to staging, verify staging (smoke, cross-tenant suite on the staging branch, eval gate 30 of 30), then production behind a required reviewer: upload version, 90 percent, smoke, 100 percent, smoke. **Green.**

The first three runs failed, each for a reason I fixed in its own commit: the workflow file was rejected (`runner.temp` in a job-level `env`), staging could not deploy before the GitHub secrets existed, the eval gate needed a `.dev.vars` file CI lacks, and the production job ran a step before checkout. The test job failed once in `events.test.ts` ("never skips an event") on the final commit and passed on re-run: a timing race I did not fix in this release (**known flaky test**).

Environments: `staging` (own Cloudflare token and account id, `EVAL_ANTHROPIC_API_KEY`, four `TEST_*` secrets pointing at the staging Neon branch) and `production` (own token, account id, one required reviewer). Tag pushes do not start runs.

**Release evidence.** First production deploy by hand (`45687d57`), then the pipeline released `d0ccd5b1` through 90/10 to 100 percent. Rollback rehearsal: `wrangler rollback` to `45687d57` (smoke green), then `versions deploy d0ccd5b1@100%` (smoke green). Rollback was checked with smoke tests only, not a signed-in call.

## Client check

**ChatGPT on production: done (30 December 2026).** All 30 rows of `TEST-PLAN.md` ran on production in *Stockroom Enterprise Retail*: 30 of 31 tools called (row 13 partial: no policy documents in that company, so it abstained; `confirm_sales_report` not called), 4 of 4 widgets rendered. Every confirmation tool stopped at "nothing changed" until a yes; the import ran to 2 of 2. Server log: 48 `tool_call` lines, all matching. Details and one open observation (one unexplained `error/failed` line before the import succeeded; it did not repeat in the Claude run) are at the end of `TEST-PLAN.md`.

**What the run changed in production data (Enterprise Retail):** order #212 (create_order), order #213 (submit_draft), 2 orders from the CSV import, two 2026 report runs left awaiting approval (not approved), the approval threshold saved again at the same value (5,000). The oracle answers in `verification/oracle.md` therefore no longer match production (2026 revenue is now 10,729.30 over 214 orders, was 10,710.50 over 210; the oracle is unchanged and the staging check stays valid for the data frozen on 29 December).

**claude.ai on production: done (30 December 2026), run by hand by the user in Incognito.** Connected to *Stockroom Distributor* (shared tier). 30 of 31 tools called (row 13 partial again: Distributor has no returns policy either, so no cited document was shown in either client), 4 of 4 widgets rendered. Server log: 53 `tool_call` lines. **What it changed in Distributor:** orders #213, #214, #215, #216, one more unapproved report run, a draft started and cleared, the threshold saved again at 5,000. After the plan, the user also added a *Returns* policy document in Distributor (one rule, confirmed with a yes) to try row 13; the first search right after saving found no match, a retry minutes later also found no match (cause not investigated, see `TEST-PLAN.md`), so row 13 stays partial. Claude Desktop was not run. Differences between the clients (Claude shows every confirmation step as "Failed" on the tool chip; the log says `needs_confirmation`) are in `TEST-PLAN.md`. `claude.png` (orders table, sales chart, order form and task status widgets in claude.ai) and `chatgpt.png` (the same four in ChatGPT) are in this folder, cropped to the chat area so no name, email or address shows.

## What to watch after the release

See `RELEASE.md` and `OBSERVABILITY.md`: during the 10 percent step, tail production and watch for new `error` or `rate_limited` results and for `duration_ms` doubling. Roll back with `npm run rollback` if either appears.

## Changelog

- 2026-12-29: staging deployed (version `4fbcf6aa`), oracle and browser check pass on it.
- 2026-12-29: first production deploy by hand (`45687d57`); pipeline released `d0ccd5b1` (90 percent, then 100 percent) from commit `0a514a3`; rollback and roll-forward rehearsed.
- 2026-12-30: cross-client plan run on production in ChatGPT and claude.ai (see Client check).

## Problems hit

- **Two secrets were visible in screenshots I took** (a Cloudflare API token on its "created" page, and a GitHub add-secret field). I did not use or repeat either. The first token was to be deleted and the staging token rolled after CI used it; **rolling the staging token is still to do**.
- **The test job writes into production's Neon data branch** (`step-10`), as Steps 10 to 17 did; a dedicated test branch would be cleaner.
- **Known issues, not fixed here:** flaky `events.test.ts`; the sales chart labels `https://learn-mcp-step-18.taha-mcp.workers.dev/mcp

# step-18-deploy-and-test — notes

**Status (30 December 2026): production is live (version d0ccd5b1 at 100%), staging is live, the pipeline has run end to end, and ChatGPT passed the cross-client plan on production.** The Claude run, screenshots, practice quiz, defence and reflection are still to do. Sections marked *pending* are filled in as the work happens, and nothing below claims a result that has not happened.

Evidence for this step is in: [plan.md](plan.md) (approved before any work), [REVIEW.md](REVIEW.md) (the rules a release is reviewed against, approved before the release) and [REVIEW-RESULT.md](REVIEW-RESULT.md) (the review of this release), [RELEASE.md](RELEASE.md) (the checklist, what to watch, rollback), [TEST-PLAN.md](TEST-PLAN.md) (the cross-client plan), [VERIFICATION.md](VERIFICATION.md) (the four levels, rerun on staging), [OBSERVABILITY.md](OBSERVABILITY.md) and [ARCHITECTURE.md](ARCHITECTURE.md).

## What I built

The server is Step 17's, unchanged except for its name (no tool, schema, description or migration changed, so `evals/tools.json` stayed the same). This step adds the way it is released.

| Piece | File |
| --- | --- |
| Two environments in one config: production (top level) and `env.staging`, each with its own KV, queues, workflow, Neon branch, Hyperdrive config and secrets | `wrangler.jsonc` |
| A guard that refuses a placeholder id, or any id shared between staging and production except the one known gap, or a staging binding to the enterprise database | `scripts/check-release-config.sh`, `npm run check:release:staging` / `:production` |
| Deploy scripts that run the guard first; a bare `npm run deploy` refuses and says which to use | `package.json` |
| A smoke test: an unsigned `POST /mcp` must return 401 with a `resource_metadata` link on the same host, and the protected-resource document must name that host's `/mcp` | `scripts/smoke.sh` |
| An eval gate: `npm run evals` exits 1 below `min_passed` in `evals/baseline.json` (30 of 30, from Step 17) | `scripts/evals.ts`, `evals/baseline.json` |
| The pipeline: architecture, type check, tests (cross-tenant suite as its own step), then deploy to staging, verify staging (smoke, cross-tenant suite on the staging branch, evals), then production only after a person approves: upload a version, 10 percent, smoke, 100 percent, smoke | `.github/workflows/step-18-ci.yml` (at the repo root, because GitHub reads workflows only there) |
| Release checklist, rollback steps, what to watch | `RELEASE.md` |
| Cross-client test plan: 30 tool rows and 4 widgets per client | `TEST-PLAN.md` |

## Resources for this step

Production Worker `learn-mcp-step-18` (first deploy by hand, then versions), staging Worker `learn-mcp-step-18-staging` (`https://learn-mcp-step-18-staging.taha-mcp.workers.dev/mcp`). Both have workers.dev on and preview URLs off.

| | Production | Staging |
| --- | --- | --- |
| KV settings | `learn-mcp-step-18-settings` (new) | `learn-mcp-step-18-staging-settings` (new) |
| Queues (each with a dead-letter queue) | `learn-mcp-step-18-order-imports`, `-events` | `learn-mcp-step-18-staging-order-imports`, `-events` |
| Workflow | `learn-mcp-step-18-sales-report` | `learn-mcp-step-18-staging-sales-report` |
| Neon | branch `step-10` (shared with Steps 10 to 17 on purpose) | branch `step-18-staging` (new, from `step-10`) |
| Hyperdrive | the Step 10 configs (shared, on purpose) | `learn-mcp-step-18-staging` (new, caching off) |
| Secrets | `BETTER_AUTH_SECRET`, `REQUEST_STATE_SECRET` | the same two names, `REQUEST_STATE_SECRET` a new random value on each |

8 queues, 2 KV namespaces, 1 Neon branch and 1 Hyperdrive config were created for this step, and I asked before each.

### The two gaps I accepted (G1 and G2)

The Cloudflare Free plan allows 10 D1 databases and 10 Hyperdrive configs, and all are used by Steps 4 to 17. Every earlier step must stay deployed, so I chose not to delete any. Instead:

- **G1: staging shares production's sign-in D1** (`learn-mcp-step-13-auth`). Users and organisation membership are therefore the same in both. Business data, settings, queues and the Neon branch are separate.
- **G2: staging has no dedicated-database binding.** A company on the enterprise tier fails closed there. To still run the oracle on staging, I copied the oracle company's rows into the staging branch's shared database (211 orders, totals checked equal) and set its tenant row there to the shared tier. Production's branch was not touched.

Both are in `plan.md`, `REVIEW.md` (reported as important, not blocking, in every review) and `VERIFICATION.md` under "what this does not prove". Removing them needs a free D1 slot and a free Hyperdrive slot, and a release of its own.

## Verification on staging

The oracle and browser check were rerun on staging for this release: ten fresh ChatGPT chats with the Stockroom Staging plugin, each with its chip attached and a matching `tool_call` in `wrangler tail`. **10 of 10 match** my own answers from `verification/oracle.md`, which I wrote before the run and did not change. Screenshots are in `verification/browser/` (account name cropped off). Details and limits in `VERIFICATION.md`.

## Review

`REVIEW-RESULT.md` (updated 30 December): production was approved and released with no blocking finding open. Released commit `0a514a3bfabb743972122b1d9a1e8ecdd7443600`, Worker version `d0ccd5b1`. New findings recorded there: CI tests write into production's Neon data branch, a flaky `events.test.ts`, the `https://learn-mcp-step-18.taha-mcp.workers.dev/mcp

# step-18-deploy-and-test — notes

**Status (30 December 2026): production is live (version d0ccd5b1 at 100%), staging is live, the pipeline has run end to end, and ChatGPT passed the cross-client plan on production.** The Claude run, screenshots, practice quiz, defence and reflection are still to do. Sections marked *pending* are filled in as the work happens, and nothing below claims a result that has not happened.

Evidence for this step is in: [plan.md](plan.md) (approved before any work), [REVIEW.md](REVIEW.md) (the rules a release is reviewed against, approved before the release) and [REVIEW-RESULT.md](REVIEW-RESULT.md) (the review of this release), [RELEASE.md](RELEASE.md) (the checklist, what to watch, rollback), [TEST-PLAN.md](TEST-PLAN.md) (the cross-client plan), [VERIFICATION.md](VERIFICATION.md) (the four levels, rerun on staging), [OBSERVABILITY.md](OBSERVABILITY.md) and [ARCHITECTURE.md](ARCHITECTURE.md).

## What I built

The server is Step 17's, unchanged except for its name (no tool, schema, description or migration changed, so `evals/tools.json` stayed the same). This step adds the way it is released.

| Piece | File |
| --- | --- |
| Two environments in one config: production (top level) and `env.staging`, each with its own KV, queues, workflow, Neon branch, Hyperdrive config and secrets | `wrangler.jsonc` |
| A guard that refuses a placeholder id, or any id shared between staging and production except the one known gap, or a staging binding to the enterprise database | `scripts/check-release-config.sh`, `npm run check:release:staging` / `:production` |
| Deploy scripts that run the guard first; a bare `npm run deploy` refuses and says which to use | `package.json` |
| A smoke test: an unsigned `POST /mcp` must return 401 with a `resource_metadata` link on the same host, and the protected-resource document must name that host's `/mcp` | `scripts/smoke.sh` |
| An eval gate: `npm run evals` exits 1 below `min_passed` in `evals/baseline.json` (30 of 30, from Step 17) | `scripts/evals.ts`, `evals/baseline.json` |
| The pipeline: architecture, type check, tests (cross-tenant suite as its own step), then deploy to staging, verify staging (smoke, cross-tenant suite on the staging branch, evals), then production only after a person approves: upload a version, 10 percent, smoke, 100 percent, smoke | `.github/workflows/step-18-ci.yml` (at the repo root, because GitHub reads workflows only there) |
| Release checklist, rollback steps, what to watch | `RELEASE.md` |
| Cross-client test plan: 30 tool rows and 4 widgets per client | `TEST-PLAN.md` |

## Resources for this step

Production Worker `learn-mcp-step-18` (first deploy by hand, then versions), staging Worker `learn-mcp-step-18-staging` (`https://learn-mcp-step-18-staging.taha-mcp.workers.dev/mcp`). Both have workers.dev on and preview URLs off.

| | Production | Staging |
| --- | --- | --- |
| KV settings | `learn-mcp-step-18-settings` (new) | `learn-mcp-step-18-staging-settings` (new) |
| Queues (each with a dead-letter queue) | `learn-mcp-step-18-order-imports`, `-events` | `learn-mcp-step-18-staging-order-imports`, `-events` |
| Workflow | `learn-mcp-step-18-sales-report` | `learn-mcp-step-18-staging-sales-report` |
| Neon | branch `step-10` (shared with Steps 10 to 17 on purpose) | branch `step-18-staging` (new, from `step-10`) |
| Hyperdrive | the Step 10 configs (shared, on purpose) | `learn-mcp-step-18-staging` (new, caching off) |
| Secrets | `BETTER_AUTH_SECRET`, `REQUEST_STATE_SECRET` | the same two names, `REQUEST_STATE_SECRET` a new random value on each |

8 queues, 2 KV namespaces, 1 Neon branch and 1 Hyperdrive config were created for this step, and I asked before each.

### The two gaps I accepted (G1 and G2)

The Cloudflare Free plan allows 10 D1 databases and 10 Hyperdrive configs, and all are used by Steps 4 to 17. Every earlier step must stay deployed, so I chose not to delete any. Instead:

- **G1: staging shares production's sign-in D1** (`learn-mcp-step-13-auth`). Users and organisation membership are therefore the same in both. Business data, settings, queues and the Neon branch are separate.
- **G2: staging has no dedicated-database binding.** A company on the enterprise tier fails closed there. To still run the oracle on staging, I copied the oracle company's rows into the staging branch's shared database (211 orders, totals checked equal) and set its tenant row there to the shared tier. Production's branch was not touched.

Both are in `plan.md`, `REVIEW.md` (reported as important, not blocking, in every review) and `VERIFICATION.md` under "what this does not prove". Removing them needs a free D1 slot and a free Hyperdrive slot, and a release of its own.

## Verification on staging

The oracle and browser check were rerun on staging for this release: ten fresh ChatGPT chats with the Stockroom Staging plugin, each with its chip attached and a matching `tool_call` in `wrangler tail`. **10 of 10 match** my own answers from `verification/oracle.md`, which I wrote before the run and did not change. Screenshots are in `verification/browser/` (account name cropped off). Details and limits in `VERIFICATION.md`.

## Review

 on a PKR chart, Claude showing confirmations as "Failed", one unexplained `bulk_import_orders` error line, and two token exposures from my own screenshots.

## CI

Pipeline `.github/workflows/step-18-ci.yml`, run `52595091983` on `0a514a3`: architecture check, type check, tests (cross-tenant suite as its own step), deploy to staging, verify staging (smoke, cross-tenant suite on the staging branch, eval gate 30 of 30), then production behind a required reviewer: upload version, 90 percent, smoke, 100 percent, smoke. **Green.**

The first three runs failed, each for a reason I fixed in its own commit: the workflow file was rejected (`runner.temp` in a job-level `env`), staging could not deploy before the GitHub secrets existed, the eval gate needed a `.dev.vars` file CI lacks, and the production job ran a step before checkout. The test job failed once in `events.test.ts` ("never skips an event") on the final commit and passed on re-run: a timing race I did not fix in this release (**known flaky test**).

Environments: `staging` (own Cloudflare token and account id, `EVAL_ANTHROPIC_API_KEY`, four `TEST_*` secrets pointing at the staging Neon branch) and `production` (own token, account id, one required reviewer). Tag pushes do not start runs.

**Release evidence.** First production deploy by hand (`45687d57`), then the pipeline released `d0ccd5b1` through 90/10 to 100 percent. Rollback rehearsal: `wrangler rollback` to `45687d57` (smoke green), then `versions deploy d0ccd5b1@100%` (smoke green). Rollback was checked with smoke tests only, not a signed-in call.

## Client check

**ChatGPT on production: done (30 December 2026).** All 30 rows of `TEST-PLAN.md` ran on production in *Stockroom Enterprise Retail*: 30 of 31 tools called (row 13 partial: no policy documents in that company, so it abstained; `confirm_sales_report` not called), 4 of 4 widgets rendered. Every confirmation tool stopped at "nothing changed" until a yes; the import ran to 2 of 2. Server log: 48 `tool_call` lines, all matching. Details and one open observation (one unexplained `error/failed` line before the import succeeded; it did not repeat in the Claude run) are at the end of `TEST-PLAN.md`.

**What the run changed in production data (Enterprise Retail):** order #212 (create_order), order #213 (submit_draft), 2 orders from the CSV import, two 2026 report runs left awaiting approval (not approved), the approval threshold saved again at the same value (5,000). The oracle answers in `verification/oracle.md` therefore no longer match production (2026 revenue is now 10,729.30 over 214 orders, was 10,710.50 over 210; the oracle is unchanged and the staging check stays valid for the data frozen on 29 December).

**claude.ai on production: done (30 December 2026), run by hand by the user in Incognito.** Connected to *Stockroom Distributor* (shared tier). 30 of 31 tools called (row 13 partial again: Distributor has no returns policy either, so no cited document was shown in either client), 4 of 4 widgets rendered. Server log: 53 `tool_call` lines. **What it changed in Distributor:** orders #213, #214, #215, #216, one more unapproved report run, a draft started and cleared, the threshold saved again at 5,000. Claude Desktop was not run. Differences between the clients (Claude shows every confirmation step as "Failed" on the tool chip; the log says `needs_confirmation`) are in `TEST-PLAN.md`. `claude.png` and `chatgpt.png` are still to be added.

## What to watch after the release

See `RELEASE.md` and `OBSERVABILITY.md`: during the 10 percent step, tail production and watch for new `error` or `rate_limited` results and for `duration_ms` doubling. Roll back with `npm run rollback` if either appears.

## Changelog

- 2026-12-29: staging deployed (version `4fbcf6aa`), oracle and browser check pass on it.
- 2026-12-29: first production deploy by hand (`45687d57`); pipeline released `d0ccd5b1` (90 percent, then 100 percent) from commit `0a514a3`; rollback and roll-forward rehearsed.
- 2026-12-30: cross-client plan run on production in ChatGPT and claude.ai (see Client check).

 on a PKR company; Claude shows confirmation steps as "Failed" on the chip (client behaviour); one unexplained `bulk_import_orders` error log line in the ChatGPT run.
- **Wrangler rewrote `wrangler.jsonc` behind my back.** After `hyperdrive create`, answering "yes" to "Would you like Wrangler to add it on your behalf?" replaced production's `HYPERDRIVE` id with the staging config's id and re-indented the file with tabs. I saw it in the diff before any deploy, restored production's id and the two-space layout. The release guard and `RELEASE.md` now say to answer "no", and the guard would have caught staging and production sharing an id.
- **The free plan stopped two staging resources** (a second D1 and a second Hyperdrive); see the gaps above.
- **Preview URLs were on by default** next to workers.dev; I turned them off for both Workers and redeployed staging.
- **Two oracle chats had no plugin chip** (the mention ran together with the question, or was sent alone). Same fault as Step 17; the rule "chip attached and a matching log line" caught it, and I discarded and re-asked them.
- **A batch of browser actions timed out** when I put five chats in one call. The chats had run but their results were lost, so I re-asked them in smaller batches. The cases are read-only, so nothing was written twice.

## Practice

Practice: 1 B, 2 A, 3 C, 4 C, 5 B, 6 A, 7 C, 8 C, 9 A, 10 B, 11 D, 12 D, 13 A, 14 A, 15 B

Answered one at a time on 30 December 2026, before the key was opened, with the questions read from the step README. Marked against the key afterwards: **15 of 15 right.**

By domain: Domain 2, Applications and Integration, 7 of 7 (questions 1, 2, 4, 6, 7, 8, 14); Domain 3, Claude Code, 2 of 2 (9, 13); Domain 4, Eval, Testing, and Debugging, 3 of 3 (3, 11, 15); Domain 7, Security and Safety, 2 of 2 (10, 12); Domain 8, Tools and MCP, 1 of 1 (5).

## Project defence

*Pending.* Step 18 is a defence milestone. The recording is my own and the link goes here.

## Reflection

I learned that releasing is more than deploying: it takes a separate staging environment, checks that can stop a bad release, a gradual rollout and a rollback I have actually tried.  
The hard part was getting the pipeline green, and I got there by reading each failed run and fixing its cause in its own commit.  
Next, on my own, I will give the tests their own Neon branch so CI no longer writes into production's data branch, then fix the flaky `events.test.ts`.

Taha Saif
