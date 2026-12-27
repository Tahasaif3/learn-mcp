# TENANCY.md: how skills keep companies apart (Step 10)

Steps 07 to 09 are unchanged: the company comes only from the verified token, the role is re-read on every request, a router picks the shared or the dedicated database, and row-level security is the last guard. This page covers only what Step 10 adds.

## 1. The shared skill holds no company data

`monthly-sales-review` is the same two files for everyone. A test checks that they are served exactly as written to company A and to company B, that neither file contains a company id or any playbook text, and that every tool named in them (written in backticks) is a tool this server really has. It uses only company-scoped tools, so it can read nothing the caller could not already read.

## 2. Each company's playbook is its own

`company-playbook` is built on each request:

| What | How the company is fixed |
| --- | --- |
| Which skills are listed | the same two for everyone; the playbook entry is built for the caller's company from the token |
| The playbook text | read from `company_playbook` inside the caller's tenant transaction, on the shared or the dedicated database, with forced row-level security |
| The address `skill://stockroom/company-playbook/SKILL.md` | the same for every company, so there is no company id in it that a caller could change |
| Any other address (another company's id in the path, `..`, an unknown file or skill) | `skills/get` and `resources/read` refuse it, and the error does not repeat any playbook text |

No tool, skill address or resource takes a company or user id as input. `update_company_playbook` and `get_company_playbook` take no company either, and `update_company_playbook` is a strict object, so an extra `company_id` is refused.

## 3. Cache scope

Every list and get result is returned with `cacheScope: "private"` and `ttlMs: 0` (checked for company A, company B and a member of A, as a 2026-07-28 client sees it). Nothing a company wrote is ever marked public, and an edit shows at the next request.

## 4. The admin's text can't become instructions

The playbook is the one place where a person writes text that a model will read. It is stored as plain data (600 characters a field, no control characters), and the skill shows it only as a JSON string in a code fence it cannot close, under a heading that says it is untrusted. Only an admin can write it (a member gets `403 Forbidden`, and nothing changes). A test saves text with a fence, a heading and a fake frontmatter block, and checks that the skill still has only its own headings, one data block and one `name:`.

## 5. Tests (`test/skills.test.ts`, 23 tests)

Company A is on the shared database, company B on its own dedicated one. Each saves a playbook with its own words (ALPHA, BETA). Then:

- A's `skills/get` and `resources/read` show ALPHA and never BETA, and B's show BETA and never ALPHA;
- a plain member of A reads A's playbook and never B's, and cannot change it;
- guessed addresses naming B's id, a `..` path or an unknown skill are refused for A;
- A's file digest changes when A's text changes, and B's does not move;
- the table, queried with no `where` clause on the connector role, returns only the caller's row on each database; a write naming another company is refused by row-level security, and with no company set it returns nothing;
- the skill list, the digests and the descriptions are the same shape for everyone, and the description is fixed text, never the admin's words.

The earlier suites still pass: the whole suite is 10 files and 149 tests.

## 6. Checked on the deployed server

| Client | Company | What I saw |
| --- | --- | --- |
| ChatGPT | Stockroom Enterprise Retail (dedicated) | its own playbook (900 USD, 5 percent, net 30) and a review using it |
| Claude | Stockroom Distributor (shared) | its own playbook (1,200 USD, 10 percent, net 45) and a review using it, with none of the retail terms |

Neither client showed the skills in its skill list (see NOTES.md), so these checks went through `get_company_playbook`, which reads the same row under the same guards.

## 7. A limit to remember

A client that approves a skill file trusts its digest. The digest changes whenever the playbook changes, so approval is asked again, but a person who approves a changed playbook without reading it has approved whatever the admin wrote. The quoting keeps that text from acting as instructions in the skill, but it does not make an untrue playbook true.
