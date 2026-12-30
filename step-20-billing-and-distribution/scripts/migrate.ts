// Applies the numbered SQL files in db/migrations/ to EVERY tenant database, in order, once
// each, recording what ran in each database's schema_migrations table.
// Run with: npm run migrate
//
// Databases it migrates (set in .dev.vars):
//   DATABASE_URL             the shared database (owner role)
//   ENTERPRISE_DATABASE_URL  the dedicated database of the enterprise company (optional)
// To migrate the dev branch instead, run: node --env-file=.dev.vars scripts/migrate.ts --dev
// which uses TEST_DATABASE_URL and TEST_ENTERPRISE_DATABASE_URL.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";

// The same three lines as cleanConnectionString in src/db.ts. They are copied here, not imported: src/db.ts pulls in Worker code whose
// imports have no file extension, which plain Node (the way this script runs) cannot resolve. Neon asks for channel binding; node-postgres does not need it.
function cleanConnectionString(url: string): string {
  const parsed = new URL(url);
  parsed.searchParams.delete("channel_binding");
  return parsed.toString();
}

const dev = process.argv.includes("--dev");
const targets = (
  dev
    ? [
        ["shared (dev)", process.env.TEST_DATABASE_URL],
        ["dedicated (dev)", process.env.TEST_ENTERPRISE_DATABASE_URL],
      ]
    : [
        ["shared", process.env.DATABASE_URL],
        ["dedicated", process.env.ENTERPRISE_DATABASE_URL],
      ]
) as [string, string | undefined][];

const configured = targets.filter(([, url]) => url);
if (!configured[0] || !configured[0][1]!.startsWith("postgres")) {
  console.error("Set DATABASE_URL (or TEST_DATABASE_URL with --dev) in .dev.vars to a Neon connection string.");
  process.exit(1);
}

const dir = join(import.meta.dirname, "..", "db", "migrations");
const files = readdirSync(dir).filter((f) => /^\d{4}_.+\.sql$/.test(f)).sort();

for (const [label, url] of configured) {
  console.log(`\n== ${label} database ==`);
  const client = new pg.Client({ connectionString: cleanConnectionString(url!) });
  client.on("error", (err) => console.error("Postgres connection error:", err.message));
  await client.connect();
  try {
    await client.query(
      "create table if not exists schema_migrations (filename text primary key, applied_at timestamptz not null default now())",
    );
    const done = new Set((await client.query("select filename from schema_migrations")).rows.map((r) => r.filename));
    for (const file of files) {
      if (done.has(file)) {
        console.log(`skip   ${file} (already applied)`);
        continue;
      }
      // Each file runs in one transaction: it applies completely or not at all.
      await client.query("begin");
      try {
        await client.query(readFileSync(join(dir, file), "utf8"));
        await client.query("insert into schema_migrations (filename) values ($1)", [file]);
        await client.query("commit");
        console.log(`apply  ${file}`);
      } catch (error) {
        await client.query("rollback");
        console.error(`FAILED ${file}: ${(error as Error).message}`);
        process.exitCode = 1;
        break;
      }
    }
  } finally {
    await client.end();
  }
}
