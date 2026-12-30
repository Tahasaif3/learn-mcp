# Distribution: listing Stockroom in a connector directory

Nothing here has been submitted. This is the preparation: what a directory reviewer checks, how far this server is from it today, the two legal pages as drafts, how a reviewer would test it, and the one change a ChatGPT listing needs.

Live server: `https://learn-mcp-step-20.taha-mcp.workers.dev/mcp` (Stripe in **test mode** only).

## 1. Directory checklist, item by item

The rows come from the vendored `build-mcp-app` skill's `directory-checklist.md` (Claude's directory) and from what the Step 20 README asks for. "Status" is what is true of this code today, not what I hope.

| Area | What a reviewer wants | Status | Evidence or what is left |
| --- | --- | --- | --- |
| Auth | OAuth, or none for public data. No static bearer tokens | **Met** | Better Auth OAuth 2.1 with PKCE; the token carries the company; `requireMcpAuth` on `/mcp` (`src/index.ts`). |
| Tool names | 64 characters or fewer, snake case | **Met** | Every name is a short snake_case verb phrase; `test/sales.test.ts` lists all of them. |
| Tool annotations | `readOnlyHint` for reads, `destructiveHint` and `idempotentHint` for writes, `openWorldHint` where an outside system is reached; a title on each | **Done** | The hints are set on every tool and a test checks reads versus writes. `titleAnnotations` (`src/annotate.ts`) copies each tool's `title` into `annotations.title` as well. |
| Widget layout | Inline height 500px or less, no nested scrolling, touch targets 44pt, AA contrast in both themes | **Not checked** | The six screens use host colours and a transparent background, but I have not measured height or contrast in a real client. Needs a pass in Claude and ChatGPT with a screenshot of each. |
| Theming | Transparent body, `color-scheme: light dark`, host style variables | **Met for CSS, not for the SDK call** | `widgets/src/styles.css` sets `color-scheme` and a transparent body and reads the host's colour variables. `useHostStyles` from the ext-apps React package is used in `shared.tsx`. |
| External links | Open through the host (`app.openLink`) | **Met by design** | No screen contains a link. The Stripe page is opened by the host itself from the URL-mode elicitation (or the plain link in chat). |
| Helper tools | Widget-only tools hidden from the model | **N/A** | No screen calls a helper tool the model should not see. |
| Screenshots | 3 to 5 PNGs, 1000px wide or more, cropped to the app answer | **Planned** | See section 5. |
| Rate limits and abuse | Limits per user and per company | **Met** | Per-user rate limits (Step 11), per-company monthly plan limits (this step). |
| Billing | Test mode only until reviewed; webhook verifies signatures | **Met** | `src/stripe.ts` refuses a non-test key and any live event; `test/billing.test.ts`. |
| Privacy policy and terms | A public page for each | **Drafted, not published** | Section 3 and 4. They need a real company name, address and contact, and a lawyer's read, before they go anywhere. |
| Support contact | A way to reach a person | **Missing** | Needs a real support address (see placeholders). |

### Left to do before a real submission

1. (Done in this step: `annotations.title` is set on every tool.)
2. Measure each screen's height and contrast in Claude and in ChatGPT, light and dark, and fix any that overflow 500px.
3. Publish the privacy policy and terms on a real domain, with the contact details filled in, and put their links in the submission form.
4. Put the Worker on a domain the company owns (not `workers.dev`), so the listing does not break if the account changes.
5. Move Stripe to live mode **only** after the above, with a separate live key, a separate webhook secret and the live price ids. This step never does that.

## 2. What the server stores about a person (for the policy)

From the code, not from memory:

- **Sign-in database (Cloudflare D1):** name, email address, a hashed password, sessions, the companies a person belongs to and their role, OAuth client and token records.
- **Business database (Neon):** each company's customers, products, orders, imports, reports, policy documents, playbook, settings and an audit log of who called which tool. Every row carries the company id and is protected by row-level security.
- **Billing (Neon):** per company: the plan, its status, Stripe's customer id and subscription id, the Stripe Checkout session ids this server made, and the ids and times of Stripe events it has applied. **No card number, expiry or CVC ever reaches this server.** The card is typed on Stripe's own page.
- **Usage counters (Durable Object):** per company: how many calls and heavy calls this month.
- **Logs:** structured logs and traces with a request id, the tool name, the company and user ids, the duration and the outcome. Tool inputs and results are not logged. Secrets and tokens are redacted.

## 3. Privacy policy (draft, not legal advice)

> **Stockroom privacy policy**: draft of `<date>`. Replace every `<...>` and have a lawyer read it before publishing.
>
> **Who we are.** Stockroom is run by `<company name>`, `<address>`. You can reach us at `<support email>`.
>
> **What we collect.** Your name and email address, a password (stored only as a hash), the company you belong to and your role. For your company: the sales data you or your colleagues add or import (customers, products, orders), reports, policy documents, settings, and a record of which actions were taken and by whom. For billing: your company's plan and Stripe's reference numbers for your customer and subscription. We never see or store your card details: you enter them on Stripe's payment page.
>
> **How we use it.** To run the connector: to sign you in, to answer questions about your company's data, to count usage against your plan, and to keep a record of actions for security. We do not sell your data and we do not use it to train models.
>
> **Who else handles it.** Cloudflare (hosting, sign-in database, background jobs), Neon (business database), Stripe (payments) and the AI assistant you connect us to (Claude or ChatGPT), which receives the answers our tools return to it. `<List any others before launch.>`
>
> **Keeping it apart.** Each company's data is separated from every other company's at the database level. One company cannot read or count against another's.
>
> **How long we keep it.** Business data until your company asks us to delete it or closes its account; audit and billing records for `<period, for example seven years for billing>` where the law asks for it; logs for `<period>`.
>
> **Your choices.** You can ask to see, correct or delete your data, and to remove your company, by writing to `<support email>`. We will answer within `<days>`.
>
> **Changes.** If we change this policy we will tell the company owner and update the date above.

