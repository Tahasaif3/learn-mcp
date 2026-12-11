// Copies the demo sales into your own company, so your signed-in account sees them.
// Usage: npm run seed -- <your company id>
// Find the id with: npx wrangler d1 execute learn-mcp-step-06-auth --remote --command "select organizationId, role from member"
import pg from "pg";
import { cleanConnectionString } from "../src/db.ts";
import { seedCompany } from "../src/seed.ts";

const orgId = process.argv[2];
const url = process.env.DATABASE_URL;
if (!orgId || !url || !url.startsWith("postgres")) {
  console.error("Usage: npm run seed -- <company id>   (and set DATABASE_URL in .dev.vars)");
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
