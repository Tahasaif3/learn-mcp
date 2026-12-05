https://learn-mcp-step-01.taha-mcp.workers.dev/mcp

# Step 01 notes: Hello World MCP server

## What this is

A remote MCP server on Cloudflare Workers, served over Streamable HTTP at `/mcp` with no auth. It has two read-only tools:

- `greet`: takes a required `name` and returns a greeting.
- `get_time`: takes an optional IANA `timezone` (default UTC) and returns the current date and time. An invalid timezone returns an error the model can read and retry.

## Choices

- **Stateless handler.** `createMcpHandler` (from `agents/mcp/server`) is created once at module level. For every request it calls a factory that builds a fresh `McpServer` and registers the tools. Nothing about a request lives in module scope, because one Worker isolate serves many requests at once, and a shared server could mix up users' replies. The 2026-07-28 spec has no sessions, so any copy of the Worker can answer any request.
- **SDK v2.** `@modelcontextprotocol/server` 2.4.0, the version `agents` 0.35.0 lists as its peer dependency (not the v1 `@modelcontextprotocol/sdk`).
- **Zod 4** for every tool input, wrapped in `z.object(...)`.
- **TypeScript 7 only type-checks** (`noEmit`). Wrangler bundles the code.
- **`compatibility_date` is 2026-12-05**, today in UTC, with no `nodejs_compat` flag.

## Run, test and deploy

Run these from `step-01-hello-world/`:

```
npm install
npm run dev         # local server at http://localhost:8787/mcp
npm run typecheck   # wrangler types && tsc
npm test            # Vitest in the Workers runtime
npx wrangler login  # once, in a browser
npm run deploy      # publishes learn-mcp-step-01 to workers.dev
```

Inspect it with the MCP Inspector by choosing Streamable HTTP and the URL at the top of this file.

## Tests

`test/concurrency.test.ts` lists the tools, sends 20 concurrent `greet` calls with different names and checks that every reply has only its own name, and checks the invalid-timezone error.

## Practice

Practice: (write your answers here, for example `1 B, 2 D, …`)

## Reflection

- **What I learned:**
- **What was hard and how I got past it:**
- **What I will learn next on my own:**