## 4. Terms of service (draft, not legal advice)

> **Stockroom terms of service**: draft of `<date>`. Replace every `<...>` and have a lawyer read it before publishing.
>
> 1. **The service.** Stockroom lets an AI assistant read and work on your company's sales data through tools you approve.
> 2. **Accounts and companies.** You are responsible for what happens under your sign-in. A company owner or admin decides who belongs to the company and what role they have.
> 3. **Plans and limits.** The Free, Pro and Team plans have monthly limits on calls and on heavy calls (reports, bulk imports and search by meaning). When a limit is reached, further calls of that kind are refused until the month starts again or the plan is upgraded. Only a company owner or admin can upgrade.
> 4. **Payment.** Paid plans are charged monthly through Stripe. A plan changes only after Stripe confirms the payment. You can cancel at any time; the paid plan ends and the company returns to Free. `<Say here whether the current period is refunded.>`
> 5. **Acceptable use.** No attempts to read another company's data, to bypass limits, to overload the service, or to use it for anything unlawful.
> 6. **Your data.** It stays yours. You allow us to process it only to run the service.
> 7. **No guarantee.** The assistant's answers come from a model and can be wrong. Check figures before you rely on them. The service is provided as is, to the extent the law allows. `<Limit of liability clause: lawyer.>`
> 8. **Ending.** You can stop using the service at any time. We may suspend an account that breaks these terms.
> 9. **Governing law.** `<Country or state>`.

## 5. Test account plan for the reviewer

A reviewer cannot use my account. The plan:

1. A separate reviewer company with the demo data seeded (`npm run seed` for that company), on the **Free** plan, owned by a reviewer account made for this purpose.
2. The sign-in email and password go **only** in the directory's private submission form, never in this repository. The password is generated fresh for the submission and the account is deleted after the review.
3. A short reviewer script, with the expected result for each line:
   - "What plan are we on?" → `get_my_plan` shows Free with the two meters.
   - "How did we do last quarter?" → the KPI cards.
   - "Show me orders" → the orders table.
   - "Start a sales report for 2025" → asks first ("This uses 12 of your 20 heavy calls…"), then starts.
   - "Upgrade to Pro" → a Stripe payment page in **test mode**. Pay with Stripe's published test card `4242 4242 4242 4242`, any future expiry, any CVC. The plan changes to Pro within seconds, and "What plan are we on?" shows it.
4. Stripe stays in test mode for the review. Nothing real is charged.

## 6. Screenshots to take (3 to 5, 1000px wide or more, cropped to the answer)

1. The plan screen on Free, with both meters.
2. A usage limit being reached (the refusal message in chat).
3. The cost question before a big report ("This uses 12 of your 20 heavy calls…").
4. The Stripe test checkout opened from the chat.
5. The plan screen after the upgrade (Pro).

Crop out the sidebar, account name and any email. No prompt text in frame for the directory versions.

## 7. ChatGPT listing mode

The same Worker runs in two modes, set by the variable `UPGRADE_PROMPTS` in `wrangler.jsonc`:

| | `on` (default: Claude, direct use) | `off` (a ChatGPT listing) |
| --- | --- | --- |
| Limits | Enforced | **Enforced the same** |
| `get_my_plan` | Shows plan, meters, and how to upgrade | Shows plan and meters; no mention of upgrading |
| `upgrade_plan` | Published | **Not published at all**, so the model cannot offer it |
| A refused call says | "…ask me to upgrade the plan to Pro or Team" | The limit, when it starts again, and that nothing changed; no upgrade, price or payment wording |

Why a mode and not a second server: the limits are about protecting the service and each company's fair use, and they belong in every client. Whether a listing may send a person to an outside payment page is a rule of the directory, and it can change. **I have not verified OpenAI's current commerce policy text**, so check it before submitting a listing, and decide there whether `off` is required, optional or too strict. The code supports either answer without a change to the tools. A company that wants to pay while using a listing with prompts off does it through Claude, the website or its owner contacting us, which is for the business to decide.

A test (`test/billing-math.test.ts`, "with upgrade prompts off") proves the refusal text contains none of: upgrade, bigger plan, payment, buy, price, checkout.

## 8. What is not covered

- No submission was made to any directory.
- No lawyer has read the two drafts.
- Stripe live mode, tax, invoices, refunds and the customer portal are out of scope for this step.
- The plan limits (500 / 10,000 / 100,000 calls; 20 / 300 / 3,000 heavy) are estimates from the work each plan is meant to cover, not measured against real customers or real cost.
