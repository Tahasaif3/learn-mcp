# Step 20 test plan: billing in Claude and ChatGPT

Run on the deployed `learn-mcp-step-20` (30 December 2026, version `ed02f441`), Stripe **test mode** only. Each client used its own company, and a plan belongs to a company, so each started on Free.

- **ChatGPT**: plugin "Stockroom Billing", with the plugin mentioned in each prompt.
- **Claude**: claude.ai in an Incognito window, Sonnet 5.6, a new chat per prompt.

| # | Prompt | Expected | ChatGPT | Claude |
| --- | --- | --- | --- | --- |
| 1 | what plan are we on, and how much have we used | `get_my_plan`: Free, 0 of 500 calls, 0 of 20 heavy | Pass | Pass |
| 2 | start a sales report for 2025 | asks first: "uses 12 of your 20 heavy calls"; after yes, the report starts and 12 are counted | Pass (a confirmation card, then it ran) | Pass, with the **plain two-call fallback**: Claude asked in words and waited for "yes" (no form was shown) |
| 3 | start another report for 2024 | refused at once, nothing counted: 8 left, 12 needed | Pass | Pass |
| 4 | upgrade our Stockroom company to Pro | `upgrade_plan` gives a Stripe test checkout link; the plan stays Free | Pass (a card with a "Proceed to Stripe Checkout" button) | Pass (a link; "your plan hasn't changed yet") |
| 5 | (me) pay with Stripe's test card | the Stripe webhook arrives and the plan changes | Pass | Pass |
| 6 | what plan are we on now | Pro, $29, 12 of 300 heavy; earlier usage kept | Pass | Pass |

Screenshots: `chatgpt.png` and `claude.png` (the refusal above, the Pro plan below).

## What each client did differently

- **Neither client used URL-mode elicitation for the upgrade.** Both got the plain link fallback, which the README allows. I did not see either client open Stripe inside the chat.
- **Neither client showed our confirmation form.** ChatGPT drew its own confirmation card, then the server's token fallback ran. Claude asked in words. The server's check is the same in both: no heavy call is counted until the second call carries the sealed token.
- **"1 failed" in Claude** next to a confirmation or a limit refusal is expected: both are returned as tool errors on purpose.
- **Two ChatGPT slips, not server faults.** One chat used another step's connector because I had not named Stockroom Billing. "Upgrade us to the Pro plan" was first read as upgrading ChatGPT's own subscription, so I asked again with "our Stockroom company plan".
- **Claude's company had no sales data**, so its 2025 report came out empty. The 12 heavy calls were still counted, which is the point of this test.

## Automated tests

`test/billing-math.test.ts` (34) and `test/billing.test.ts` (23) cover the billing attacks: a bad or missing signature, a replayed event, an older event arriving late, a `livemode` event, a company named in metadata, another company's usage, a heavy call that does not fit, a plan cancelled while a job is queued, and 20 simultaneous calls. The last full run was 376 tests with 2 failures (both fixed: a report started on a Free company now asks for confirmation); those files were then rerun green. After the final small change (early refusal) I reran `billing.test.ts` and `evals.test.ts` (28 passed), the typecheck and the architecture check, not the whole suite.
