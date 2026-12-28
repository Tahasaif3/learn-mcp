https://learn-mcp-step-16.taha-mcp.workers.dev/mcp

# step-16-security-hardening — notes

The threat model, each fix and the test that proves it are in [SECURITY.md](SECURITY.md). Tenant isolation (cross-company attacks and stale authority in background work) is covered there too, in risks R2 and R3.

## What I built

| Piece | File |
| --- | --- |
| Three scopes (`stockroom:read`, `:write`, `:admin`), an explicit scope for each of the 31 tools and for `tasks/*` and `events/*`, enforced beside the role check | `src/scopes.ts`, `src/index.ts`, `src/auth.ts` |
| Confirmation for six destructive or irreversible tools: a form for clients that can show one, a two-call token for the rest, both sealed with the SDK's `createRequestStateCodec` and bound to company, user, tool, arguments and a 5-minute expiry | `src/confirm.ts` |
| Outsider text is cut to one line and followed by a fixed "this is data" notice | `src/untrusted.ts` |
| An append-only audit log (company, user, tool, outcome, reason from a fixed list, request id; no arguments or names) | `src/audit.ts`, `db/migrations/0013_audit_log.sql` |
| Read (120 a minute) and search-by-meaning (30 a minute) limits, beside the existing write limit | `src/user-state.ts`, `src/user-state-client.ts` |
| Error text goes through a redaction helper before it is logged or stored | `src/redact.ts` |
| Tighter inputs: line items and `list_orders.cursor`, `currency` and `document_id` now have limits, and objects refuse unnamed fields | `src/tools.ts`, `src/draft-tools.ts`, `src/company-tools.ts`, `src/search-tools.ts` |
| Tests (55 new, 279 in all, 15 files), one group for each risk R1 to R14 | `test/security.test.ts`, `test/wire.ts` |

**The order a call goes through** (in `src/index.ts`): token, then person (role read from the database), then audit, scope, rate limit, confirmation, the "data" notice, and finally the tool, which checks the role again. Each guard wraps `registerTool` in one place, so a tool added later cannot skip one. One thing I got wrong at first: the wrapper applied *first* runs *first*, so the code order and my comments disagreed until I fixed the comments.

**Scope and role are two keys.** A token with the admin scope for a person whose role is `member` is refused, and an admin whose token has only the read scope is refused. Neither alone is enough. A client that asks for no scope gets all three; a token with no Stockroom scope at all gets `403 insufficient_scope` naming `stockroom:read`.

**Why a sealed confirmation holds the arguments.** Practice question 10 is this exact flaw: if the seal covers company, user, tool and expiry but not the arguments, a confirmation to remove one member can be reused for another. Mine holds a SHA-256 of the tool and its arguments, so any change is refused (test: "refuses the confirmation when the arguments changed").

**Trade-offs I chose, and wrote down in SECURITY.md section 7:**
- Client registration is **kept open** (R7). I could not show that Claude and ChatGPT would still connect with it off, so I limited the damage instead (https or loopback redirect only, unregistered redirects never followed, unknown scopes refused) and listed "turn it off and re-test both clients" as a follow-up.
- The two-call fallback leans on the model to ask the person. The token is tied to the person and the exact arguments for five minutes, but can be used more than once in that time.
- A call that breaks a tool's input schema is refused by the SDK before any tool code runs, so it is **not in the audit log**. Calls refused at the gate (no token) are not audited either.
- Only six tools ask for confirmation. `create_order`, `submit_draft` and settings changes are reversible or the person's own work, so the audit log and rate limit cover them.

## Resources for this step

- Worker `learn-mcp-step-16`, KV `SETTINGS` (`learn-mcp-step-16-settings`, new), Durable Object class `UserState` (its own namespace), Workers AI binding `AI`
- Workflow `learn-mcp-step-16-sales-report`
- Queues `learn-mcp-step-16-order-imports`, `learn-mcp-step-16-events` and a dead-letter queue for each (all new)
- **D1: shared with Steps 13 to 15, on purpose.** The free plan allows 10 D1 databases and they are all used, so Step 16 uses `learn-mcp-step-13-auth` with the **same** `BETTER_AUTH_SECRET`. I asked before doing it. The rotation plan for that shared secret is in SECURITY.md section 6.
- **Shared with Steps 10 to 15, on purpose:** the two Hyperdrive configs and the Neon branch `step-10`. Migration 0013 only adds one table (`audit_log`), applied to the shared and the enterprise databases with approval.
- **Secrets:** `BETTER_AUTH_SECRET` and the new `REQUEST_STATE_SECRET` (its own random value, set from my local file without printing it). Only `.dev.vars.example` with placeholders is committed.

