https://learn-mcp-step-20.taha-mcp.workers.dev/mcp

# step-20-billing-and-distribution: notes

**Status (30 December 2026): deployed (version `ed02f441`). Stripe test mode only. In both ChatGPT and Claude: the usage limit was reached and refused, a test-mode upgrade changed the plan to Pro through the webhook, and `get_my_plan` showed it. Practice questions: 2 of 15.**

Evidence for this step: [plan.md](plan.md) (the design I approved), [TEST-PLAN.md](TEST-PLAN.md), [DISTRIBUTION.md](DISTRIBUTION.md), `claude.png` and `chatgpt.png` (a refused report above, the Pro plan after the upgrade below), `test/billing-math.test.ts`, `test/billing.test.ts`.

## What I built

Step 19's server, plus plans, limits and a way to pay.

| Piece | File |
| --- | --- |
| Plans (Free $0 / Pro $29 / Team $99), what each tool costs, the limit arithmetic, all pure and unit tested | `src/billing.ts` |
| Stripe: signature check, event reading, creating a Checkout session (refuses a key that is not `sk_test_`) | `src/stripe.ts` |
| One Durable Object per company counts calls and heavy calls per month | `src/company-billing.ts` |
| Neon tables and the one transaction that applies an event once | `db/migrations/0014_billing.sql`, `0015_billing_event_applied.sql`, `src/billing-store.ts` |
| The guard that checks the plan on every tool call, and asks before a costly one | `src/plan-guard.ts` |
| Tools `get_my_plan` (with a screen) and `upgrade_plan` | `src/billing-tools.ts`, `widgets/src/plan-status.tsx` |
| The Stripe webhook | `src/stripe-webhook.ts` |
| `annotations.title` on every tool | `src/annotate.ts` |
| A script that makes the two test prices | `scripts/stripe-setup.mjs` |
| 57 new tests | `test/billing-math.test.ts`, `test/billing.test.ts` |

## Decisions

- **Two meters, not one.** Ordinary calls and "heavy" calls (reports, imports, search by meaning). A report costs 12 per year it covers, an import 1 per 100 rows. Limits per month: Free 500 and 20, Pro 10,000 and 300, Team 100,000 and 3,000. These numbers are my estimates, not measured costs.
- **Only the webhook changes a plan.** `upgrade_plan` makes a checkout and records it. Paying changes nothing until Stripe's signed event arrives. That is why the screens say "the plan changes only after the payment is confirmed".
- **The company comes from the stored checkout, never from Stripe metadata.** The webhook has no signed-in user, and forced row-level security hides the record from it, so two narrow functions return only the company id for a given session or subscription.
- **Each Stripe event is processed once** (its id is the primary key) and an event older than the last one applied is ignored.
- **The plan guard sits after the confirmation guard**, so a confirmation round is not counted twice. A call that cannot fit is refused straight away without asking.
- **Cancelling counts:** a queued import and a report workflow re-check the plan right before they run.
- **Tenant isolation:** the counter's name is `org:<orgId>` built from the token's company, and the object checks that name before it answers. `test/billing.test.ts` runs two companies and checks one company's calls never appear in the other's meter.
- **I left out** live mode, tax, invoices, a customer portal and annual plans. `DISTRIBUTION.md` lists what a real directory listing still needs.

## Resources for this step

| | |
| --- | --- |
| Worker | `learn-mcp-step-20`, versions `9ea5a95b`, `a5d40c15`, then `ed02f441` (current) |
| KV | `learn-mcp-step-20-settings` (new) |
| Queues | `learn-mcp-step-20-order-imports`, `-order-imports-dlq`, `-events`, `-events-dlq` (new) |
| Durable Object | `CompanyBilling` (new class, migration `v2`) |
| Neon | branch `step-20` (new, from `step-19`) |
| Sign-in D1 and Hyperdrive | Step 13's D1 and the existing two Hyperdrive configs (**shared**, as in Step 19) |
| Secrets | `BETTER_AUTH_SECRET` (the same as Step 13's), `REQUEST_STATE_SECRET`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` (new) |
| Stripe (test mode) | two products with monthly prices, and one webhook endpoint with four events |

I asked before every resource, migration and deploy.

### What went wrong, and what I learned

- **The billing tables were in the wrong place.** The shared Hyperdrive configs point at the **step-10** Neon branch, not at `step-20`, so the deployed Worker reported `relation "company_plans" does not exist`. I had only migrated the step-20 branch. With approval I applied migrations 0014 and 0015 to the step-10 branch (shared and dedicated). Lesson: with a shared Hyperdrive, "the database the Worker uses" is the one the config points at, so check that before trusting a green local test.
- **A Stripe test key was pasted into the chat** by mistake (a prompt that did not hide typing). I rolled the key and moved the entry to a hidden prompt.
- **20 simultaneous calls: 16 of 20 passed.** Every request read the plan from Neon at once. I moved the plan sync into the company's Durable Object so it reads once.
- **A cancelled plan let usage through** because my check used the same function as a zero-cost call. I compare usage with the plan's limit directly.
- **A bad experience:** a second report asked for confirmation and then refused. It now refuses first.

## Results

See [TEST-PLAN.md](TEST-PLAN.md). In short: ChatGPT and Claude both passed all six rows. Neither showed URL-mode elicitation; both used the plain link, which the step allows. Neither showed our form; the two-call fallback worked in both.

## Practice questions

**Taha Saif**

Practice: 1 D, 2 B, 3 A, 4 C, 5 B, 6 A, 7 C, 8 D, 9 D, 10 A, 11 C, 12 B, 13 D, 14 C, 15 B

Score: 2 of 15 against the key (questions 10 and 13), answered one at a time on 30 December 2026 before the key was opened.

By exam domain: Domain 2, Applications and Integration, 1 of 3 (questions 2, 3, 10); Domain 7, Security and Safety, 0 of 5 (7, 8, 9, 14, 15); Domain 3, Claude Code, 1 of 2 (11, 13); Domain 8, Tools and MCP, 0 of 3 (4, 5, 12); Domain 5, Model Selection and Optimization, 0 of 1 (1); Domain 1, Agents and Workflows, 0 of 1 (6).

## Reflection

**What I learned.** Charging for a server is a server-side job: every tool call checks the company's plan and usage, and only Stripe's signed webhook changes a plan, never the chat, the widget or anything the client sends. The company comes from the checkout record the server stored itself, and each event is applied once, with older ones ignored. I also saw that a limit is only real if it holds under concurrent calls and is checked again when queued work finally runs.

**What was hard, and how I got past it.** The deployed Worker reported `relation "company_plans" does not exist` even though I had migrated the step-20 branch, because the shared Hyperdrive configs still pointed at the step-10 branch. Applying migrations 0014 and 0015 there fixed it, and I now check which database the Worker really uses before I trust a passing local test. I also had to roll a Stripe test key that I pasted into the chat by mistake, and I now enter secrets only at a hidden prompt.

**What I will learn next on my own.** I will measure what each tool really costs in Cloudflare and Neon usage, because my plan limits are estimates, and use those figures to revise the Free, Pro and Team numbers. After that I will study what a real listing and live billing still need: tax, invoices, a customer portal and annual plans.

Taha Saif
