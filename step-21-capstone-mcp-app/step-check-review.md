# Check of step-21-capstone-mcp-app before commit

Checked on 31 December 2026 with the work-checker skill. Pass and fail come from the code's report, [`step-check.md`](step-check.md) (no AI in it, saved unedited). The leads in part 2 are Claude's reading: check each quote yourself before you act on it.

**Where it ran:** the project thread, **without `--run`** (I ran the typecheck, the architecture check and the whole test suite myself instead, results below), with `--live`.

**Trust warning:** the checker's own `selftest` passed 35 of 38 tests. The three that failed are "`--run` reports a passing typecheck", "a saved report carries a valid seal" and "a review below the seal doesn't count as an edit". The first two are about the checker's own `--run` and sealing, not about the findings. The checker lives in a bootcamp-owned folder, so I did not touch it.

## 1. What the code found

22 exceptions. In the code's own words, then the likely cause:

- [ ] **"Files the step asks for: `cloudflare.config.ts` is missing"**, **"a wrangler.jsonc … is still in the step"**, **"wrangler is still in package.json"**, **"no compatibilityDate found"**. Likely because every step of mine since Step 4 is configured with `wrangler.jsonc` and the Wrangler CLI, and this step copied that setup (`wrangler.jsonc`, `package.json`). I kept it for consistency with the live steps; converting with `cf migrate` is my decision (part 4).
- [ ] **"NOTES.md: no `Route:` line", "no `Hours:` line with numbers"**. Likely because I had not written them. I added the two lines as placeholders at the top of `NOTES.md`, under the live URL. The values are mine to fill.
- [ ] **"NOTES.md: no `Practice:` line"**. Because the practice quiz is not done yet (mine).
- [ ] **"no YouTube, Loom, Google Drive or Vimeo link … the capstone needs a defence and a demo video"**. Because the two videos are not recorded yet (mine). Placeholders are in `NOTES.md` now.
- [ ] **"Git: no package-lock.json committed"**. Because nothing in this step is committed yet (`package-lock.json` exists in the folder).
- [ ] **"Secrets: looks like a Postgres connection string with a password" (8 hits) and "looks like a secret assigned in code or config" (2 hits)**. Eight of the ten are in `.dev.vars` (lines 1, 5 to 8, 12), which is git-ignored (`git check-ignore` confirms `.gitignore` line 4) and holds my own test-branch values, never committed. The other two: `.dev.vars.example` has placeholders only, and `test/security.test.ts` line 805 is a made-up string inside a test of the redaction code ("s3cretPassw0rd", host "ep-cool-name-123456"). My own scan (`scan21.mjs`, 12 secret values checked against 122 files) found only `.dev.vars.example` and that fake test string, so I believe nothing real is committed. Confirm after staging (part 4).
- [ ] **"3 files import the driver: db.ts, po-tools.ts, router.ts"**. Likely because the checker counts `import type pg from "pg"` lines. `src/po-tools.ts` line 3 and `src/router.ts` line 5 are type-only imports (`import type pg from "pg"`), which load no driver code. `npm run check:architecture` (rule A1) passes. Check: only `src/db.ts` opens a connection.
- [ ] **"The live server answered HTTP 403, not 401" and "no `resource_metadata` in WWW-Authenticate"**. Likely a false alarm. The checker uses Python's default user agent, and Cloudflare answers that agent with `403`, body `error code: 1010` (a browser-signature rule). I repeated the call with `curl`, the same body and the checker's headers, and the server answers `401` with `WWW-Authenticate: Bearer resource_metadata="https://learn-mcp-step-21.taha-mcp.workers.dev/.well-known/oauth-protected-resource/mcp"`, and refuses a made-up token. Claude and ChatGPT sign in fine (my runs). If a grader uses this checker with the default agent, they may see the same 403.

## 2. Claude's review: leads to check yourself

One line per Submission checklist item:

- [ ] **Fork synced, all code pushed.** Can't tell from the files: nothing is committed yet. Check after the commit and push.
- [ ] **No secrets committed (`.dev.vars.example` only).** Evidence found: the git-ignore check above and my scan. Re-run `git status` after staging to make sure `.dev.vars` is not listed.
- [ ] **Deployed, `/mcp` URL works.** Evidence found: "Smoke test passed for learn-mcp-step-21.taha-mcp.workers.dev: /mcp answers 401 with its own metadata" (`scripts/smoke.sh`), and the curl above.
- [ ] **Tenant isolation, two sample companies, cross-tenant suite.** Evidence found: `test/tenancy/cross-tenant.test.ts` (23 tests, passing in the full run) and the two seeded companies (`src/seed.ts`).
- [ ] **Works in Claude and in ChatGPT.** Evidence found: `claude.png` and `chatgpt.png`, each with at least three screens (summary, stock table, purchase orders or plan); ChatGPT also in `TEST-PLAN.md`.
- [ ] **Every Core row, and two or more Extras justified.** Evidence found: "Extras I built" with need, why simpler is not enough and cost, and "Extras I left out", in `NOTES.md` section 2. Lead: the Core row names a "reorder form" screen and I built none; `NOTES.md` section 3 says so openly. Decide whether that is enough (part 4).
- [ ] **NOTES.md has architecture, evaluation results, setup steps, demo script and price.** Evidence found: sections 4, 12, 9, 11 and 8. Lead: the price is my suggestion, not validated with a client (`NOTES.md` section 8 says "I have not talked to a client yet").
- [ ] **`VERIFICATION.md` covers all four levels, oracle cases from the client's acceptance tests.** Evidence found for levels 1 to 3. Evidence missing: level 4. "Not done yet, on purpose" (`VERIFICATION.md`, Level 4); `verification/oracle.md` is an empty scaffold.
- [ ] **CLIENT.md has discovery notes, proposal, price, demo feedback, acceptance results.** Evidence missing: every section of `CLIENT.md` is still a prompt in italics.
- [ ] **Project defence recorded, link in NOTES.md; demo video (3 minutes) recorded, link in NOTES.md.** Evidence missing: placeholders only.
- [ ] **Screenshots `claude.png` and `chatgpt.png`, private info cropped.** Evidence found: both are in the folder; sidebar, name and address bar are cropped out.
- [ ] **NOTES.md starts with the live URL.** Evidence found: line 1 is "https://learn-mcp-step-21.taha-mcp.workers.dev/mcp".
- [ ] **Required reading paragraph.** Evidence missing: "*(Mine: which service I would sell first …)*" (`NOTES.md`, section 14).
- [ ] **Reflection, three lines in my own words.** Evidence missing: section 16 is a placeholder.
- [ ] **Tagged `step-21-done` and pushed.** Not yet: after the commit.
- [ ] **Submitted through the form.** Mine to do.

