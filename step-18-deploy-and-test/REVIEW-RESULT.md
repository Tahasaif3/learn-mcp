# Review of the Step 18 release (against `REVIEW.md`, 29 December 2026)

**Reviewed:** the working tree before the Step 18 commit (nothing is committed yet), diffed against Step 17's folder, `plan.md`, `ARCHITECTURE.md`, `VERIFICATION.md`, and the local results of the required checks. The reviewer did not merge, deploy or approve anything.

**Verdict when first written (29 December): production is NOT approved yet.** The update below, dated 30 December, replaces it.

**Verdict when first written, detail:** No blocking defect was found in the code or config, but required checks are still open, and a blocking item about `VERIFICATION.md` stays open until the commit exists.

## Update, 30 December 2026: after CI, the release and the client checks

**Verdict: production was approved and released, with no blocking finding open.** Released commit `0a514a3bfabb743972122b1d9a1e8ecdd7443600`, Worker version `d0ccd5b1`; CI run `52595091983`. The approval was the reviewer-gated GitHub environment `production`; I did not approve it for the user.

| Check | State now |
| --- | --- |
| Architecture check A1 to A5, type check | Green in CI on `0a514a3` |
| Tests with the cross-tenant suite as its own step | Green. One failure of `events.test.ts` on the first attempt (timing race), re-run green; **recorded as a known flaky test, to fix in its own change** |
| Release config check | Passes for staging and production |
| Smoke test on staging | Green in CI |
| Cross-tenant suite on the staging branch | Green in CI (staging-environment `TEST_*` secrets point at the staging Neon branch) |
| Eval gate (30 of 30) | Green in CI |
| Oracle and browser check on staging; `VERIFICATION.md` names the commit | Done: 10 of 10; the commit is named |
| Production smoke at 10 and 100 percent | Green (twice, plus after a rollback and a roll-forward) |

Findings from the first review, now:
- [blocking, closed] `VERIFICATION.md` names the commit; CI ran and is green.
- [important, closed] `NOTES.md` exists and carries "what to watch".
- [important, closed] the two environments hold their own Cloudflare tokens (staging and production secrets set separately; the production environment needs a reviewer to deploy).
- [important, still accepted] G1, G2 (see `plan.md`, `VERIFICATION.md`).
- [minor, still open] no automatic check of the log result values after a release.

New findings:
- [important] The CI `tests` job (and Steps 10 to 17) write test companies into the `step-10` Neon branch, which is production's data branch. Not changed in this release; a dedicated test branch would fix it (Neon is at 8 of 10 branches).
- [important] Two screenshots I took during setup showed a Cloudflare token and a GitHub secret field. Neither was used or repeated. The staging token must still be rolled and the first token deleted: **open, owner: Taha**.
- [minor] Flaky `events.test.ts` (above).
- [minor] The sales chart widget labels amounts with `# Review of the Step 18 release (against `REVIEW.md`, 29 December 2026)

**Reviewed:** the working tree before the Step 18 commit (nothing is committed yet), diffed against Step 17's folder, `plan.md`, `ARCHITECTURE.md`, `VERIFICATION.md`, and the local results of the required checks. The reviewer did not merge, deploy or approve anything.

**Verdict when first written (29 December): production is NOT approved yet.** The update below, dated 30 December, replaces it.

**Verdict when first written, detail:** No blocking defect was found in the code or config, but required checks are still open, and a blocking item about `VERIFICATION.md` stays open until the commit exists.
 although the company currency is PKR.
- [minor] Claude shows the server's confirmation steps as "Failed" on the tool chip (the log says `needs_confirmation`). Client behaviour, no server change.
- [minor] One unexplained `error/failed` log line for `bulk_import_orders` in the ChatGPT run (not repeated in the Claude run); the import itself finished. To investigate.
- [minor] `search_sales_policy` could not be shown citing a document in either test company (neither has policy documents); the abstention is correct.
- [minor] The rollback was rehearsed with smoke tests only.

## Required checks (as first written on 29 December)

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
