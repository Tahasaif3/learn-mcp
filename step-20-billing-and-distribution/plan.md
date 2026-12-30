# Step 20 plan: billing and distribution

Status: **proposed, waiting for approval.** Nothing in this plan has been built or created yet.

## What this step must do

Stockroom needs revenue. Each customer company gets a plan, the server checks that plan and the company's usage on **every** tool call, payment happens on Stripe's own page outside the chat, and the server is prepared for Claude's and ChatGPT's directories. Stripe stays in **test mode** the whole way.

## 1. What a plan limits, and why

Two meters per company per calendar month (UTC):

- **Calls**: every tool call that is not exempt. It protects the Worker, Neon and Durable Object costs of ordinary use.
- **Heavy calls**: the calls that cost real money each time they run: reports and report tasks (Workflows), bulk imports (queue and many writes), and the two tools that run Workers AI (`search_sales_policy`, `find_products`).

| Plan | Price (USD per month, test mode) | Calls | Heavy | Why this size |
| --- | --- | --- | --- | --- |
| Free | 0 | 500 | 20 | Enough to try every screen. The heavy limit keeps the AI and Workflow cost of a free company small. |
| Pro | 29 | 10,000 | 300 | A small distributor working daily. |
| Team | 99 | 100,000 | 3,000 | Several staff, regular imports and reports. |

These numbers are **estimates, not measurements**: I have not read the Cloudflare or Neon bill for a company. The rule I used is that a company on any plan should cost clearly less than it pays, with heavy calls assumed at a few cents each. I will check them against the real bills later and say so in NOTES.md.

A heavy call counts more than one unit when it is bigger: a sales report counts **one unit for each month it covers** (a year-long report is 12), and a CSV import counts one unit for each 100 rows, rounded up. Every other heavy call counts 1.

## 2. Where the truth lives

- **Neon (source of truth).** One new migration, `0014_billing.sql`, additive so Steps 10 to 19 on this database keep working:
  - `company_plans(org_id pk, plan, status, stripe_customer_id, stripe_subscription_id, last_event_at, updated_at)`: no row means Free.
  - `billing_checkouts(session_id pk, org_id, plan, created_by, created_at)`: the company a Checkout session was made for, recorded **when the server creates it**.
  - `stripe_events(event_id pk, org_id, type, stripe_created_at, applied, received_at)`: each Stripe event is processed once.
  - All three have forced row-level security on `org_id`, like every business table.
  - Two narrow lookup functions that return **only** an `org_id`: `billing_company_for_session(session_id)` and `billing_company_for_subscription(subscription_id)`. They are the one way the webhook, which has no signed-in person, can find the company without opening the tables to every tenant. Nothing else uses them.
- **A company Durable Object (new class `CompanyBilling`, named `org:<orgId>`)** holds the company's plan as it last heard it and the two counters for the current month. It is the one place that counts, and it counts one call at a time, so 20 calls at once cannot pass the limit. The company ID only comes from the verified token (rule A5).
  - The webhook **pushes** each plan change into it right after the change is saved in Neon.
  - If the object has no plan, or its copy is older than 5 minutes, the Worker reads the plan from Neon and sets it. So a missed push heals itself, and a cancellation takes effect at once, not in a minute.
  - A new month starts by comparing the stored month with today's. It needs no alarm.

## 3. The check on every call

A new guard, `limitPlan`, joins the chain right after the scope check and **before** the per-minute rate limit, so a call refused for plan reasons uses none of the rate limit:

`log, audit → scope → plan and usage → rate limit → confirmation → untrusted notice → tool`

- `src/billing.ts` has one table, `TOOL_COST`: for each published tool, whether it is exempt, a plain call or heavy. **A tool missing from the table is refused** (it fails closed, like an unknown tool in `TOOL_SCOPE`), and a test fails if any published tool is missing.
- Exempt: `get_my_plan` and `upgrade_plan`, so a company at its limit can still see why and fix it.
- When a limit is reached the call returns a clear, recoverable message that names the plan, the meter, how much was used and when it resets, and tells an owner or admin to say "upgrade my plan". It is logged as `result: refused`, `reason: limit`.

## 4. Payment, outside the chat

- **`upgrade_plan` (owner or admin only; a member is refused).** It creates a Checkout session in Stripe for the signed-in company, records `session_id → org_id` in `billing_checkouts`, and returns the Stripe page address.
  - A client that supports elicitation gets `input_required` with a **URL-mode** elicitation that opens that page; the sealed state is bound to company and user (the Step 16 helper).
  - Any other client gets the plain link in the text.
  - The tool **never** changes the plan. The plan changes only when Stripe's webhook says so.
