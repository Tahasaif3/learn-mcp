https://learn-mcp-step-01.taha-mcp.workers.dev/mcp

# Step 01 notes: Hello World MCP server

## What this is

A remote MCP server running on Cloudflare Workers, served over Streamable HTTP at `/mcp` with no auth. It exposes two read-only tools:

- `greet`: takes a required `name` and returns a greeting.
- `get_time`: takes an optional IANA `timezone` (defaulting to UTC) and returns the current date and time. Passing an invalid timezone returns a clear error so the model can adjust and retry.

## Choices

- **Stateless handler.** `createMcpHandler` (from `agents/mcp/server`) lives at module level, calling a factory on every request to spin up a fresh `McpServer` and register its tools. Nothing per-request touches module scope—a single Worker isolate handles concurrent requests, and sharing a server instance would mix up replies across users. Since the 2026-07-28 spec drops sessions, any Worker instance can serve any incoming request.
- **SDK v2.** Uses `@modelcontextprotocol/server` 2.4.0, matching the peer dependency for `agents` 0.35.0 instead of the older v1 `@modelcontextprotocol/sdk`.
- **Zod 4** validates all tool inputs inside `z.object(...)`.
- **TypeScript 7 handles type-checking only** (`noEmit`), leaving bundling to Wrangler.
- **`compatibility_date` is set to 2026-12-05** (today in UTC), without the `nodejs_compat` flag.

## Run, test, and deploy

Run these commands inside `step-01-hello-world/`:

```bash
npm install
npm run dev         # local server at http://localhost:8787/mcp
npm run typecheck   # wrangler types && tsc
npm test            # Vitest in the Workers runtime
npx wrangler login  # once, in a browser
npm run deploy      # publishes learn-mcp-step-01 to workers.dev
```

To inspect it, open the MCP Inspector, pick **Streamable HTTP**, and paste the URL at the top of this file.

## Tests

`test/concurrency.test.ts` lists the available tools, fires 20 concurrent `greet` calls with distinct names to confirm each reply stays isolated to its caller, and verifies the error returned for an invalid timezone.

## Practice

Practice: 1 B, 2 D, 3 A, 4 C, 5 C, 6 C, 7 B, 8 D, 9 C, 10 C (8 of 10)

I answered these myself, one at a time, and Claude marked each one after I answered. I missed 5 (tool choice comes from descriptions and schemas, not from `readOnlyHint`; Domain 8.1) and 9 (a test with one user cannot show shared state; it needs concurrent calls; Domain 4.1).

## Reflection

- **What I learned:** A remote MCP server on Workers holds no state between requests. While the handler sits at module level, a factory creates a brand-new `McpServer` for each request so concurrent calls inside the same isolate never bleed into one another. I also watched the model route prompts purely from tool descriptions—asking Claude *"What time is it in Karachi?"* reliably triggered `get_time` instead of `greet`.
- **What was hard and how I got past it:** Environment setup took longer than writing the server. My disk ran out of space, so I cleared the npm and pip caches. My local Node version (24.18.0) fell short of the 24.22.1 requirement for MCP Inspector, and the silent upgrade threw Error 1730 until I ran it in an administrator PowerShell window. My initial deploy also failed because my first choice of `workers.dev` subdomain was taken, so I registered `taha-mcp` instead—after which the new URL threw TLS errors for roughly two minutes until its certificate provisioned.
- **What I will learn next on my own:** Writing sharper tool descriptions and schemas so the model picks the right tool on ambiguous prompts, and reading raw request/response payloads in the MCP Inspector to debug servers directly without relying on a chat client.
