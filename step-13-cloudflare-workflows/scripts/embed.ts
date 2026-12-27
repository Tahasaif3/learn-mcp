// Loads each company's sales policies and embeds them, and embeds its product descriptions.
// Runs on your machine and calls Workers AI through your Wrangler login (no API token to store).
//
// Usage: npm run embed -- <profile>:<company id>[:dedicated] ...        (policies/<profile>/ holds the documents)
//   e.g. npm run embed -- distributor:abc123 retail:def456:dedicated
// Add --test to use the deterministic test embedder instead of the real model (for local experiments only:
// a company embedded with --test must not be searched with the real model, because the vectors do not match).
import pg from "pg";
import { cleanConnectionString } from "../src/db.ts";
import { embedProducts, replaceDocument } from "../src/search.ts";
import { cliEmbedder } from "./cli-embedder.ts";
import { readPolicies } from "./policies.ts";

const targets = process.argv.slice(2).filter((a) => !a.startsWith("--"));
const real = !process.argv.includes("--test");
if (targets.length === 0) {
  console.error("Usage: npm run embed -- <profile>:<company id>[:dedicated] ...   (set DATABASE_URL / ENTERPRISE_DATABASE_URL in .dev.vars)");
  process.exit(1);
}

const { embedder, dispose } = await cliEmbedder(real);
console.log(`Embedding with ${embedder.name}.`);
try {
  for (const target of targets) {
    const [profile, orgId, tier] = target.split(":");
    const url = tier === "dedicated" ? process.env.ENTERPRISE_DATABASE_URL : process.env.DATABASE_URL;
    if (!profile || !orgId || !url?.startsWith("postgres")) throw new Error(`Bad target "${target}", or its database URL is not set in .dev.vars.`);
    const policies = readPolicies(profile);
    const vectors = await Promise.all(policies.map((p) => embedder.embed(p.rules.map((r) => r.text))));

    const client = new pg.Client({ connectionString: cleanConnectionString(url) });
    client.on("error", (err) => console.error("Postgres connection error:", err.message));
    await client.connect();
    try {
      await client.query("begin");
      await client.query("select set_config('app.tenant_id', $1, true)", [orgId]);
      for (let i = 0; i < policies.length; i++) {
        const p = policies[i]!;
        await replaceDocument(client, orgId, p.documentId, p.title, null, p.rules, vectors[i]!);
      }
      const products = await embedProducts(client, orgId, embedder, true);
      await client.query("commit");
      console.log(`${orgId} (${tier ?? "shared"}): ${policies.length} documents, ${policies.reduce((n, p) => n + p.rules.length, 0)} passages, ${products} products.`);
    } catch (error) {
      await client.query("rollback").catch(() => {});
      throw error;
    } finally {
      await client.end();
    }
  }
} finally {
  await dispose();
}
