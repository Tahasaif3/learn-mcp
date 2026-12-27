# TENANCY.md: how per-user state keeps people and companies apart (Step 11)

Steps 07 to 10 are unchanged: the company comes only from the verified token, the role is re-read on every request, a router picks the shared or the dedicated database, and row-level security is the last guard. This page covers only what Step 11 adds.

## 1. The object's name is built from the verified caller

Each user's `UserState` object is named `org:<orgId>:user:<userId>` by the Step 07 `tenantObjectName` helper, from the company and user in the verified token. No tool, resource or skill takes a company, a user or an object name as input (`add_to_draft`, `view_draft`, `clear_draft` and `submit_draft` have no such field, and every input is a strict object, so an extra key is refused). A test checks the draft tools' input schemas for such names.

The name has the company first, so the same person in two companies gets two objects, and a name part that could blur two names (a `:` or an empty part) is refused by the helper.

## 2. What the object holds

Only ids and quantities of a draft, and the times of the user's recent write calls. It never holds company data (names, prices, totals): `view_draft` looks those up in Neon, inside the caller's tenant transaction, under forced row-level security. A draft that names another company's customer or product is refused with `Not found.` when it is added, and again when it is submitted, so an id placed in a draft cannot read or write another company's rows. `submit_draft` saves through the same `placeOrder` function as `create_order`, with the same `org_id` checks.

## 3. Access to the object

The object is reachable only from the Worker, through a binding, and only after the request has a verified token and the role has been re-read from the database. If a user is removed from a company, the next request fails before the object is reached. The draft stays in storage until the alarm clears it after 24 hours, but nobody can read it in the meantime: the only route to it is a request signed in as that user in that company.

## 4. Tests (`test/user-state.test.ts`, 21 tests)

- the names differ for the same user id in different companies, and an unsafe name part is refused;
- a draft made by one user is invisible to, and cannot be cleared by, another user of the same company;
- the same user id in two companies (a member of both) sees a draft only in the company where it was made, and company B sees none of it;
- another company's id (or an id that exists nowhere) is refused with `Not found.`, and nothing reaches the draft;
- one user hitting the limit does not slow another user, nor the same user in another company;
- 30 simultaneous write calls through the real endpoint let exactly 20 pass, and 60 simultaneous calls on the object itself let exactly 20 pass;
- every kind of write tool (draft, order, settings, playbook) is refused once the limit is reached, while reads still work;
- the draft survives a failed save, two simultaneous submits save one order, and the alarm clears a stale draft but not a fresh one.

The earlier suites still pass: the whole suite is 11 files and 170 tests.

## 5. Checked on the deployed server

| Client | Company | What I saw |
| --- | --- | --- |
| ChatGPT | Stockroom Enterprise Retail (dedicated) | a draft over two messages, order 204 saved, then the limit refused calls after 20 writes |
| Claude | Stockroom Distributor (shared) | a draft kept across chats, order 205 saved, then 19 clears passed and 6 were refused (20 writes in the minute) |

Neither company saw the other's draft or order.

## 6. Limits to remember

The rate limit is per user, not per company, so ten users in one company can each make 20 writes a minute. A company-wide cap would need an object named for the company alone (`tenantObjectName(ctx, "company")`). Also, the draft lives for 24 hours after its last change and is not part of the Neon backup, so it is not a place for anything that must not be lost.
