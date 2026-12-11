// Applies the numbered SQL files in db/migrations/ in order, once each, and records
// which ones ran in the schema_migrations table. Run with: npm run migrate
// It reads DATABASE_URL from .dev.vars. To migrate the dev branch instead, run:
//   node --env-file=.dev.vars scripts/migrate.ts --dev
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";
import { cleanConnectionString } from "../src/db.ts";

const url = process.argv.includes("--dev") ? process.env.TEST_DATABASE_URL : process.env.DATABASE_URL;
if (!url || !url.startsWith("postgres")) {
  console.error("Set DATABASE_URL (or TEST_DATABASE_URL with --dev) in .dev.vars to a Neon connection string.");
  process.exit(1);
}

const dir = join(import.meta.dirname, "..", "db", "migrations");
const files = readdirSync(dir).filter((f) => /^\d{4}_.+\.sql$/.test(f)).sort();

const client = new pg.Client({ connectionString: cleanConnectionString(url) });
client.on("error", (err) => console.error("Postgres connection error:", err.message));
await client.connect();
try {
  await client.query("create table if not exists schema_migrations (filename text primary key, applied_at timestamptz not null default now())");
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
