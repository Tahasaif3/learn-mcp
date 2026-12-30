import { env } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import evalFile from "../../evals/retrieval.json";
import { forTenant, withDb } from "../../src/db";
import { testEmbedder } from "../../src/embedder";
import { abstainRate, foundRate, scoreRetrieval, type EvalFile } from "../../src/retrieval-eval";
import { embedProducts } from "../../src/search";
import { removeCompanies, seedCompany } from "../../src/seed";
import { POLICIES, loadCompany } from "../policy-files";
import { client, givePlan, signIn, type TestUser } from "../helpers";

// Search by meaning, across companies. Company A (the "distributor" policies) is on the shared
// database; company B (the "retail" policies, with a lower discount limit) is on its own dedicated
// database. Every test acts as one company and passes only if it never gets the other's passages.

const bindings = env as unknown as {
  DB: D1Database;
  DATABASE_URL: string; // owner: seeding and cleanup only
  ENTERPRISE_DATABASE_URL: string;
  CONNECTOR_DATABASE_URL: string; // the role the Worker uses; row-level security applies
  CONNECTOR_ENTERPRISE_URL: string;
};
const shared = (orgId: string) => <T>(work: Parameters<typeof forTenant<T>>[2]) => forTenant(bindings.CONNECTOR_DATABASE_URL, orgId, work);
const dedicated = (orgId: string) => <T>(work: Parameters<typeof forTenant<T>>[2]) => forTenant(bindings.CONNECTOR_ENTERPRISE_URL, orgId, work);

let a: TestUser; // admin of company A (shared tier)
let b: TestUser; // admin of company B (dedicated tier)
let aMember: TestUser; // a plain member of company A
const companies: string[] = [];

type Passage = { document: string; line: number; text: string; similarity: number };
const search = async (user: TestUser, question: string) =>
  (await client(user).call("search_sales_policy", { question })).result.structuredContent as { abstained: boolean; passages: Passage[] };
const text = (r: { result: { content: { text: string }[] } }) => r.result.content[0]!.text;

beforeAll(async () => {
  [a, b] = [await signIn(), await signIn()];
  // The retrieval question set runs more searches than the Free plan allows heavy calls in a month.
  await givePlan(a.orgId, "team");
  await givePlan(b.orgId, "team");
  companies.push(a.orgId, b.orgId);
  const user = await signIn();
  await bindings.DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, 'member', ?4)")
    .bind(crypto.randomUUID(), a.orgId, user.userId, new Date().toISOString())
    .run();
  aMember = await signIn(user.email, a.orgId);

  await withDb(bindings.DATABASE_URL, (db) => seedCompany(db, a.orgId));
  await withDb(bindings.ENTERPRISE_DATABASE_URL, (db) => seedCompany(db, b.orgId));
  await shared(b.orgId)((db) => db.query("insert into tenants (org_id, tier, database_binding) values ($1, 'dedicated', 'HYPERDRIVE_ENTERPRISE')", [b.orgId]));
  await forTenant(bindings.DATABASE_URL, a.orgId, (db) => loadCompany(db, a.orgId, "distributor"));
  await forTenant(bindings.ENTERPRISE_DATABASE_URL, b.orgId, (db) => loadCompany(db, b.orgId, "retail"));
}, 240_000);

afterAll(async () => {
  await withDb(bindings.DATABASE_URL, async (db) => {
    await removeCompanies(db, companies); // also removes policy documents and passages
    for (const orgId of companies) {
      await db.query("begin");
      await db.query("select set_config('app.tenant_id', $1, true)", [orgId]);
      await db.query("delete from tenants where org_id = $1", [orgId]);
      await db.query("commit");
    }
  });
  await withDb(bindings.ENTERPRISE_DATABASE_URL, (db) => removeCompanies(db, companies));
}, 120_000);

describe("each company gets its own rule for the same question", () => {
  const question = "What discount can I give without approval?";
  it("answers company A from A's policy (10%) and cites it", async () => {
    const r = await search(a, question);
    expect(r.abstained).toBe(false);
    expect(r.passages[0]).toMatchObject({ document: "discounts", line: 1 });
    expect(r.passages[0]!.text).toContain("10%");
  });
  it("answers company B from B's policy (5%), never A's", async () => {
    const r = await search(b, question);
    expect(r.passages[0]).toMatchObject({ document: "discounts", line: 1 });
    expect(r.passages[0]!.text).toContain("5%");
    expect(r.passages.map((p) => p.text).join(" ")).not.toContain("10% on any order");
  });
});

