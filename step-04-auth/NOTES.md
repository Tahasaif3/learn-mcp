https://learn-mcp-step-04.taha-mcp.workers.dev/mcp

# Step 04 notes: Sign-in with Better Auth and D1

## What this is

The notes server from Step 03, now behind OAuth sign-in. Every user belongs to a company with a role, and sees only their own notes. A first sign-in creates a personal company, where that user is its admin.

- **Tools:** `list_notes`, `get_note`, `create_note`, `delete_note`, and the admin-only `list_company_members`.
- **Notes:** still in Workers KV, with keys `org:<orgId>:user:<userId>:note:<noteId>`.
- **Sign-in data:** D1 (`learn-mcp-step-04-auth`). Sign-in is email and password.

Sign-up is open and email addresses are not verified, so use only fake data.

## How a connection works

1. The client calls `/mcp` without a token and gets a 401 that names the protected resource metadata.
2. It reads that document, then the authorization server's metadata.
3. It identifies itself with a Client ID Metadata Document, or registers dynamically if it is an older client.
4. The person signs in on `/login`, picks a company if they have more than one, and allows access on `/consent`.
5. The client gets a token that is only valid for this server and carries the company (`org_id`).
6. On every call the server verifies the token, then reads the person's current role from D1.

## Tenant isolation

| What | Where the company comes from | What stops another's data | Test |
| --- | --- | --- | --- |
| Note tools and `note://{id}` | The verified token | The key prefix holds company and user | A colleague and a stranger cannot list, read or delete a note |
| `list_company_members` | The verified token | The query filters on that company; admins only | A demoted admin is refused with the same token |
| Every request | The verified token | Membership is read from D1 each time | A removed member gets 403 on the next call |

No tool takes a company or user ID as input, and a test checks that.

## Security review

Checked:
- Tokens are verified for signature, issuer, audience and expiry. A token without a company is refused.
- Sign-in pages cannot be framed, and run only their own script.
- The consent page shows which app is asking and where it will send you back.
- The Client ID Metadata fetcher refuses plain HTTP and 301, 302, 303, 307 and 308, and lets 304 through.
- The sign-in service's own member-listing and invitation endpoints are switched off.
- The auth secret is a Wrangler secret; `.dev.vars` is not committed.

Left as it is, for a notes demo with fake data:
- Anyone can create an account, and email addresses are not verified.
- Dynamic Client Registration is open, for older clients.
- Better Auth's Node fetcher pins DNS answers; Workers cannot, so this relies on a Worker's `fetch` not reaching private networks.

Changed from Step 03: the server no longer sends the resources list-changed notification, because it would reach every connected user, including other companies.

Company single sign-on (SSO) is optional in this step and is not built.

## Run, test and deploy

Run these from `step-04-auth/`. For local use, copy `.dev.vars.example` to `.dev.vars` and set a long random secret.

```
npm install
npx wrangler d1 migrations apply learn-mcp-step-04-auth --local
npm run dev
npm run typecheck
npm test            # 32 tests, including the whole OAuth flow
npm run deploy
```

The tables in `migrations/` were generated with `npx auth generate --config scripts/auth.cli.ts`.

## Client check

Checked on 9 December 2026 with one test account.

| Client | Sign-in | Result |
| --- | --- | --- |
| ChatGPT (custom MCP server, free plan) | OAuth through the Stockroom pages; registered itself | Saved a note, listed it, and listed one company member, the admin (`chatgpt.png`). It asked permission before the write |
| claude.ai (free plan) | OAuth through the same pages | Listed the same note and the same one admin member (`claude.png`, cropped above the member's email). It asked approval for `list_company_members` |

Both apps reached the same account and the same note, with no company or user ID typed by anyone. In D1 there was one user and two registered OAuth clients afterwards. The note is stored under `org:<orgId>:user:<userId>:note:<id>`.

Not checked by hand: a second user, to see another person's notes. The automated tests cover it.

## Practice

Practice: 1 B, 2 C, 3 D, 4 A, 5 B, 6 C, 7 A, 8 C, 9 C, 10 A. Score 9 of 10 (missed 8: to stop every session reading `.dev.vars`, use a deny rule in the project's Claude Code settings; a Bash sandbox does not cover the file-read tool).

## Project defence

Not recorded yet.

## Reflection

- **What I learned:** The company and the user must come from the verified token, never from tool input. Hiding a tool is not protection: the role is checked in D1 on every call.
- **What was hard and how I got past it:** ChatGPT showed "connected" but my first test reply was not from my server. I checked D1 and found no user, so I connected properly and tested again.
- **What I will learn next on my own:** Company single sign-on (SSO) and how Enterprise-Managed Authorization differs from it.
