# Release checklist

The pipeline in `.github/workflows/step-21-ci.yml` does the same steps; this page is what a person checks around it. **The agent does everything up to the production gate and nothing past it:** a person approves the production job.

## 1. Before the change merges

- ☐ `NOTES.md` (section on this release) still describes what the release does, and the change stays inside it.
- ☐ The diff was read against `SECURITY.md` and `ARCHITECTURE.md`, and no finding is **blocking**.
- ☐ `npm run check:architecture`, `npm run typecheck` and the tests are green (CI shows it). A rule in `ARCHITECTURE.md` and the code it governs are never changed in the same commit.
- ☐ A change to a tool's name, description or schema: `evals/tools.json` was regenerated, `npm run evals` still passes, and the change is named in the changelog (a new description can change which tool a client picks).
- ☐ No secret in the diff (`.dev.vars.example` holds placeholders only).

## 2. Version and changelog

- Each release is one commit on `main`. The commit message is the changelog line: what changed for customers, and anything they must do.
- The version Cloudflare records carries the commit SHA as its message (`wrangler versions upload --message <sha>`), so a version in the dashboard maps to a commit.
- Keep `CHANGELOG` entries in the step's `NOTES.md` (a short dated list) so a reader sees the history without opening git.
- A database change goes out as its **own** release, before the code that needs it (additive first: new column, then code that uses it, then, a week later, a release that removes the old column). Last week's version must still run on tomorrow's schema.

## 3. Staging (automatic on merge)

- ☐ Deployed with `wrangler deploy --env staging`.
- ☐ `scripts/smoke.sh` passed against the staging URL.
- ☐ The cross-tenant suite passed on the staging Neon branch.
- ☐ The eval gate passed (`evals/baseline.json`: at least 25 of 25).
- ☐ **Release gate (level 3 and 4):** the browser check and the oracle comparison were rerun on staging, and `VERIFICATION.md` names the commit being released. The learner's oracle answers are not changed to fit the app.
- ☐ `TEST-PLAN.md` was run in Claude and ChatGPT on staging for anything that changed.

## 4. Production (after a person approves)

1. Approve the `production` job in GitHub (Actions, the run, **Review deployments**).
2. The job uploads a **version** that gets no traffic, then sends **10 percent** to it, runs the smoke test, then sends **100 percent**.
3. Watch for 10 minutes before leaving (section 5).
4. The very first production deploy of a new Worker is done once by hand with `npm run deploy:production`, because a version can only be uploaded to a Worker that exists.

## 5. What to watch after each release

Use the logs and traces from step 17 (`OBSERVABILITY.md`). Open the Worker in the dashboard, **Observability**, and `npx wrangler tail learn-mcp-step-21 --format json` while a person makes one read call.

| Watch | Healthy | Act if |
| --- | --- | --- |
| `tool_call` lines with `"result":"error"` | none, or only the same few as before | any new `error_type`, or a burst: roll back |
| `tool_call` with `"result":"refused"`, `"rate_limited"` or `"needs_confirmation"` | a refused order, a limit or a confirmation is normal work | a jump in one `reason` |
| Calls per tool (which tool people hit) | the same mix as last week | a tool drops sharply and another rises with no failures: a description now steers the model elsewhere (practice question 11), check the eval prompts |
| `duration_ms` | around 1 to 2 seconds, the first call after a quiet time slower | steadily above 5 seconds |
| Requests and errors in **Metrics** | errors under 1 percent | above 2 percent for 5 minutes |
| `Postgres connection error` lines | none | any: the database or Hyperdrive is unhealthy |

## 6. Rolling back

Rollback needs no rebuild and no approval to run: use it first, investigate afterwards.

1. `cd step-21-capstone-mcp-app && npx wrangler rollback` (or `npx wrangler rollback <version-id> --message "why"`). It puts the previous version back at 100 percent.
2. Run `bash scripts/smoke.sh https://learn-mcp-step-21.taha-mcp.workers.dev`, then one real read call.
3. Write down the version that was bad, the time and the reason in `NOTES.md`.
4. **A rollback does not undo a database change.** That is why the schema changes are additive: the old version keeps working on the new schema. Never edit a migration that has run; add a new one.
5. Fix forward as a new release through the same gate.

## 7. Secrets

- A secret lives in the Worker (`wrangler secret put <NAME> --env staging` or no `--env` for production) or in a GitHub environment, never in the repo. Staging and production have different values of `REQUEST_STATE_SECRET`. Production's `BETTER_AUTH_SECRET` equals Step 13's because they share a sign-in database.
- Rotating a secret is a release of its own: set the new value, redeploy, check one sign-in and one confirmation.
