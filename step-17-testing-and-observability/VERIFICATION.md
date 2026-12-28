# Verification: step 17 (testing and observability)

The four levels from `docs/agentic-app-verification.md`, for the server at `https://learn-mcp-step-17.taha-mcp.workers.dev/mcp` (version `7f4f3005`).

| Level | What ran | Result | Evidence |
| --- | --- | --- | --- |
| 1. Source code | Read the new code: `src/observe.ts` (log line has no arguments or names), the spans, `scripts/check-architecture.sh`; the architecture check on every push | Architecture check passes (A1 to A5); a deliberate driver import fails it (NOTES.md) | `ARCHITECTURE.md`, `scripts/check-architecture.sh`, NOTES.md |
| 2. Automated tests | `npx tsc --noEmit`; the full suite in the Workers runtime against real Neon and real sign-in (18 files, 295 tests); the eval snapshot test re-run after the last description change; CI workflow on every push, with the cross-tenant suite as its own step | Typecheck clean; 295 passed (about 21 minutes); eval and architecture tests 5 passed afterwards | `test/`, `.github/workflows/step-17-ci.yml`, the CI screenshot in `claude.png` and `chatgpt.png` |
| 3. Running app in a browser | Claude in Chrome drove ChatGPT with the Stockroom Observability plugin, one fresh chat per case, ten questions | 10 of 10 answered; first run 7 right, 3 not (my run, see below); re-run 10 of 10 | `verification/browser/`, `verification/app-answers.md` |
| 4. Oracle | Ten answers I worked out from the company's own data in Neon with SQL, without reading `src/` and before seeing the app's answers | All 10 match by the rule fixed beforehand (exact to the cent, same order, exact counts, empty means nothing found, cross-tenant figure differs from the other company's 212) | `verification/oracle.md` |

## What failed and what I changed

- **Oracle cases 1, 2 and 3 did not match on the first browser run** (10,623.70 against my 10,710.50; March 1,115.10 against 1,153.30; rice 2,247.50 against 2,287.50). The figures stopped at order 203, so I suspected the server. I checked it three ways before changing any code: read the SQL (no order cutoff), checked the Hyperdrive config (caching off), and watched `wrangler tail` while I asked for `get_sales_summary` and `answer_business_question` by name: both logged a call for this company and returned 10,710.50, my answer.
- **The cause was my browser run.** In those three chats the plugin mention was never turned into a chip, so ChatGPT never called the server. The other seven chats had the chip. I re-asked the three with the chip attached and they matched. Nothing in the Worker changed. What I changed is the run: a result counts only if the chip shows in the screenshot and the log has a matching `tool_call` line.
- **Evals (level 3 in a wider sense).** The automated run missed prompt 3 once (29 of 30); ChatGPT missed prompts 9 and 29 (28 of 30); Claude missed prompt 2 and, without a hint, prompt 13 (28 of 30). I changed four tool descriptions (`submit_draft`, `list_orders`, `get_sales_summary`, `answer_business_question`) and redeployed. Prompt 2 in Claude is still wrong and is recorded in `evals/manual-claude.md`.
- **Log noise.** "This socket has been closed" lines hid real errors; a `closing` flag in `src/db.ts` fixed it and later tails had none.

## What this does not prove

- The oracle is ten questions on one company's data, frozen on 2026-12-29, worked out by one person with SQL on the same database the server reads. It shows these ten answers are right; it does not show that other questions or other companies are.
- Case 10 compares against the shared-tier company's count by reasoning (212), not by a second browser run in the other company. Isolation is proved by the cross-tenant suite in level 2, not by this case alone.
- The browser level ran in ChatGPT only. Claude in Chrome cannot act on claude.ai, so Claude's side is the manual eval pass (28 of 30), not a driven browser run.
- ChatGPT repeats figures in its own words and sometimes adds a currency symbol; the match rule uses the number in the text, not its wording. I did not open every tool result to read the raw rows, except for the two explicit calls above.
- The eval pass in each client was one run by hand on one day. Models vary between runs, and the choice-only API run is more forgiving than the real clients.
- The traces and logs show what happens on a call that works. I have not tested the server under load, and the Free plan keeps 0.5 GB of observability data a day.
- Three Postgres connections per call, about a second each in `connect`, are slow. That is measured and written in OBSERVABILITY.md; I did not fix it in this step.