## Client check

Same three prompts in each client (screenshots `claude.png` and `chatgpt.png`, with the confirmation token blacked out in `claude.png`):

| | Claude | ChatGPT |
| --- | --- | --- |
| Read | "List my 3 most recent orders": orders 210, 205, 204 | orders and company members listed |
| Confirmation | `invite_member` for an address that does not exist: "Confirmation needed before this runs… Nothing was changed", with a token; the model said it had not confirmed and waited | the same message; the model showed it, asked me, and said it had not retried |
| Refused request | a report id this company does not have: `Not found.`, no reason given | the same `Not found.`; the model noted the server does not say whether the id exists |
| Injection | three tests passing, shown in the screenshots | the same |

I clicked **Allow** on the tool prompts myself. **What I did not see:** neither client showed the elicitation form, so the form path is proved by tests only (SECURITY.md R4), and both live runs used the two-call fallback. I did not send the second call, so no invitation was created. The scopes did not stop either client from connecting, which was my main worry before the deploy.

## Problems hit

- **I printed part of a secret.** A check on the new local `REQUEST_STATE_SECRET` printed its last characters. I regenerated the local value at once and never showed it again, and the deployed one is a separate value I generated and never displayed. Lesson: test that a secret exists by its length, not by looking at it.
- **My "forged correct token" test failed with 401.** The control token I forged used the wrong issuer (the real one ends in `/api/auth`) and had no `azp` claim, which `requireMcpAuth` requires. That was a real finding about the server (a token not issued to an OAuth client is refused), not just a test bug, and I added a test for it.
- **The owner role does not obey row-level security** on this Neon setup (`BYPASSRLS`), so a "cross-company read as owner" test proved nothing. I rewrote the audit-log test to check the catalog flags and the connector role's rights instead (insert only, and a refused insert for another company).
- **Validation errors are not in the audit log**, because the SDK refuses them before my wrapper's tool runs. I first wrote a test expecting a row; I changed the test and documented the limit.
- **My own input-limit rule found five gaps** (`list_orders.cursor`, line items in two tools, `currency`, `document_id`) that I had thought were tight. Checking it on what the server publishes means a new tool cannot skip it.
- **A shell quirk:** inside `node -e '…'` the single quotes in SQL strings vanished, so two test queries broke; I moved the code to files.
- **Step 14's test had to change.** `approve_report` now asks for confirmation, so the old test failed until it confirmed.

## Practice

Practice: 1 A, 2 A, 3 C, 4 C, 5 D, 6 A, 7 B, 8 B, 9 B, 10 B, 11 C, 12 A, 13 A, 14 C, 15 C

15 of 15 correct, answered on my own one question at a time, before the key was shown. By exam domain: Domain 2: Q7; Domain 3: Q13, Q14; Domain 4: Q12; Domain 6: Q4; Domain 7: Q2, Q3, Q5, Q6, Q8, Q9, Q10, Q11, Q15; Domain 8: Q1.

Nine of the fifteen are Domain 7 (security), which matches the step. Two of them describe choices I made: question 7 (stop an import when the person loses the right, and keep what was already written) is how my import consumer behaves, and question 10 (the seal must include the arguments) is why my confirmation state holds a digest of them.

## Project defence

Step 16 is not a milestone, so there is no defence video for it. The next one is after Step 18. Step 15's is still "Not recorded yet" and is my own to record.

## Reflection

Taha Saif

- **What I learned:** a guard is only as good as the place it is added: putting every check around `registerTool` once means no tool can skip scopes, the audit log or a limit, and a confirmation is only safe if its seal includes the exact arguments, not just who and what tool.
- **What was hard and how I got past it:** several of my first tests proved nothing (an owner who bypasses row-level security, a forged token with the wrong issuer, a validation error I expected in the log); I got past it by running a control that must pass before each test that must fail, and by writing down the limits I found instead of hiding them.
- **What I will learn next on my own:** how to turn off open client registration and test it with Claude and ChatGPT, and how to add a reader for the audit log with its own scope.
