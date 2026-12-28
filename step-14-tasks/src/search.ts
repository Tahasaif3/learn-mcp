import type pg from "pg";
import type { Embedder } from "./embedder";

// Everything about storing and finding passages. Nothing here takes a company from a tool's
// input: callers pass the `db` they got from the tenant router, which already has the company
// set for the transaction, and the queries name `org_id` too (belt and braces: the policy on
// the table is the real guard, the WHERE clause also lets the planner narrow the search).

export const MAX_DOCUMENT_CHARS = 20_000;
export const MAX_RULES = 60;
export const TOP_K = 3;

/** pgvector reads a vector from text like '[0.1,0.2]'. Sent as a parameter and cast, never pasted into SQL. */
export const toVector = (v: number[]): string => `[${v.join(",")}]`;

export function cosine(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

export type Rule = { line: number; text: string };

/**
 * One passage per rule. A rule starts with its number ("3. ..." or "3) ..."); a line that
 * continues it is joined on; a "# Heading" line is skipped. The rule's number is its `line`.
 */
export function splitRules(text: string): { ok: true; rules: Rule[] } | { ok: false; reason: string } {
  if (text.length > MAX_DOCUMENT_CHARS) {
    return { ok: false, reason: `The document is too large (${text.length} characters). The limit is ${MAX_DOCUMENT_CHARS}. Split it into several documents.` };
  }
  const rules: Rule[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const numbered = /^(\d{1,3})[.)]\s+(.+)$/.exec(line);
    if (numbered) {
      rules.push({ line: Number(numbered[1]), text: numbered[2]!.trim() });
    } else if (rules.length > 0) {
      rules[rules.length - 1]!.text += ` ${line}`;
    } else {
      return { ok: false, reason: "Start each rule with its number, like \"1. Discounts above 10% need approval.\"" };
    }
  }
  if (rules.length === 0) return { ok: false, reason: "No rules found. Write one rule per line, each starting with its number." };
  if (rules.length > MAX_RULES) return { ok: false, reason: `Too many rules (${rules.length}). The limit is ${MAX_RULES} per document. Split it into several documents.` };
  const seen = new Set<number>();
  for (const r of rules) {
    if (seen.has(r.line)) return { ok: false, reason: `Rule number ${r.line} appears twice. Number each rule once.` };
    seen.add(r.line);
    if (r.text.length > 2000) return { ok: false, reason: `Rule ${r.line} is longer than 2000 characters. Shorten it.` };
  }
  return { ok: true, rules };
}

export type PolicyHit = { document_id: string; title: string; line: number; text: string; similarity: number };

/** The nearest passages for the company already set on `db`, with cosine similarity (1 = same direction). */
export async function nearestPassages(db: pg.Client, orgId: string, vector: number[], limit = TOP_K): Promise<PolicyHit[]> {
  const { rows } = await db.query<PolicyHit>(
    `select p.document_id, d.title, p.line, p.content as text,
            (1 - (p.embedding <=> $1::vector))::float8 as similarity
       from policy_passages p
       join policy_documents d on d.org_id = p.org_id and d.document_id = p.document_id
      where p.org_id = $2
      order by p.embedding <=> $1::vector
      limit $3`,
    [toVector(vector), orgId, limit],
  );
  return rows;
}

export type ProductHit = { product_id: number; name: string; description: string; list_price: number; similarity: number };

export async function nearestProducts(db: pg.Client, orgId: string, vector: number[], limit = 5): Promise<ProductHit[]> {
  const { rows } = await db.query<ProductHit>(
    `select product_id, name, description, list_price::float8 as list_price,
            (1 - (description_embedding <=> $1::vector))::float8 as similarity
       from products
      where org_id = $2 and description_embedding is not null
      order by description_embedding <=> $1::vector
      limit $3`,
    [toVector(vector), orgId, limit],
  );
  return rows;
}

/** Replaces the company's previous version of a document, all or nothing (the caller's transaction). */
export async function replaceDocument(
  db: pg.Client,
  orgId: string,
  documentId: string,
  title: string,
  userId: string | null,
  rules: Rule[],
  vectors: number[][],
): Promise<void> {
  await db.query("delete from policy_documents where org_id = $1 and document_id = $2", [orgId, documentId]); // cascades to its passages
  await db.query("insert into policy_documents (org_id, document_id, title, updated_by) values ($1, $2, $3, $4)", [orgId, documentId, title, userId]);
  for (let i = 0; i < rules.length; i++) {
    await db.query(
      "insert into policy_passages (org_id, document_id, line, content, embedding) values ($1, $2, $3, $4, $5::vector)",
      [orgId, documentId, rules[i]!.line, rules[i]!.text, toVector(vectors[i]!)],
    );
  }
}

/** Embeds every product description the company has that has no embedding yet (or all of them with `force`). */
export async function embedProducts(db: pg.Client, orgId: string, embedder: Embedder, force = false): Promise<number> {
  const { rows } = await db.query<{ product_id: number; description: string }>(
    `select product_id, description from products
      where org_id = $1 and description is not null ${force ? "" : "and description_embedding is null"}
      order by product_id`,
    [orgId],
  );
  if (rows.length === 0) return 0;
  const vectors = await embedder.embed(rows.map((r) => r.description));
  for (let i = 0; i < rows.length; i++) {
    await db.query("update products set description_embedding = $1::vector where org_id = $2 and product_id = $3", [
      toVector(vectors[i]!),
      orgId,
      rows[i]!.product_id,
    ]);
  }
  return rows.length;
}
