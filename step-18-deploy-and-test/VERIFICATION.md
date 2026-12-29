# Verification: step 18 (deploy and test)

The four levels from `docs/agentic-app-verification.md`, run on **staging** before release: `https://learn-mcp-step-18-staging.taha-mcp.workers.dev/mcp` (Worker version `4fbcf6aa`). Production is `https://learn-mcp-step-18.taha-mcp.workers.dev/mcp`; its rows below are filled in when it has been released and the cross-client plan has run.

Released commit: to be filled in when the step is committed (the commit that contains this file). The code under test is Step 17's server, renamed, plus the release tooling (environments, guard scripts, eval gate, pipeline).

| Level | What ran | Result | Evidence |
| --- | --- | --- | --- |
| 1. Source code | Read the release changes: `wrangler.jsonc` environment blocks, `scripts/check-release-config.sh`, `scripts/smoke.sh`, the eval gate in `scripts/evals.ts`, `.github/workflows/step-18-ci.yml`; the review in `REVIEW.md` against the checklist | Config guard passes for staging and production; two known gaps accepted and written down (G1, G2). Review findings: see `REVIEW.md` | `REVIEW.md`, `RELEASE.md`, `scripts/` |
| 2. Automated tests | CI on every push: architecture check, type check, the cross-tenant suite as its own step, then the full suite; after staging deploys: smoke, the cross-tenant suite against the staging branch, evals with a minimum of 30 of 30 | Pending: CI has not run for Step 18 yet (pipeline not pushed). Locally the guard scripts and the smoke test pass against staging | `.github/workflows/step-18-ci.yml` |
| 3. Running app in a browser | Claude in Chrome drove ChatGPT with the Stockroom Staging plugin, one fresh chat per case, ten questions, chip confirmed, server log checked | 10 of 10 answered on the first counted run | `verification/browser/`, `verification/app-answers.md` |
| 4. Oracle | The ten answers I worked out from the company's own data in Neon (frozen 2026-12-29 03:14 PKT, before this run), compared by the match rule fixed beforehand | 10 of 10 match: exact to the cent, same order, exact counts, empty means nothing found | `verification/oracle.md` |

Production re-run (levels 3 and 4 after the release): pending until production is deployed.

## What failed and what I changed

- **Wrangler rewrote `wrangler.jsonc` and broke production's binding.** When I answered "yes" to Wrangler's "add it on your behalf" prompt after creating the staging Hyperdrive, it replaced production's `HYPERDRIVE` id with the staging config's id and re-indented the file with tabs. I noticed on the diff before any deploy, restored production's id, set staging's id in its own block and restored the two-space layout. That is why `check-release-config.sh` now exists and why `RELEASE.md` says to answer "no".
- **Free plan limits stopped two staging resources.** The account already had 10 D1 databases and 10 Hyperdrive configs, so staging has no D1 of its own and no second Hyperdrive for the dedicated tier. I did not delete another step's resource (they must stay deployed for grading), so I recorded two gaps instead (below).
- **Preview URLs.** Wrangler warned that workers.dev and preview URLs were on by default. I set `preview_urls: false` and redeployed staging so only the named URL serves the Worker.
- **CI, in the Step 17 pipeline this was copied from:** a type check job lacked secret names (fixed by copying `.dev.vars.example` first), and two security tests failed because the shared test user hit the 20-writes-a-minute limit on a fast runner (fixed with fresh admins in those tests). Both fixes are carried into Step 18.
- **Oracle run.** Two chats had no plugin chip (the mention ran together with the question, or was sent alone) and were discarded and re-asked. No answer was changed to fit the app, and the Worker was not changed.

## What this does not prove

- **G1: staging shares the sign-in database with production.** Both Workers read the Step 13 D1 database (the Free plan allows 10 and all are used). Sign-in data, users and organisation membership are therefore the same in both. The business data, KV settings, queues, workflow and Neon branch are separate. The release guard allows exactly this one shared id and prints it as a known gap.
- **G2: staging has no dedicated-tier binding.** A company on the enterprise tier fails closed on staging ("No database is configured for HYPERDRIVE_ENTERPRISE"). The dedicated path is tested in the test suite and in production, not on staging. The oracle company runs on staging only because its rows were copied into staging's shared database and its tenant row there says shared tier. The oracle on staging therefore checks the app against a copy, not against the enterprise database it will read in production.
- The oracle is ten questions on one company's data, frozen on 2026-12-29, worked out by one person with SQL. It shows these ten answers are right, not that other questions or other companies are right.
- The browser level ran in ChatGPT only. Claude in Chrome cannot act on claude.ai, so the Claude side is a manual run of `TEST-PLAN.md` by hand (pending, see below).
- Isolation between companies is proved by the cross-tenant suite, not by oracle case 10.
- `BETTER_AUTH_SECRET` on both Workers was copied from my local `.dev.vars`, assumed equal to Step 13's. Staging sign-in worked with it (the ChatGPT connection signed in and returned this company's data). Production has not been deployed yet, so its sign-in is not verified.
- A passing staging run says nothing about the gradual rollout and rollback commands until they run once on production.

## Open items before production is approved

- CI green for Step 18 (pipeline pushed, GitHub environments and secrets created by Taha).
- `TEST-PLAN.md` run in Claude (by hand) and ChatGPT on staging, then on production.
- Production deploy, smoke test, a real sign-in, and the oracle re-run on production.
- `REVIEW.md`: no blocking finding open.
