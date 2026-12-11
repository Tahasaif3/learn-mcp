# step-06-neon-production — notes

Live /mcp: https://learn-mcp-step-06.taha-mcp.workers.dev/mcp

Practice: 1 B, 2 C, 3 A, 4 D, 5 B, 6 A, 7 D, 8 C, 9 C, 10 B

## Status (2026-12-11)

- Copied step-05 → step-06; Worker `learn-mcp-step-06`.
- New D1 `learn-mcp-step-06-auth` created and auth migration applied (local + remote).
- Added `forTenant` (transaction-local `set_config('app.tenant_id', …, true)`).
- New tools: `list_orders` (cursor pages), `get_sales_summary`, `create_order` (one transaction, copies list_price).
- Migration file `db/migrations/0005_rls_and_connector_role.sql` (FORCE RLS + `stockroom_connector` NOBYPASSRLS). Not applied to Neon yet — needs a `step-06` branch.
- Hyperdrive binding sketched in `wrangler.jsonc` (commented). Caching must stay off so tenant settings cannot be skipped by a shared cache.
- Seed/remove helpers set tenant so they still work under FORCE RLS.

## Done with Neon / Hyperdrive (2026-12-11)

1. Branches `step-06` and `step-06-dev` created from `step-05` on project `learn-mcp-stockroom`.
2. `.dev.vars` updated with those connection strings (gitignored).
3. Applied `0005_rls_and_connector_role.sql` on both branches; `stockroom_connector.rolbypassrls = false`.
4. Hyperdrive `learn-mcp-step-06` created with caching disabled; id `944eedba520e454ca59de4039fc62d46` bound in `wrangler.jsonc`.

## Still to finish step

1. Rotate `neondb_owner` password in Neon console (connection string briefly appeared in an agent log).
2. `npm test`, then `wrangler deploy` + set secrets, Claude/ChatGPT screenshots, tag `step-06-done`.
3. Authenticate Neon MCP in Cursor Desktop (Settings → MCP) if you want MCP tools in chat.

### Which check catches which planted bug (for later)

- Data matrix (cross-company tool calls): catches a policy with `WITH CHECK (true)` and a query run outside `forTenant`.
- Query/static check (org_id required in tool SQL, or bypass-role probe): catches a missing `WHERE org_id` that RLS still hides from the matrix.

## Session 2026-12-11

### Reflection
- Learned: Hyperdrive is the pool; RLS + `set_config` per transaction is the real company wall; pagination keeps the model from choking on thousands of orders.
- Hard: FORCE RLS breaks naive seed scripts — you have to set the tenant even as the table owner, and copy demo data through temp tables.
- Next: apply 0005 on a real step-06 Neon branch, wire Hyperdrive with caching off, then push tag `step-06-done`.
