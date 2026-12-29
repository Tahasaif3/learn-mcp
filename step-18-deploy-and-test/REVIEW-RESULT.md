# Review of the Step 18 release (against `REVIEW.md`, 29 December 2026)

**Reviewed:** the working tree before the Step 18 commit (nothing is committed yet), diffed against Step 17's folder, `plan.md`, `ARCHITECTURE.md`, `VERIFICATION.md`, and the local results of the required checks. The reviewer did not merge, deploy or approve anything.

**Verdict: production is NOT approved yet.** No blocking defect was found in the code or config, but required checks are still open, and a blocking item about `VERIFICATION.md` stays open until the commit exists.

## Required checks

| Check | State |
| --- | --- |
| Architecture check A1 to A5 | Passes locally. CI not run yet. |
| Type check | Passes locally (`tsc --noEmit`). CI not run yet. |
| Tests with the cross-tenant suite as its own step | Not re-run for Step 18. The code is Step 17's (295 passed, CI green there); only the server name and queue names in two tests changed. **Open until CI runs.** |
| Release config check | Passes for staging and production (prints known gap G1). |
| Smoke test on staging | Passes (run by hand; CI will run it). |
| Cross-tenant suite on the staging branch | **Open.** Needs the staging-environment `TEST_*` secrets and a CI run. |
| Eval gate (`evals/baseline.json`, 30 of 30) | **Open.** Wired in `scripts/evals.ts`; not run in CI yet (needs `EVAL_ANTHROPIC_API_KEY`). |
| Oracle and browser check on staging, `VERIFICATION.md` names the commit | Oracle and browser: done, 10 of 10. **Open:** `VERIFICATION.md` has no commit hash yet. |

## Findings

- [blocking] `VERIFICATION.md:5`: names no commit, because nothing is committed. Fill in the hash when the step is committed, then re-run the staging checks if code changed after that commit.
- [blocking, open check] `.github/workflows/step-18-ci.yml`: the tests, staging cross-tenant and eval gate jobs have not run. Push, then read the results. Production waits for green.
- [important] G1: staging shares production's sign-in D1 (`learn-mcp-step-13-auth`). Accepted gap, written in `plan.md` and `VERIFICATION.md`. Nothing else is shared: KV, queues, workflow, Neon branch, Hyperdrive config and secrets all differ (checked by `check-release-config.sh`).
- [important] G2: staging has no dedicated-tier binding. Accepted gap. Staging is not bound to production's enterprise Hyperdrive config (checked by the guard; that would be blocking).
- [important] `NOTES.md` does not exist yet, so "what to watch after this release" is only in `RELEASE.md`. Add it to `NOTES.md` when that file is written.
- [important] The staging and production GitHub environments must each hold their own Cloudflare token. If one token is pasted into both, a staging job could deploy to production. Use a token scoped to the account's Workers for production, and say in `NOTES.md` which tokens exist.
- [minor] `step-18-ci.yml` smoke-tests production at 10 percent and 100 percent but runs no check of the log result values after the release. `RELEASE.md` lists what to watch by hand.

## Checked and clean

- **Plan:** no resource, tool, environment or migration outside `plan.md`. The only code change versus Step 17 is the server name string in `src/index.ts`. `migrations/` and `db/` are identical. `evals/tools.json` is unchanged, which is correct because no tool name, schema or description changed.
- **Isolation, permissions, secrets:** no source change touches tenancy, scope, rate limit or confirmation. A scan of the folder finds connection-string or key patterns only in `.dev.vars` (git-ignored), `.dev.vars.example` (placeholders), `scripts/cli-embedder.ts` and `test/security.test.ts` (fake string). `wrangler.jsonc` holds ids, not secret values. The production Cloudflare token is an environment secret on the production job only. The version-id step prints only the id, because the status JSON contains the account email.
- **Release safety:** no migration, so nothing the previous version reads is removed or renamed, and rollback to the previous version is safe on the same schema. The first production deploy is by hand, then versions upload, 10 percent, smoke, 100 percent.
- **Oracle:** the learner's answers are unchanged since 2026-12-29 03:14 PKT. No answer was changed to fit the app.
