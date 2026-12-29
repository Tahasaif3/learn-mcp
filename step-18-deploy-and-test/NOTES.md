https://learn-mcp-step-18.taha-mcp.workers.dev/mcp

# step-18-deploy-and-test — notes

**Status (29 December 2026): staging is live and checked; production is not deployed yet.** The URL on line 1 is production's and will answer only after the first production deploy. Sections marked *pending* are filled in as the work happens, and nothing below claims a result that has not happened.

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

`REVIEW-RESULT.md`: no blocking defect in the code or config; production waits for CI to run and for the commit hash in `VERIFICATION.md`. *Pending: updated after CI.*

## CI

*Pending.* Needs: the GitHub environments `staging` and `production` (a required reviewer on production), a separate Cloudflare token and account id in each, `EVAL_ANTHROPIC_API_KEY` (a key used only for evals), and the staging branch's test connection strings in the staging environment.

## Client check

*Pending.* `TEST-PLAN.md` runs on production in Claude and in ChatGPT; `claude.png` and `chatgpt.png` show production passing it. Claude is run by hand (Claude in Chrome is blocked on claude.ai); ChatGPT can be driven.

## What to watch after the release

See `RELEASE.md` and `OBSERVABILITY.md`: during the 10 percent step, tail production and watch for new `error` or `rate_limited` results and for `duration_ms` doubling. Roll back with `npm run rollback` if either appears.

## Changelog

- 2026-12-29: staging deployed (version `4fbcf6aa`), oracle and browser check pass on it. Production not deployed yet.

## Problems hit

- **Wrangler rewrote `wrangler.jsonc` behind my back.** After `hyperdrive create`, answering "yes" to "Would you like Wrangler to add it on your behalf?" replaced production's `HYPERDRIVE` id with the staging config's id and re-indented the file with tabs. I saw it in the diff before any deploy, restored production's id and the two-space layout. The release guard and `RELEASE.md` now say to answer "no", and the guard would have caught staging and production sharing an id.
- **The free plan stopped two staging resources** (a second D1 and a second Hyperdrive); see the gaps above.
- **Preview URLs were on by default** next to workers.dev; I turned them off for both Workers and redeployed staging.
- **Two oracle chats had no plugin chip** (the mention ran together with the question, or was sent alone). Same fault as Step 17; the rule "chip attached and a matching log line" caught it, and I discarded and re-asked them.
- **A batch of browser actions timed out** when I put five chats in one call. The chats had run but their results were lost, so I re-asked them in smaller batches. The cases are read-only, so nothing was written twice.

## Practice

*Pending: the Step 18 practice questions, taken when the step is finished.*

## Project defence

*Pending.* Step 18 is a defence milestone. The recording is my own and the link goes here.

## Reflection

*Pending: three lines in my own words, written when the step is finished.*