- **`POST /stripe/webhook`.**
  - It verifies Stripe's signature (HMAC-SHA256 over the timestamp and the raw body, constant-time compare, 5-minute tolerance) before reading anything else, and refuses a missing secret.
  - It refuses any event that is not test mode (`livemode: true`). The server also refuses to start a Checkout if the secret key does not start with `sk_test_`.
  - It finds the company **only** through the stored record (the narrow lookup), never from metadata or anything the client sent, then sets the tenant with the Step 6 helper before it changes the plan.
  - It stores each event ID once (a repeat does nothing) and ignores an event older than the one already applied.
  - Events handled: `checkout.session.completed` (plan on), `customer.subscription.updated` (plan or status change), `customer.subscription.deleted` (back to Free), `invoice.payment_failed` (status `past_due`; limits stay for now and `get_my_plan` says so).
- No Stripe SDK: two small `fetch` calls to Stripe's REST API and a short verifier. That keeps the dependencies as they are.
- **Success and cancel pages:** a plain Worker page that says "You can go back to the chat". It holds no checkout.

## 5. What the person sees

- **`get_my_plan` and a new screen, `plan-status`:** plan, status, usage of each meter as a bar, the date the month resets, and a note if a payment failed. It has no checkout, no card field and no link to one. The text answer holds the same numbers for clients with no screens.
- **A costly action asks first.** Before a heavy call that would use at least 10% of the plan's monthly heavy limit, the server asks with a form-mode elicitation that states the cost ("This report covers 12 months and uses 12 of your 20 heavy calls this month; you have used 3"). It uses the Step 16 sealed state, and the plain two-call fallback for clients without elicitation.
- **ChatGPT listing mode.** A Worker variable `UPGRADE_PROMPTS` (`on` by default, `off` for a ChatGPT listing). With `off`, the limits stay but no tool text, screen or error mentions plans for sale, an upgrade or a link to payment (OpenAI's plugin guidelines, 5.1), and `upgrade_plan` is not published. Set per deployment, and described in `DISTRIBUTION.md`.

## 6. Tests that must pass (real Neon, real sign-in, signed test webhooks)

1. A member who is not owner or admin runs `upgrade_plan` and is refused; no Checkout session is made.
2. A webhook for a session recorded against company A cannot change company B's plan, even when its metadata names B.
3. The same event delivered twice changes the plan once.
4. An older event arriving after a newer one does not undo it.
5. Twenty calls at once against a limit of 10 let in exactly 10.
6. A cancellation while a report or import is queued: the handler re-checks the company's **current** plan right before it works, finds the usage is now over the Free limit, stops, and records the reason. (Authority at run time, `AGENTS.md`.)
7. A webhook with a bad, missing or old signature, a live-mode event, or no secret set is refused and changes nothing.
8. Plans and usage are per company: company A using up its limit leaves company B's calls allowed.
9. A tool that is not in `TOOL_COST` is refused; `get_my_plan` works at the limit; with `UPGRADE_PROMPTS=off` no published text mentions upgrading.
10. Pure unit tests for the cost rules (report months, import rows), the month rollover and the signature check.

The existing suite stays green: 318 tests from Step 19, plus these. The architecture check gains rules for the new files (only `billing.ts` and the webhook touch Stripe; only the tenant helper opens a transaction).

## 7. Distribution (written, not submitted)

`DISTRIBUTION.md`: the directory checklist filled in from the `build-mcp-app` skill and both directories' guides, a privacy policy and terms draft, a test account plan for reviewers, the screenshots each directory needs, the ChatGPT listing setting, and a plain list of what is still missing before anyone could submit. The policy and terms are drafts for a human or lawyer to review, not legal advice.

## 8. What I need, and what costs something

Each of these I will ask about when I reach it:

- Neon branch `step-20` from `step-19`: 10 of 10 branches, the last on the Free plan.
- KV namespace `learn-mcp-step-20-settings`, four queues, the new Durable Object class (declared in `wrangler.jsonc`, created on deploy).
- Secrets, set by you in your own terminal: `BETTER_AUTH_SECRET` (Step 13's value again, because Step 20 also shares Step 13's sign-in database), `REQUEST_STATE_SECRET`, `STRIPE_SECRET_KEY` (test) and `STRIPE_WEBHOOK_SECRET`.
- Stripe test mode, by you: the account; two products and prices (Pro and Team; I will write a script you run in your own terminal, so the key never enters the chat); the webhook endpoint in the dashboard for `/stripe/webhook`; and the test purchase on Stripe's page with Stripe's published test card, typed by you.
- Free plan gaps as in Step 19: no new D1 or Hyperdrive, so Enterprise Retail cannot be selected in client runs.

## 9. Left out on purpose

Live mode, tax, invoices and Stripe's customer portal; annual plans, proration and coupons; Stripe's own usage metering (the server counts, not Stripe); price in euros (the demo data mixes EUR and USD, so I price in USD and note it); submitting to either directory.
