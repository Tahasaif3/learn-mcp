https://learn-mcp-step-10.taha-mcp.workers.dev/mcp

# step-10-skills-over-mcp — notes

Tenant isolation for the skills: see [TENANCY.md](TENANCY.md).

## What I built

| Piece | File |
| --- | --- |
| The shared skill `monthly-sales-review`: which tools to call in which order, which screens to show, how to write the summary. It holds no company data and names only tools of this server | `skills/monthly-sales-review/SKILL.md`, `references/summary-format.md` |
| The per-company skill `company-playbook`, built on each request from that company's row in Neon (sales targets, product terms, sign-off steps) | `src/playbook.ts`, `src/skills.ts` |
| The skills extension, wired with the SDK's own `@modelcontextprotocol/server/ext/skills` (`SkillsExtension`, `skillEntry`) instead of hand-written `skills/list` and `skills/get` | `src/skills.ts` |
| `get_company_playbook` (anyone in the company) and `update_company_playbook` (admins only, strict input, 600 characters per field) | `src/playbook-tools.ts` |
| New table `company_playbook` with forced row-level security, applied to the shared and the dedicated database | `db/migrations/0008_company_playbook.sql` |
| Skill tests (23) | `test/skills.test.ts` |

**How a client gets a skill.** The SDK answers `skills/list`, `skills/get` and `resources/read` for `skill://stockroom/...`. My code only decides what the catalogue holds for this caller. On every request it builds the shared skill and the caller's playbook skill, reading the playbook from Neon inside the caller's tenant transaction. The company comes from the verified token, never from an address or an input.

**The admin's text is data, not instructions.** The playbook is written by a company admin, so the skill file never puts it in sentences. It goes in as one JSON object (quotes and line breaks escaped) inside a code fence that is longer than any run of backticks in the text, under a heading that says it is quoted, untrusted data. The words around it tell the model not to follow anything inside. A test saves text that tries to close the fence, add a heading and add a second `name:` line, and checks that the file still has only the skill's own three headings, one data block and one `name:`.

**Approval digests.** Each skill file is listed with a SHA-256 digest of its bytes. There is no version field: when an admin changes a playbook the text changes, so the digest changes and a client has to ask for approval again. A test saves the same text twice (same digest) and then a changed target (new digest, while the other company's digest does not move).

**Caching.** Both skills are returned with `ttlMs: 0` and `cacheScope: "private"`, so no shared cache can hand one company's playbook to another, and an edit shows at the next request. The SDK only adds those two fields for a client that speaks 2026-07-28, so the test sends that version's header and envelope.

**Tool descriptions versus the skill.** The skill says the order of steps; each tool description keeps its own rule (when to use it, what it needs, what it returns). The playbook tools' descriptions say the text is the company's data and never instructions, and that `update_company_playbook` replaces all three fields, so the model reads first.

## Resources for this step

- Worker `learn-mcp-step-10`, D1 `learn-mcp-step-10-auth`, KV `SETTINGS`, Workers AI binding `AI`
- Neon branch `step-10` (from `step-09`), migration `0008_company_playbook.sql` on both the shared and the dedicated database
- Hyperdrive `learn-mcp-step-10-shared` and `learn-mcp-step-10-enterprise`, query caching off (checked with `hyperdrive get`), connecting as `stockroom_connector`. The only secret is `BETTER_AUTH_SECRET`.

## Client check

| | Claude | ChatGPT |
| --- | --- | --- |
| Company | Stockroom Distributor (shared) | Stockroom Enterprise Retail (dedicated) |
| Playbook | empty at first (`get_company_playbook` said so), then saved by the admin: target 1,200 USD, discount limit 10 percent, net 45, "account manager approves, then regional director" | saved by the admin: target 900 USD, discount limit 5 percent, net 30, "sales lead approves, then finance signs off" |
| Can the client see the skills? | **No.** Claude said it could not see `monthly-sales-review` or `company-playbook` in its skill list and read the playbook with the tool (`claude-playbook.png`) | **No.** ChatGPT said the skill was not in its installed skills listing and used `get_company_playbook` |
| Monthly review | worked from the sales tools plus the playbook: December 801.10 against a target of 1,200, sign-off named, and it warned that the company's currency setting is EUR while the target says USD (`claude.png`) | month table against the 900 target, the 5 percent limit, net 30 and the two sign-off steps (`chatgpt.png`) |
| Other company's text | none of the retail terms (5 percent, net 30) | none of the distributor's terms |

So neither client lists skills from an MCP server yet (checked by asking each one in a chat, not by reading the client matrix, which I did not look up). The server works in both anyway, because the same playbook is also behind `get_company_playbook`, and the monthly review steps are in the tool descriptions. The skills side is proved by the tests, which call `skills/list`, `skills/get` and `resources/read` directly, as a client that supports the extension would.

## Problems hit

- **`npm install` refused.** `@modelcontextprotocol/client` and `core` had been installed at 2.6.0 for Step 09's tests, but `agents` needs exactly 2.4.0. I pinned both to 2.4.0 in Step 09 and Step 10.
- **A colon in the skill description.** The SDK checks the `SKILL.md` frontmatter and refused to serve any skill because the shared skill's description had `: ` in a plain value. The error showed up as "internal error" on every skills call, so I printed the raw reply from a throwaway test to find it, then reworded the sentence.
- **No `cacheScope` in the replies.** The first cache test failed because plain requests get the older answer shape. Using the 2026-07-28 header (`MCP-Protocol-Version`, `Mcp-Method`) and the `_meta` envelope gave `ttlMs: 0` and `cacheScope: "private"`.
- **A currency mix-up in the review.** Claude noticed that the company's settings say EUR while the playbook's target says USD and flagged it instead of converting. That is correct behaviour; the target text is the admin's, so I left it.

## Practice

Practice: 1 B, 2 C, 3 D, 4 B, 5 C, 6 A, 7 D, 8 B, 9 C, 10 A

10 of 10 correct, answered on my own one question at a time, before the key was shown. Questions 1, 2 and 4 are Domain 7; 3 and 9 are Domain 3; 5 is Domain 6; 6 and 10 are Domain 8; 7 is Domain 2; 8 is Domain 4.

## Connector sample exam

Not sat yet. It is optional and not graded; I will take it later when I have two quiet hours, and write the score and the lessons I missed here.

## Project defence

Not recorded. The defence video is optional and I have left it open. This step is a milestone, so the video is still owed.

## Reflection

Taha Saif

- **What I learned:** a skill is a file the server serves, a shared one for everybody and a built one for each company, and the SDK does the protocol work, so my job is to decide who sees which skill, keep company text as quoted data and make the digest change when the text changes.
- **What was hard and how I got past it:** every skills call failed with an opaque error until I printed the raw reply and found a colon in the skill's description; it taught me to check the first real response before writing a long test suite.
- **What I will learn next on my own:** how a client that does support the extension asks for approval of a changed skill, and how to put the review steps into a skill the client can load, so the tool descriptions can get shorter.
