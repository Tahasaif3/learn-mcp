import fs from "node:fs";
import pg from "pg";

const pass = fs.readFileSync(".connector-password", "utf8").trim();
if (!pass) throw new Error("missing .connector-password");
const escaped = pass.replace(/'/g, "''");

async function run(url, label) {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  await c.query(`alter role stockroom_connector with password '${escaped}'`);
  const r = await c.query(
    "select rolname, rolbypassrls from pg_roles where rolname = 'stockroom_connector'",
  );
  console.log(`${label}:`, JSON.stringify(r.rows[0]));
  await c.end();
}

await run(process.env.DATABASE_URL, "step-06");
await run(process.env.TEST_DATABASE_URL, "step-06-dev");
