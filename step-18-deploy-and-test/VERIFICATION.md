# Verification: step 18 (deploy and test)

The four levels from `docs/agentic-app-verification.md`, run on **staging** before release: `https://learn-mcp-step-18-staging.taha-mcp.workers.dev/mcp` (Worker version `4fbcf6aa`). Production is `https://learn-mcp-step-18.taha-mcp.workers.dev/mcp`, released by the pipeline as Worker version `d0ccd5b1` (90 percent, then 100 percent) on 29 December 2026; its rows are below.

**Released commit: `0a514a3bfabb743972122b1d9a1e8ecdd7443600`** (the pipeline run `52595091983` on that commit deployed staging, verified it, and after the reviewer's approval released version `d0ccd5b1` to production). The code under test is Step 17's server, renamed, plus the release tooling (environments, guard scripts, eval gate, pipeline). Commits after `0a514a3` change only documents, screenshots and test notes in this folder (checked with `git diff 0a514a3 HEAD`: no file under `src/`, `test/`, `migrations/`, `wrangler.jsonc` or the workflow), so the staging checks below were run on the code that shipped.

| Level | What ran | Result | Evidence |
| --- | --- | --- | --- |
| 1. Source code | Read the release changes: `wrangler.jsonc` environment blocks, `scripts/check-release-config.sh`, `scripts/smoke.sh`, the eval gate in `scripts/evals.ts`, `.github/workflows/step-18-ci.yml`; the review in `REVIEW.md` against the checklist | Config guard passes for staging and production; two known gaps accepted and written down (G1, G2). Review findings: see `REVIEW.md` | `REVIEW.md`, `RELEASE.md`, `scripts/` |
| 2. Automated tests | CI on every push: architecture check, type check, the cross-tenant suite as its own step, then the full suite; after staging deploys: smoke, the cross-tenant suite against the staging branch, evals with a minimum of 30 of 30 | Green on `0a514a3` (run `52595091983`): tests, staging deploy, staging verify (smoke, cross-tenant on the staging branch, eval gate 30 of 30), production release with both smoke tests. The first test attempt failed once in `events.test.ts` (a timing race, see below); the re-run of that job passed. Earlier commits failed for the reasons under "What failed". | GitHub Actions run `52595091983` |
| 3. Running app in a browser | Claude in Chrome drove ChatGPT with the Stockroom Staging plugin, one fresh chat per case, ten questions, chip confirmed, server log checked | 10 of 10 answered on the first counted run | `verification/browser/`, `verification/app-answers.md` |
| 4. Oracle | The ten answers I worked out from the company's own data in Neon (frozen 2026-12-29 03:14 PKT, before this run), compared by the match rule fixed beforehand | 10 of 10 match: exact to the cent, same order, exact counts, empty means nothing found | `verification/oracle.md` |

Production re-run after the release:

- **Level 3 (browser check):** rerun on **staging** as the step requires (10 of 10). On production the cross-client plan ran instead (below), because production's data was then changed by that plan.
- **Level 4 (oracle):** the oracle was compared on **staging**, which holds a copy of the frozen data (10 of 10). I did not compare it on production first: the cross-client plan was the first use of production in this step and it wrote orders #212 and #213 plus two imported orders into Enterprise Retail, so production no longer matches the frozen answers (2026 revenue 10,729.30 over 214 orders, was 10,710.50 over 210). Re-freezing the oracle on the new data is the learner's decision (see `verification/oracle.md`).
- **Production smoke tests:** pass at 10 percent, at 100 percent, after a rollback to `45687d57` and after rolling forward to `d0ccd5b1`.
- **Real sign-in on production:** ChatGPT and claude.ai both signed in and returned this company's data (the sign-in secret matches Step 13's).
- **Cross-client plan on production (`TEST-PLAN.md`):** ChatGPT in Enterprise Retail and claude.ai in Distributor, 30 of 31 tools called in each (row 13 partial: no policy documents in either company; `confirm_sales_report` not called), 4 of 4 widgets. Server logs: 48 and 53 matching `tool_call` lines.

## What failed and what I changed

