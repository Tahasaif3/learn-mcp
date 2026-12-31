// Records which database a company uses. Usage:
//   npm run tier -- <company id> dedicated     (routes the company to HYPERDRIVE_ENTERPRISE)
//   npm run tier -- <company id> shared        (back to the shared database)
// Writes to the shared database as its owner, setting the company for the transaction
// because row-level security is forced on the tenants table too.
import pg from "pg";

// Copied from src/db.ts, not imported: that file pulls in Worker code whose imports have no extension, which plain Node cannot resolve.
function cleanConnectionString(url: string): string {
  const parsed = new URL(url);
  parsed.searchParams.delete("channel_binding");
  return parsed.toString();
}

const [orgId, tier] = process.argv.slice(2);
const url = process.env.DATABASE_URL;
if (!orgId || (tier !== "shared" && tier !== "dedicated") || !url?.startsWith("postgres")) {
  console.error("Usage: npm run tier -- <company id> shared|dedicated   (and set DATABASE_URL in .dev.vars)");
  process.exit(1);
}
const binding = tier === "dedicated" ? "HYPERDRIVE_ENTERPRISE" : "HYPERDRIVE";

const client = new pg.Client({ connectionString: cleanConnectionString(url) });
await client.connect();
try {
  await client.query("begin");
  await client.query("select set_config('app.tenant_id', $1, true)", [orgId]);
  await client.query(
    `insert into tenants (org_id, tier, database_binding) values ($1, $2, $3)
     on conflict (org_id) do update set tier = excluded.tier, database_binding = excluded.database_binding`,
    [orgId, tier, binding],
  );
  await client.query("commit");
  console.log(`Company ${orgId} is now on the ${tier} tier (${binding}).`);
} catch (error) {
  await client.query("rollback");
  throw error;
} finally {
  await client.end();
}
