// Writes a demo stockroom (25 products, suppliers, stock history, two purchase orders) into one company, so its signed-in people see data.
// Usage: npm run seed -- <company id> [--retailer] [--dedicated]
// Find the id with: npx wrangler d1 execute learn-mcp-step-13-auth --remote --command "select organizationId, role from member"
import pg from "pg";
import { seedCompany, type Catalog } from "../src/seed.ts";

// Copied from src/db.ts, not imported: that file pulls in Worker code whose imports have no extension, which plain Node cannot resolve.
function cleanConnectionString(url: string): string {
  const parsed = new URL(url);
  parsed.searchParams.delete("channel_binding");
  return parsed.toString();
}

const orgId = process.argv.slice(2).find((a) => !a.startsWith("--"));
const dedicated = process.argv.includes("--dedicated");
const catalog: Catalog = process.argv.includes("--retailer") ? "retailer" : "distributor";
const url = dedicated ? process.env.ENTERPRISE_DATABASE_URL : process.env.DATABASE_URL;
if (!orgId || !url || !url.startsWith("postgres")) {
  console.error("Usage: npm run seed -- <company id> [--retailer] [--dedicated]   (and set DATABASE_URL, or ENTERPRISE_DATABASE_URL for --dedicated, in .dev.vars)");
  process.exit(1);
}

const client = new pg.Client({ connectionString: cleanConnectionString(url) });
client.on("error", (err) => console.error("Postgres connection error:", err.message));
await client.connect();
try {
  const seeded = await seedCompany(client, orgId, catalog);
  console.log(seeded ? `Wrote the demo ${catalog} stockroom into company ${orgId}.` : `Company ${orgId} already has data. Nothing changed.`);
} finally {
  await client.end();
}
