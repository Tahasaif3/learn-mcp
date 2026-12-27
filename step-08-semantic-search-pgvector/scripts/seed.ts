// Copies the demo sales into your own company, so your signed-in account sees them.
// Usage: npm run seed -- <your company id>
// Find the id with: npx wrangler d1 execute learn-mcp-step-08-auth --remote --command "select organizationId, role from member"
import pg from "pg";
import { cleanConnectionString } from "../src/db.ts";
import { seedCompany } from "../src/seed.ts";

const orgId = process.argv.slice(2).find((a) => !a.startsWith("--"));
const dedicated = process.argv.includes("--dedicated");
const url = dedicated ? process.env.ENTERPRISE_DATABASE_URL : process.env.DATABASE_URL;
if (!orgId || !url || !url.startsWith("postgres")) {
  console.error("Usage: npm run seed -- <company id> [--dedicated]   (and set DATABASE_URL, or ENTERPRISE_DATABASE_URL for --dedicated, in .dev.vars)");
  process.exit(1);
}

const client = new pg.Client({ connectionString: cleanConnectionString(url) });
client.on("error", (err) => console.error("Postgres connection error:", err.message));
await client.connect();
try {
  const seeded = await seedCompany(client, orgId);
  console.log(seeded ? `Copied the demo sales into company ${orgId}.` : `Company ${orgId} already has data. Nothing changed.`);
} finally {
  await client.end();
}