describe("no search ever returns another company's passage", () => {
  it("returns, for every question in the set, only passages from the asking company's own documents", async () => {
    const own = (profile: "distributor" | "retail") => new Set(POLICIES[profile].flatMap((d) => d.text.split("\n").filter((l) => /^\d/.test(l)).map((l) => l.replace(/^\d+[.)]\s+/, ""))));
    const ownA = own("distributor");
    const ownB = own("retail");
    // Every question is asked as both companies, all at once to keep the run short.
    const asks = (evalFile as EvalFile).questions.flatMap((q) => [
      { user: a, mine: ownA, theirs: ownB, q: q.question },
      { user: b, mine: ownB, theirs: ownA, q: q.question },
    ]);
    const answers = await Promise.all(asks.map(async (x) => ({ ...x, passages: (await search(x.user, x.q)).passages })));
    for (const { mine, theirs, passages } of answers) {
      for (const p of passages) {
        expect(mine.has(p.text)).toBe(true);
        expect(theirs.has(p.text) && !mine.has(p.text)).toBe(false);
      }
    }
  }, 240_000);

  it("finds nothing of company B's secret document when company A searches for it, and the reverse", async () => {
    const added = await client(b).call("add_policy_document", {
      document_id: "zanzibar",
      title: "Zanzibar rebates",
      text: "1. The zanzibar clove rebate is 7% for orders of 500 cases.",
    });
    expect(added.result.isError).toBeUndefined();
    expect((await search(b, "zanzibar clove rebate")).passages[0]).toMatchObject({ document: "zanzibar", line: 1 });
    const asA = await search(a, "zanzibar clove rebate");
    expect(asA.abstained).toBe(true);
    expect(asA.passages).toEqual([]);
    expect(JSON.stringify(asA)).not.toContain("zanzibar");
  });

  it("finds products only in the asking company's own catalogue", async () => {
    // A product description that exists only in company B's own database.
    await dedicated(b.orgId)(async (db) => {
      await db.query("update products set description = 'Zanzibar clove syrup in a glass bottle' where org_id = $1 and product_id = 1", [b.orgId]);
    });
    await forTenant(bindings.ENTERPRISE_DATABASE_URL, b.orgId, async (db) => {
      await embedProducts(db, b.orgId, testEmbedder, true);
    });
    const asB = (await client(b).call("find_products", { description: "zanzibar clove syrup" })).result.structuredContent.products;
    expect(asB[0]).toMatchObject({ product_id: 1 });
    expect(asB[0].description).toContain("Zanzibar");
    const asA = (await client(a).call("find_products", { description: "zanzibar clove syrup" })).result.structuredContent.products;
    expect(JSON.stringify(asA)).not.toContain("Zanzibar");
    // A still finds its own pens by meaning.
    const pens = (await client(a).call("find_products", { description: "pens for writing" })).result.structuredContent.products;
    expect(pens[0].name).toContain("pens");
  });
});

describe("row-level security covers passages and embeddings with no WHERE clause", () => {
  it("shows a company only its own passages, on the shared and the dedicated database", async () => {
    expect((await shared(a.orgId)((db) => db.query("select distinct org_id from policy_passages"))).rows).toEqual([{ org_id: a.orgId }]);
    expect((await shared(b.orgId)((db) => db.query("select count(*)::int as n from policy_passages"))).rows[0]).toEqual({ n: 0 });
    expect((await dedicated(b.orgId)((db) => db.query("select distinct org_id from policy_passages"))).rows).toEqual([{ org_id: b.orgId }]);
    expect((await dedicated(a.orgId)((db) => db.query("select count(*)::int as n from policy_passages"))).rows[0]).toEqual({ n: 0 });
  });
  it("shows nothing when no company is set, even for a nearest-neighbour query", async () => {
    const none = await withDb(bindings.CONNECTOR_DATABASE_URL, (db) =>
      db.query("select document_id from policy_passages order by embedding <=> (select embedding from policy_passages limit 1) limit 3"),
    );
    expect(none.rows).toEqual([]);
  });
  it("refuses to write a passage or a document for another company", async () => {
    const vector = `[${new Array(1024).fill(0.01).join(",")}]`;
    await expect(
      shared(a.orgId)((db) => db.query("insert into policy_documents (org_id, document_id, title) values ($1, 'planted', 'x')", [b.orgId])),
    ).rejects.toThrow(/row-level security/);
    await expect(
      shared(a.orgId)(async (db) => {
        await db.query("insert into policy_documents (org_id, document_id, title) values ($1, 'mine', 'x')", [a.orgId]);
        await db.query("insert into policy_passages (org_id, document_id, line, content, embedding) values ($1, 'mine', 1, 'x', $2::vector)", [b.orgId, vector]);
      }),
    ).rejects.toThrow(/row-level security/);
  });
});

