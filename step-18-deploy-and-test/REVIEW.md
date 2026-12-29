# REVIEW.md: the rules every release is reviewed against

**Status: APPROVED by Taha Saif on 2026-12-29.** The agent reviews a release against these rules only after the learner approves this file, and a change to the rules is a change of its own, never made together with the release it governs.

The reviewer reads the diff of the release against `main`, the approved `plan.md`, `ARCHITECTURE.md`, `VERIFICATION.md` and the CI results. Each finding is marked **blocking** (production must not go out), **important** (fix before the next release, or say why not) or **minor** (note it). **Production is not approved while any blocking finding or any required check is open.** The reviewer never merges, deploys or approves for the person.

## Required checks (all must be green or explained)

| Check | Where | Blocking if |
| --- | --- | --- |
| Architecture check A1 to A5 | CI job "Architecture check" | red |
| Type check | CI | red |
| Tests, with the cross-tenant suite as its own step | CI | red |
| Release config check (no placeholder, nothing shared between staging and production) | `scripts/check-release-config.sh` | red |
| Smoke test on staging | CI | red |
| Cross-tenant suite on the staging branch | CI "Verify staging" | red |
| Eval gate (`evals/baseline.json`) | CI | below the baseline |
| Oracle and browser check rerun on staging, `VERIFICATION.md` names the commit | `VERIFICATION.md` | missing, mismatched or a case fails |

## Accepted gaps (decided by Taha Saif on 2026-12-29, in `plan.md`)

Two gaps exist because the free plan is full and every earlier step must stay deployed: **G1** staging uses production's sign-in D1, and **G2** staging has no dedicated-database binding. While they are listed here and in `plan.md`, the reviewer reports each as **important** (not blocking) in every review, and checks that nothing else is shared and that staging is never bound to production's enterprise Hyperdrive config (that stays **blocking**). Removing a gap needs a free slot and its own release. This section is the only change to the rules since approval, and it was made on the learner's explicit decision, before the release it governs.

## 1. It does what the approved plan says

- **Blocking:** a change outside `plan.md` (a new resource, a new tool, a new environment, a migration) that the plan does not mention.
- **Important:** a plan item that the release does not do, with no reason in `NOTES.md`.

## 2. Tenant isolation, permissions and secrets

- **Blocking:** any tool, resource, prompt, queue message or log field that takes or shows a company or person id from input; a query without the company; a cache or key without `org:<orgId>`; staging and production sharing a KV, queue, Neon branch, Hyperdrive config or secret, or a D1 other than G1.
- **Blocking:** a secret, token, connection string or API key in a committed file, a log line, a screenshot or a CI log; a secret value in `wrangler.jsonc`; the production token available to a job that does not need it.
- **Blocking:** a write tool without a scope, a role check, an audit line or a rate limit; a change that lets a token with a smaller scope do more.
- **Important:** a role or scope widened without a test for the refusal.

## 3. The rules in ARCHITECTURE.md

- **Blocking:** a rule and the code it governs changed in the same release; any change that makes `check-architecture.sh` pass by loosening the check instead of the code.
- **Important:** a new file that does what a rule's module already does.

## 4. Tool schemas, descriptions and annotations

- **Blocking:** a tool name, input schema or output schema changed with no matching change to `evals/tools.json` and no eval run; a write tool marked read-only, or a destructive tool without `destructiveHint` or without confirmation.
- **Important:** a description changed in a way that could steer the model to a different tool, with no eval result in the release notes.
- **Minor:** unclear description wording, missing `.describe()` on a field.

## 5. VERIFICATION.md matches the commit being released

- **Blocking:** `VERIFICATION.md` names another commit, or the oracle comparison or browser check was not rerun on staging for this commit.
- **Blocking:** an oracle answer changed to match the app. The learner's answers are fixed before the run and only the learner changes them, with the reason written down.
- **Important:** "what this does not prove" not updated for what changed.

## 6. Release safety

- **Blocking:** a migration that removes or renames something the previous version reads; an edit to a migration that already ran; no way back (the previous version cannot run on the new schema).
- **Important:** no note in `NOTES.md` of what to watch after this release.
- **Minor:** the changelog line is unclear.

## How findings are written

One line each: `[blocking|important|minor] file:line: what is wrong, and what would make it right.` A review with no finding says so, and names the commit it reviewed.