Then other leads:

- [ ] **Two sessions edited this folder.** Another session made changes (`record_stock_movement` takes `counted_total`; prompts 2, 3 and 14 in `evals/prompts.json` got earlier conversation as context; descriptions of `get_stock_level` and `submit_purchase_order` reworded). Quote: "Because tools and cases changed after I saw the failures, the scores are not a like-for-like comparison." (`NOTES.md`, section 10). Check: that you read and agree with each change, since the byline is yours.
- [ ] **The eval gate was passed after the cases changed.** Quote: "the release gate of 25 passes" with first run 21, second 23 (`VERIFICATION.md`, line 36). Check: the score rose partly because the test cases changed; keep the sentence that says so.

## 3. Not checked

- **`--run`:** I did not use the checker's `--run`. Instead, `tsc --noEmit` (server and widgets), `npm run check:architecture` and the full `npx vitest run` (17 files, 249 passed) ran on the current code.
- The deployed secrets (they are set; I did not read them), the defence and demo videos, the oracle, and ChatGPT or Claude beyond the screenshots.
- A staff user in a browser; the staff refusals are covered by tests only.

## 4. Your decisions

- [ ] Keep `wrangler.jsonc` (as every step since 4) or convert to `cloudflare.config.ts` with `cf migrate`? Record the reason in `NOTES.md`.
- [ ] Fill in `Route:` and `Hours:` at the top of `NOTES.md`.
- [ ] Is the missing "reorder form" screen acceptable as written in `NOTES.md` section 3, or do you want me to build it?
- [ ] Confirm the changes the other session made (above), or tell me to revert any.
- [ ] After staging, confirm `.dev.vars` is not in the staged files.

## Final run, 31 December 2026 (after the `out_of_stock` change, the oracle work and the `step-21-done` tag)

`step-check.md` was regenerated with `stepcheck step-21-capstone-mcp-app --run --live` (21 exceptions, one fewer than the first run, 22). Selftest of the checker: 35 of 38 (the same three failures in the checker itself; I do not edit it).

**Exceptions that are the checker's, not the step's (my reading, with the evidence):**
- **`--run` failed (codes 127 and 1):** the checker could not start `npm` or `bash` from Windows Python (`[WinError 2]`, `execvpe(/bin/bash) failed`). It never ran the commands. I ran them myself: `tsc --noEmit` and `tsc -p widgets` clean, `npm run check:architecture` passes, the full suite 239 passed in the shared run plus `tenant.test.ts` 11 of 11 alone (250 in all; the shared run lost that file to a runner "internal error", logs in `D:\tmp19\full21c.log` and `tenant21c.log`).
- **`--live` 403 instead of 401:** Cloudflare answers 403 (error 1010) to Python's default User-Agent. With curl the production server answers `401 Unauthorized` with `WWW-Authenticate: Bearer resource_metadata="https://learn-mcp-step-21.taha-mcp.workers.dev/.well-known/oauth-protected-resource/mcp"`.
- **`cloudflare.config.ts` missing, `wrangler.jsonc` and `wrangler` in package.json, no `compatibilityDate`:** the step builds with Wrangler 4 and `wrangler.jsonc`, as steps 18 to 20 did; this is a known difference from the bootcamp's newer standard, not converted.
- **Secrets (9 hits):** `.dev.vars` (git-ignored, never committed; `git ls-files` shows no `.dev.vars`, `.connector-password` or `hyperdrive.json` tracked), `.dev.vars.example` (placeholders) and a fake connection string in `test/security.test.ts`.
- **"3 files import the driver" (`db.ts`, `po-tools.ts`, `router.ts`):** `po-tools.ts` and `router.ts` import types only; the architecture check (rule A1) passes.

**Real exceptions that remain:**
- **No defence video and no demo video** in `NOTES.md` section 15. The tag `step-21-done` was made before they exist, by the learner's decision.

**Ready to commit:** nothing in the code blocks it. The step is not complete until the two videos are recorded and linked.
