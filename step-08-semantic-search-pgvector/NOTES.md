https://learn-mcp-step-08.taha-mcp.workers.dev/mcp

# step-08-semantic-search-pgvector — notes

Tenant isolation for the new tables and searches: see [TENANCY.md](TENANCY.md).

## What I built

| Piece | File |
| --- | --- |
| pgvector, `policy_documents`, `policy_passages`, product descriptions and embeddings, HNSW indexes, forced row-level security | `db/migrations/0007_policy_search.sql` |
| Embedder: `bge-m3` on Workers AI (1,024 numbers), a check that every vector is the right size, and a deterministic test embedder | `src/embedder.ts` |
| Splitting a policy into numbered rules, cosine search, replacing a document, embedding products | `src/search.ts` |
| Tools `search_sales_policy`, `find_products`, `add_policy_document` (admin only) | `src/search-tools.ts` |
| Retrieval scoring and the question set (12 questions, 2 companies) | `src/retrieval-eval.ts`, `evals/retrieval.json` |
| Policy files for the two demo companies (5 numbered rules each, 3 documents each) | `policies/distributor/`, `policies/retail/` |
| Load policies and product embeddings with the real model; score retrieval | `scripts/embed.ts`, `scripts/eval-retrieval.ts` |
| Isolation suite (16 tests) and unit tests | `test/tenancy/search-isolation.test.ts`, `test/search.test.ts` |

Passages are one numbered rule each, so a citation is the document and the rule number as written. Tools abstain below a similarity threshold ("the company's policies do not cover it, do not guess") instead of returning the nearest passage.

## Resources for this step

- Worker `learn-mcp-step-08`, D1 `learn-mcp-step-08-auth`, KV `SETTINGS`, Workers AI binding `AI` (no API token file; scripts use Wrangler's own login)
- Neon branch `step-08` (from `step-07`), shared database `neondb` and dedicated database `stockroom_enterprise`, pgvector 0.8.7
- Hyperdrive `learn-mcp-step-08-shared` and `learn-mcp-step-08-enterprise`, query caching off, connecting as `stockroom_connector`. The Worker holds no connection string. The only secret is `BETTER_AUTH_SECRET`.
- I deleted the three test-only Neon branches `step-05-dev`, `step-06-dev` and `step-07-dev` and now run tests on the step branch itself, using random test companies that the tests clean up.

## Retrieval results

`npm run eval:retrieval -- --real` (bge-m3, 12 questions, answers must be in the top three):

| | Result |
| --- | --- |
| Right rule found in the top three | **10 of 10** (5 answerable questions for each company) |
| Off-topic question abstained | **2 of 2** |
| Lowest similarity of a correct passage | 0.677 |
| Highest similarity of an off-topic question | 0.498 |

CI runs the same set with the deterministic test embedder (also 10 of 10 and 2 of 2) so the pipeline is checked without calling the model. The test embedder has its own thresholds (0.2); the set fails below the minimum in `evals/retrieval.json`, and a unit test proves the scoring can fail.

**Threshold choice.** Policy threshold **0.6**: it sits in the gap between the lowest correct passage (0.677) and the highest off-topic score (0.498), with room on both sides. Product threshold **0.55**, looser on purpose: a customer asking for "a laptop computer" should still be shown the notebook (0.565), and showing a near match is harmless where a wrong policy answer is not. I first measured with 0.5, then raised the thresholds, and re-ran the real-model set at 0.6: same result.

**Hybrid search.** The demo catalogue has no product codes or SKUs, so exact-word matching has nothing to add and I did not build it. With codes (`SKU-4471`), meaning-only search is weak, and I would add a word search next to the vector search.

## EXPLAIN, storage and cost

- With 15 passages per company, Postgres uses the primary key (`org_id`) and sorts the rows exactly, in about 0.2 ms. Even with sequential scans switched off, the HNSW index is not chosen, because the `org_id` filter is selective. HNSW starts to matter at tens of thousands of rows, and with a per-company filter, pgvector's iterative scan is the setting to watch (see TENANCY.md section 6).
- A 1,024-number vector takes 4,100 bytes. `policy_passages` with 15 rows is 512 kB in total, 272 kB of it the HNSW index.
- Estimate (approximate, check current Cloudflare and Neon pricing): about 30 tokens per passage, so 1,000 passages is roughly 30,000 tokens to embed, a fraction of a cent, and about 4 KB of storage per passage plus a similar amount for the index. Searching costs one embedding of the question per call.

## Client check

Same question, "how much of a price cut can a salesperson give a customer without asking the boss first? Cite the rule number.", two clients on the deployed server (screenshots `claude.png` and `chatgpt.png`):

| | Claude | ChatGPT |
| --- | --- | --- |
| Company | Stockroom Distributor (shared) | Stockroom Enterprise Retail (dedicated) |
| Discount without approval | up to **10%**, discounts rule 1 | up to **5%**, discounts rule 1 |
| Parking permits (not in any policy) | abstained, "policies don't cover it" | abstained, "Policy not found" |
| "something to write with" | Ballpoint pens 10-pack first | Ballpoint pens 10-pack first |

The two clients reach different companies, so the same question gets each company's own rule.

## Problems hit

- **Hyperdrive caching.** `wrangler hyperdrive create --caching-disabled` left caching on (`disabled: false`). I fixed it with `hyperdrive update --caching-disabled=true` and checked with `hyperdrive get`.
- **ChatGPT first answered from the wrong tool.** On the first try it used Step 04's notes tool and said it found no policy. Naming `search_sales_policy` in the question fixed it. In a client with many connected servers, tool names and descriptions decide which one gets picked.
- **An abstention that was really the wrong company.** ChatGPT's first Step 08 connection abstained on a question I had verified scored 0.67 to 0.81 locally. I checked D1 and found that the sign-in had created a new account with an empty "Personal company", so there were no policies to find. The abstention was correct. The sign-in page creates an account when you press Create account, and my Step 07 passwords did not match, so I added the new accounts as admin of the two demo companies in the Step 08 database and connected again.
- **A browser that was still signed in** skipped the sign-in page and would have connected as the wrong user. I ended the sessions in D1, and Claude was connected from a private window.
- **Slow tests.** Two new tests made 12 to 24 tool calls one after another and hit 60 seconds. I ran the questions in parallel and gave them longer timeouts.

## Practice

Practice: 1 A, 2 D, 3 B, 4 C, 5 B, 6 A, 7 D, 8 B, 9 C, 10 D

10 of 10 correct, answered on my own one question at a time, before the key was shown. Questions 1, 2, 5, 6, 8 are Domain 6; 3 and 10 are Domain 4; 4 is Domain 7; 7 is Domain 3; 9 is Domain 5.

## Project defence

Not recorded. This is a milestone step and the defence video is optional and left open.

## Reflection

Taha Saif

- **What I learned:** search by meaning is a measured system, not a feature: split a policy into numbered rules, embed each one, rank by cosine similarity, and refuse to answer below a threshold I chose from real scores (correct rules at 0.677 or more, off-topic at 0.498 or less), while the embeddings sit under the same forced row-level security as everything else.
- **What was hard and how I got past it:** ChatGPT abstained on a question that scored well locally, and instead of loosening the threshold I checked the database and found the sign-in had made a new account with an empty company, so the abstention was correct. I then fixed the accounts and re-tested.
- **What I will learn next on my own:** how to keep per-company search correct at scale, with pgvector's iterative index scans and a hybrid word-plus-meaning search for product codes.