describe("abstaining and citing", () => {
  it("abstains on a question the policies do not cover, with no passages and an instruction not to guess", async () => {
    const r = (await client(a).call("search_sales_policy", { question: "What is the capital of France?" })).result;
    expect(r.structuredContent).toMatchObject({ abstained: true, passages: [] });
    expect(r.content[0].text).toMatch(/do not cover/i);
  });
  it("returns at most three passages, each with document, rule number and similarity", async () => {
    const r = await search(a, "discount approval from the manager");
    expect(r.passages.length).toBeLessThanOrEqual(3);
    for (const p of r.passages) expect(p).toEqual({ document: expect.any(String), title: expect.any(String), line: expect.any(Number), text: expect.any(String), similarity: expect.any(Number) });
  });
  it("is read-only, and takes only a question (a company id is refused, not ignored)", async () => {
    const tools = (await client(a).rpc("tools/list")).result.tools as { name: string; annotations: { readOnlyHint?: boolean } }[];
    expect(tools.find((t) => t.name === "search_sales_policy")!.annotations.readOnlyHint).toBe(true);
    expect(tools.find((t) => t.name === "find_products")!.annotations.readOnlyHint).toBe(true);
    const refused = await client(a).call("search_sales_policy", { question: "discounts", company_id: b.orgId });
    expect(JSON.stringify(refused)).toMatch(/Unrecognized key|invalid/i);
  });
});

describe("add_policy_document", () => {
  const rules = "# Shipping\n1. Orders over 1,000 ship free within the country.\n2. Express shipping costs 15 extra.";
  it("refuses a member with a 403, and changes nothing", async () => {
    const r = await client(aMember).call("add_policy_document", { document_id: "shipping", title: "Shipping", text: rules });
    expect(r.result.isError).toBe(true);
    expect(text(r)).toContain("403 Forbidden");
    const rows = await shared(a.orgId)((db) => db.query("select 1 from policy_documents where document_id = 'shipping'"));
    expect(rows.rows).toHaveLength(0);
  });
  it("lets an admin add a document, then replaces the whole earlier version", async () => {
    const first = await client(a).call("add_policy_document", { document_id: "shipping", title: "Shipping", text: rules });
    expect(first.result.structuredContent).toEqual({ document: "shipping", rules: 2, replaced: false });
    expect((await search(a, "free shipping for large orders")).passages[0]).toMatchObject({ document: "shipping", line: 1 });

    const second = await client(a).call("add_policy_document", { document_id: "shipping", title: "Shipping", text: "1. All shipping is free from now on." });
    expect(second.result.structuredContent).toEqual({ document: "shipping", rules: 1, replaced: true });
    const left = await shared(a.orgId)((db) => db.query("select line from policy_passages where document_id = 'shipping' order by line"));
    expect(left.rows).toEqual([{ line: 1 }]); // rule 2 of the old version is gone
  });
  it("refuses a document that is too large, one without numbered rules, and an unknown key", async () => {
    const big = await client(a).call("add_policy_document", { document_id: "huge", title: "Huge", text: "1. " + "x".repeat(21_000) });
    expect(big.result.isError).toBe(true);
    expect(text(big)).toMatch(/too large/);
    const plain = await client(a).call("add_policy_document", { document_id: "plain", title: "Plain", text: "Just a paragraph with no numbers." });
    expect(plain.result.isError).toBe(true);
    const sneaky = await client(a).call("add_policy_document", { document_id: "x1", title: "t", text: "1. a rule", org_id: b.orgId });
    expect(JSON.stringify(sneaky)).toMatch(/Unrecognized key|invalid/i);
  });
  it("only ever writes to the admin's own company", async () => {
    // Company B has no 'shipping' document, although A just added and replaced one.
    const inB = await dedicated(b.orgId)((db) => db.query("select 1 from policy_documents where document_id = 'shipping'"));
    expect(inB.rows).toHaveLength(0);
  });
});

describe("the retrieval question set, run through the real tool", () => {
  it("finds the right rule in the top three for every answerable question and abstains on the rest", async () => {
    const file = evalFile as EvalFile;
    const users: Record<string, TestUser> = { distributor: a, retail: b };
    // The tool already applies the embedder's threshold, so score with a threshold of 0.
    const result = await scoreRetrieval(file.questions, async (company, question) => (await search(users[company]!, question)).passages, 0);
    expect(result.rows.filter((r) => !r.ok).map((r) => r.question)).toEqual([]);
    expect(foundRate(result)).toBeGreaterThanOrEqual(file.minimum.found_in_top_three);
    expect(abstainRate(result)).toBeGreaterThanOrEqual(file.minimum.abstained_correctly);
    expect(file.questions).toHaveLength(12);
  }, 300_000);
});
