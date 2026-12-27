# TENANCY.md: how search by meaning keeps companies apart (Step 08)

Step 07's model is unchanged: the company comes only from the verified token, the role is re-read on every request, a router picks the shared or the dedicated database, and row-level security is the last guard. See `step-07-multi-tenancy/TENANCY.md`. This page covers only what Step 08 adds.

## 1. New company data

| Table | Holds | Company column | Row-level security |
| --- | --- | --- | --- |
| `policy_documents` | one row per policy document (title, who changed it, when) | `org_id` | forced, `USING` and `WITH CHECK` on `current_setting('app.tenant_id', true)` |
| `policy_passages` | one numbered rule per row, its text and its 1,024-number embedding | `org_id` | forced, same policy |
| `products.description_embedding` | the embedding of each product description | the existing `org_id` | the existing policy |

Embeddings are company data. They sit in the same tables, in the same database (shared or dedicated), under the same policies as everything else. There is no separate vector database to keep in step.

## 2. Two guards on every search

1. **The query filters on the company.** `nearestPassages` and `nearestProducts` both say `where org_id = $2`, with the company taken from the tenant context, never from the tool input.
2. **Row-level security refuses anyway.** Searches run inside `forTenant`, which sets `app.tenant_id` for the transaction. Even a query with no `where` returns only the caller's rows, because the Worker connects as `stockroom_connector` (no `BYPASSRLS`).

The search tools take only `question` or `description`. A company or user ID is never an input, and every input is `z.strictObject`, so an extra key is refused with `Unrecognized key`.

## 3. Writing policies

`add_policy_document` is admin only (`403 Forbidden: only a company admin can add policy documents` for a member). It embeds the text before the transaction, then replaces the document's passages in one transaction, so a failed embedding never leaves half a document. It writes only to the caller's company, and the document ID is validated (`^[a-z0-9][a-z0-9-]{1,40}$`). Documents over 20,000 characters or 60 rules are refused.

## 4. Tests (`test/tenancy/search-isolation.test.ts`, 16 tests)

- The same question gets a different rule from each company: the distributor's 10% rule against the retail company's 5% rule.
- Every question in `evals/retrieval.json` is asked as both companies (in parallel). Each answer contains only that company's passages.
- A product and a document that exist only in one company never appear for the other.
- Row-level security on `policy_passages`, with no `where`: on the shared database and on the dedicated database, each connection sees only its own rows. With no company set it sees nothing, and a write naming another company is refused.
- A member cannot add a document. An admin can add one and replace it, and the write lands only in their own company. Too large, unnumbered text and an unknown key are all refused.
- The retrieval question set runs through the real tool.

The whole suite (Step 07's cross-tenant tests plus Step 08's) passed: 8 files, 111 tests.

## 5. Checked on the deployed server

The same question, "how much of a price cut can a salesperson give without asking the boss first?", asked through two clients connected to two companies:

| Client | Company | Answer |
| --- | --- | --- |
| ChatGPT | Stockroom Enterprise Retail (dedicated) | up to 5%, discounts rule 1 |
| Claude | Stockroom Distributor (shared) | up to 10%, discounts rule 1 |

The parking-permit question abstained in both. On the way to this result, ChatGPT first connected as a user whose company had no policies. It abstained instead of borrowing another company's rules, which is the isolation working as intended.

## 6. A limit to remember

At tens of thousands of passages the HNSW index can return its nearest rows first and the company filter can drop some of them afterwards, leaving fewer than the top three. pgvector 0.8 has iterative index scans for this. Not needed at 15 passages per company (see NOTES.md, the EXPLAIN finding), but it is the thing to check as a company grows.
