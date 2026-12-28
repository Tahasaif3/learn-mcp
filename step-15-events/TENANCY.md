# Step 15: tenant isolation for events

An event says that something happened in one company's business, so the main risk is an event, a cursor or a subscription reaching someone in another company, or someone who has left. These are the rules the events layer follows, and the tests that prove them (`test/events.test.ts`).

## One outbox, one company's rows

Every event is a row in `event_outbox` with the company's `org_id`, written in the transaction that saved the order, through the Step 07 tenant router. The table has `enable` and `force row level security`, with a policy on `current_setting('app.tenant_id', true)` for reading and writing. The connector role can insert rows and set `published_at` (a column grant), and can do nothing else: it cannot edit what an event says and it cannot delete one.

- Another company's rows cannot be read, and a row for another company cannot be inserted: test "keeps the outbox itself under row-level security".
- Test "gives the connector no way to change or delete an event".

## What a request may say

`events/poll` and `list_recent_events` take an event name, arguments (`min_total`), a cursor, a limit and an age. They never take a company or a user. The company is the verified token's. A request that names a company anyway (`orgId`, `org_id`) is ignored: test "never delivers one company's events to another, by poll or by the fallback tool, whatever the request says". A tool that is given an extra field is refused (`list_recent_events` is a strict object).

## Cursors

A cursor is the company's own event number (`v1.<number>`), so it carries no company and no secret. A cursor from another company is only a number: used in the wrong company it reads that company's own events after that number, and nothing of the first company is reachable through it (test: `v1.999999` returns nothing). A text that is not one of our cursors is refused as invalid params, not guessed at.

## No holes, so no event is skipped

A poll reads only up to just before the oldest row that is not published yet. Event numbers are given out one at a time per company (under the same lock that numbers orders, held until commit), so numbers appear and commit in order. If a row is stuck, later rows wait behind it instead of being delivered first and then lost to the cursor (test: "never skips an event"). A row still unpublished after 20 seconds makes the next poll send the relay message again.

## The relay runs with no person behind it

The queue consumer that publishes events acts under the company named in the message's tenant envelope and nothing else, and it can only set `published_at`. It has no user to check: publishing grants nothing. Who may READ an event is decided again on every poll and every tool call, by the verified token and a fresh membership lookup (test "only publishes the company named in its message": publishing one company's events leaves another company's rows alone). A message that is not a relay message is dropped, not retried for ever (test "drops a message that is not a relay message").

## Authority at delivery time

The Events spec asks a server to check permission when a subscription starts, and again at delivery, and to end the subscription if access is revoked. A poll is stateless, so every poll is its own delivery: the token is verified and the person's membership is read from the sign-in database each time. A person who has left the company gets `403` on the next poll and receives no event (test "stops delivering to a person who has left the company"). Nothing else needs ending: the server keeps no subscription for that person.

## Per-user state

The one thing stored per user is a read position for `list_recent_events` (`only_new`): a single number in that user's `UserState` Durable Object, named from the verified company and user (`org:<orgId>:user:<userId>`). It only moves forward. Two members of one company each have their own position (test "keeps a read position for each user"). It holds no event data, only an event number of the user's own company.

## What an event carries

- The payload has ids, a total, the order date and the customer's **name**, and no email, city or other personal data (test checks the exact keys). Customers' names are business data the same member could read with `list_orders`.
- The tenant envelope (company, user, request id) is stored with each event and on the relay message. The delivered event shows only the request id, in `_meta`, not the user id.
- A payload is data, not an instruction. `list_recent_events` writes its own fixed "what next" sentence and never copies free text from an event into it. The customer name is shown quoted.

## Limits

- Poll is the only delivery mode. Push needs a held-open connection, and webhook needs the server to call a URL the client gives it; a stateless Worker does not hold a connection, and a webhook adds a way for a client to make the server call an address of its choosing (an SSRF risk). I did not build it. If it were built it would have to accept only `https`, refuse private and local addresses, and not follow redirects, checked by the server itself.
- A removal in the instant between the membership check and the read of the events is not caught by that one poll; it takes effect on the next.
- Events are kept for good, one row each. A company with very many orders would need a retention rule; I did not add one.