- **Wrangler rewrote `wrangler.jsonc` and broke production's binding.** When I answered "yes" to Wrangler's "add it on your behalf" prompt after creating the staging Hyperdrive, it replaced production's `HYPERDRIVE` id with the staging config's id and re-indented the file with tabs. I noticed on the diff before any deploy, restored production's id, set staging's id in its own block and restored the two-space layout. That is why `check-release-config.sh` now exists and why `RELEASE.md` says to answer "no".
- **Free plan limits stopped two staging resources.** The account already had 10 D1 databases and 10 Hyperdrive configs, so staging has no D1 of its own and no second Hyperdrive for the dedicated tier. I did not delete another step's resource (they must stay deployed for grading), so I recorded two gaps instead (below).
- **Preview URLs.** Wrangler warned that workers.dev and preview URLs were on by default. I set `preview_urls: false` and redeployed staging so only the named URL serves the Worker.
- **CI, in the Step 17 pipeline this was copied from:** a type check job lacked secret names (fixed by copying `.dev.vars.example` first), and two security tests failed because the shared test user hit the 20-writes-a-minute limit on a fast runner (fixed with fresh admins in those tests). Both fixes are carried into Step 18.
- **Flaky test in CI.** On `0a514a3` the test job failed once in `events.test.ts` ("never skips an event": expected 2 events to equal none) and passed on re-run. My reading: the queue relay re-publishes the row after the test resets `published_at`, delivery is at least once and the runner was slower. I did not change the test in this release; it is a known issue to fix in its own change.
- **Pipeline bugs found by running it:** the workflow file was rejected once (`runner.temp` in a job-level `env`), tag pushes started overlapping runs on the shared test database (now ignored, tests and staging checks queued), the eval gate needed a `.dev.vars` file CI does not have (`--env-file-if-exists`), and the production job ran a step before checkout (reordered). Each fix is its own commit.
- **Secrets shown in screenshots (two incidents).** A Cloudflare API token and a GitHub secret field were visible in screenshots I took while helping set up the environments. I did not use or repeat them; the first token was told to be deleted, the staging token to be rolled after CI used it. Rolling the staging token is still outstanding at the time of writing.
- **Oracle run.** Two chats had no plugin chip (the mention ran together with the question, or was sent alone) and were discarded and re-asked. No answer was changed to fit the app, and the Worker was not changed.

## What this does not prove

- **G1: staging shares the sign-in database with production.** Both Workers read the Step 13 D1 database (the Free plan allows 10 and all are used). Sign-in data, users and organisation membership are therefore the same in both. The business data, KV settings, queues, workflow and Neon branch are separate. The release guard allows exactly this one shared id and prints it as a known gap.
- **G2: staging has no dedicated-tier binding.** A company on the enterprise tier fails closed on staging ("No database is configured for HYPERDRIVE_ENTERPRISE"). The dedicated path is tested in the test suite and in production, not on staging. The oracle company runs on staging only because its rows were copied into staging's shared database and its tenant row there says shared tier. The oracle on staging therefore checks the app against a copy, not against the enterprise database it will read in production.
- The oracle is ten questions on one company's data, frozen on 2026-12-29, worked out by one person with SQL. It shows these ten answers are right, not that other questions or other companies are right.
- The browser level (the ten oracle questions) ran in ChatGPT only. Claude in Chrome cannot act on claude.ai, so the Claude side is a manual run of `TEST-PLAN.md` by the user, in Distributor, not Enterprise Retail.
- The rollback was rehearsed with smoke tests only (401 and resource metadata), not with a signed-in tool call after rolling back.
- The CI `tests` job writes test companies into the `step-10` Neon branch, which is also production's data branch. Test data and real data share a database; a dedicated test branch would be cleaner (Neon is at 8 of 10 branches).
- Isolation between companies is proved by the cross-tenant suite, not by oracle case 10.
- `BETTER_AUTH_SECRET` on both Workers was copied from my local `.dev.vars`, assumed equal to Step 13's. Staging and production sign-in both worked with it.
- Cross-tenant isolation on production rests on the suite (run before the release against the test branch and against staging), not on the client runs: neither ChatGPT nor Claude can send another company's id.
- The untrusted-text notice was not seen in either client run (no row returns outside text); it is covered by the unit tests only.

## State at the end of the step

- CI green for Step 18, `REVIEW-RESULT.md` has no blocking finding open.
- Production released, smoke-tested, signed in, rolled back and forward once.
- `TEST-PLAN.md` run in ChatGPT and claude.ai on production. Claude Desktop not run.
- Still open: the oracle's re-freeze (the learner's), rolling the staging Cloudflare token, the flaky `events.test.ts`, a dedicated CI test branch, and removing G1 and G2 when a D1 and a Hyperdrive slot are free.
