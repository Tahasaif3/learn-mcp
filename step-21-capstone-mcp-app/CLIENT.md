# CLIENT.md: validating Stockroom Inventory with a client

**Name: Taha Saif, 31 December 2026.** My classmate accepted the five acceptance tests as written. My classmate reported all five tests as passed. The interview and demo notes are my summary, confirmed by me, not the client's exact words.

## 1. The client

**Name:** Syed Shurem. **Team size:** 1 person.

Role played: a small building-materials distributor selling cement, steel, paint, fasteners and tools. It matches the demo company `Stockroom Distributor (shared)`.

## 2. Discovery interview (30 minutes)

**Date:** 31 December 2026. Confirmed by Taha Saif.

**How stock is tracked today**

- Manually.
- Available quantities are checked when needed.
- Updating and watching stock takes manual effort.

**Where it hurts**

- Accurate stock counts are difficult to keep.
- Inventory may not be updated after a sale.
- Low-stock products are hard to spot quickly.
- There is no convenient central view of the inventory.

**Purchase approval**

- Purchases are reviewed before ordering.
- Approval is required before a purchase order is final.
- Syed approves the purchases himself.

## 3. Proposal (one page)

**In scope:** stock levels and movements, low-stock and reorder suggestions, suppliers, purchase orders with a manager's approval above a limit, delivery confirmation, four screens in Claude and ChatGPT, separate data for each company.

**Out of scope:** CSV import, sending orders to suppliers' own systems, partial deliveries, several warehouses, accounting, company single sign-on, a reorder form screen.

## 4. Price

Proposed: **$29 a month** (Pro: 10,000 calls, 300 submits or approvals), with a free tier of 500 calls to try it. Costs are estimates from public price pages: a shared Cloudflare base of about $5 a month, cents of usage for a small company, a shared Neon database and about $1.14 of Stripe fees per $29 payment. The working is in `NOTES.md` section 8. I presented the $29 monthly price to him, and he said he would pay it for real use.

## 5. Live demo and their feedback

**Date:** 31 December 2026. Confirmed by Taha Saif.

- I demonstrated the inventory dashboard.
- I presented the proposed price of $29 a month. He said he would pay it for real use.
- He was impressed with the approval workflow.
- I changed nothing as a result of his feedback.

## 6. Five acceptance tests, in the client's words

| # | The client's test, in their words | After they tried it: passed or failed | Notes |
| --- | --- | --- | --- |
| 1 | How many bags of Portland cement do we have, and do we need more? | passed | Reported to me by my classmate, 31 December 2026 |
| 2 | What should we reorder this week? | passed | Reported to me by my classmate, 31 December 2026 |
| 3 | What is our stock worth? | passed | Reported to me by my classmate, 31 December 2026 |
| 4 | Which purchase orders are waiting for a manager, and which have been sent? | passed | Reported to me by my classmate, 31 December 2026 |
| 5 | Above what order total does a manager have to approve? | passed | Reported to me by my classmate, 31 December 2026 |
