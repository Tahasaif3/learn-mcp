https://learn-mcp-step-11.taha-mcp.workers.dev/mcp

# step-11-durable-objects — notes

Tenant isolation for the per-user state: see [TENANCY.md](TENANCY.md).

## What I built

| Piece | File |
| --- | --- |
| `UserState`, a Durable Object with its own storage: the draft order, a log of recent write calls for the rate limit, and an alarm | `src/user-state.ts` |
| `userStateFor`: finds the caller's own object by the name `org:<orgId>:user:<userId>` (the Step 07 `tenantObjectName`), and `limitWriteTools`, which puts the rate limit in front of every write tool | `src/user-state-client.ts` |
| `add_to_draft`, `view_draft`, `clear_draft`, `submit_draft` | `src/draft-tools.ts` |
| The order-saving code, taken out of `create_order` so `submit_draft` saves through exactly the same checks | `src/orders.ts` |
| Binding `USER_STATE` and the migration `v1` (`new_sqlite_classes`), and the class exported from the Worker's main module | `wrangler.jsonc`, `src/index.ts` |
| Tests (21 new) | `test/user-state.test.ts` |

**The draft.** The model builds an order over several calls: `add_to_draft` sets the customer and date and adds lines (the same product twice becomes one line, at most 50 lines). `view_draft` looks the ids up in Neon to show names, prices, the total and what is still missing. `submit_draft` saves the order and only then deletes the draft. While it saves, the object locks the draft, so a second submit at the same moment is refused and only one order is created (tested with three simultaneous submits). If saving fails (for example a product was deleted in between), the draft is kept and unlocked so it can be fixed.

**The rate limit.** At most 20 write calls per user in any rolling minute. The object keeps the times of the last calls and counts a new one only if fewer than 20 are younger than a minute; because an object handles one call at a time, 60 simultaneous calls let exactly 20 through (tested in the object and through the real `/mcp` endpoint). The refusal says what happened, how long to wait and that reads still work: "Rate limit reached: at most 20 write calls per minute for each user. Wait 31 second(s) and try again…". `limitWriteTools` wraps `registerTool` once in `index.ts`, so every tool that does not say `readOnlyHint: true` is limited, including `create_order`, the settings and playbook tools and the draft tools, and a tool added later cannot forget it.

**The alarm.** Each change to the draft sets an alarm for 24 hours later. When it fires it deletes a draft that nobody touched, drops old call times, and sets no new alarm if nothing is left, so a quiet object costs nothing and sleeps. A test rewinds the draft's time by a day and runs the alarm, and checks that a fresh draft survives.

**Why not Workers KV or Neon.** KV can be a minute out of date, so two calls at the same moment could both pass a KV count; Neon would add a row and a lock for a counter that matters for a minute. The object is small, strongly consistent and next to the Worker. The `/mcp` handler stays stateless: the object holds application state behind the verified user, not an MCP session.

## Resources for this step

- Worker `learn-mcp-step-11`, D1 `learn-mcp-step-11-auth`, KV `SETTINGS`, Workers AI binding `AI`
- Durable Object class `UserState` (binding `USER_STATE`, SQLite storage). It appears in the Cloudflare dashboard under Workers & Pages, then Durable Objects, and one object is created per user on first use.
- **Shared with Step 10, on purpose:** Step 11 reuses Step 10's two Hyperdrive configs and so its Neon branch `step-10`. The free plan allows 10 Hyperdrive configs and I already had 9; Step 11 needs no new table, so there is no migration. The orders made while testing (205 and 204, below) are in that branch's data. A later step that needs a migration will have to get its own configs first (or the paid plan).
- The only secret is `BETTER_AUTH_SECRET`.

## Client check

| | Claude | ChatGPT |
| --- | --- | --- |
| Company | Stockroom Distributor (shared) | Stockroom Enterprise Retail (dedicated) |
| Draft over several messages | a draft from an earlier chat was still there in the new chat; Claude saw it with `view_draft` and did not add the lines twice, showing customer 1, 2 pens and 1 rice, total 14.40 (`claude-draft.png`) | started a draft for Enterprise Only Ltd in one message and added a second product in the next: pens and rice, total 34.40 |
| Submit | order 205 saved, `view_draft` then said there is no draft | order 204 saved, `view_draft` then showed no draft |
| 25 `clear_draft` calls | **19 passed and 6 were refused** from the 20th write call on: the submit plus 19 clears is exactly 20 (`claude.png`) | the 25-call batch did not return its results (ChatGPT said so, and did not invent numbers); a second batch of 10 was refused with the message "Wait 19 second(s)…" (`chatgpt.png`) |

Claude's count shows the limit is exact: a clear with nothing to delete still counts as a write. Reads were not limited.

## Problems hit

- **No room for two more Hyperdrive configs.** The account had 9 of 10. I asked, and chose to reuse Step 10's configs for now (see above) instead of deleting a live step's config or paying.
- **My new tests timed out at 60 seconds.** Each call takes a few seconds against Neon, and one test made 20 calls one after another. Running them at the same moment fixed it, and also tests the real case.
- **A draft survived a whole chat.** I was surprised that Claude's new chat found a draft from an earlier one. That is the point of the object (the state belongs to the user, not to the chat), and it means a model should call `view_draft` before adding.
- **`npm install` needed `@modelcontextprotocol/client` and `core` at exactly 2.4.0**, as in Steps 09 and 10.

## Practice

Practice: 1 A, 2 D, 3 B, 4 C, 5 B, 6 D, 7 A, 8 B, 9 C, 10 C

10 of 10 correct, answered on my own one question at a time, before the key was shown. Questions 1, 3 and 4 are Domain 1; 5 and 6 are Domain 2; 7 and 9 are Domain 3; 8 and 10 are Domain 4; 2 is Domain 7.

**A gap question 6 showed in my own code.** `submit_draft` locks the draft while it saves and clears it only after the order is saved, which stops two simultaneous submits and keeps the draft when saving fails. But if the Worker dies after the order is saved and before the draft is cleared, the lock runs out after 60 seconds and a retry would save a second order, because the order carries no id that says which draft it came from. The key's answer is to store a draft or request id with the order and make the submit idempotent. I have not done that: it needs a new column on `orders`, so a migration, and this step shares Step 10's Neon branch. It is the first thing to fix once Step 11 has its own database branch.

## Reflection

Taha Saif

- **What I learned:** a Durable Object gives each user a small store that is always up to date, named from the verified company and user, so a draft order survives between messages and a rate limit counts exactly even for simultaneous calls, while the `/mcp` handler stays stateless.
- **What was hard and how I got past it:** I did not want any write tool to skip the limit, so instead of adding a check to each tool I wrapped `registerTool` once, treated any tool that is not marked read-only as a write, and tested the wrapper with a fake server; running 30 calls at once through the real endpoint proved it let exactly 20 through.
- **What I will learn next on my own:** how to run the same limit across tools for a whole company (a company-named object), and how an alarm can send a reminder about an old draft instead of just deleting it.
