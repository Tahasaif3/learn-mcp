# CLIENT.md: validating Stockroom Inventory with a client

**Prepared by Claude for Taha Saif, 31 December 2026.** The business description, proposal, price and test wording below are drafts. The interview, the demo feedback and the pass or fail marks are blank until they happen.

## 1. The client

The role to be played (not yet confirmed with the classmate): a small building-materials distributor selling cement, steel, paint, fasteners and tools, with a manager and a few stockroom staff. It matches the demo company `Stockroom Distributor (shared)`.

*(Classmate's name and team size: to fill in.)*

## 2. Discovery interview (30 minutes)

*(How they track stock today. Where it hurts. What a late or wrong order costs them. Who approves purchases now. Date of the interview.)*

## 3. Proposal (one page)

**In scope:** stock levels and movements, low-stock and reorder suggestions, suppliers, purchase orders with a manager's approval above a limit, delivery confirmation, four screens in Claude and ChatGPT, separate data for each company.

**Out of scope:** CSV import, sending orders to suppliers' own systems, partial deliveries, several warehouses, accounting, company single sign-on, a reorder form screen.

## 4. Price

To propose: **$29 a month** (Pro: 10,000 calls, 300 submits or approvals), with a free tier of 500 calls to try it. Costs are estimates from public price pages: a shared Cloudflare base of about $5 a month, cents of usage for a small company, a shared Neon database and about $1.14 of Stripe fees per $29 payment. The working is in `NOTES.md` section 8. Not yet put to the client.

## 5. Live demo and their feedback

*(Date, what I showed, what they said, what I changed or decided not to change.)*

## 6. Five acceptance tests, in the client's words

| # | The client's test, in their words | After they tried it: passed or failed | Notes |
| --- | --- | --- | --- |
| 1 | How many bags of Portland cement do we have, and do we need more? (drafted, not the client's words yet) | | |
| 2 | What should we reorder this week? (drafted, not the client's words yet) | | |
| 3 | What is our stock worth? (drafted, not the client's words yet) | | |
| 4 | Which purchase orders are waiting for a manager, and which have been sent? (drafted, not the client's words yet) | | |
| 5 | Above what order total does a manager have to approve? (drafted, not the client's words yet) | | |
