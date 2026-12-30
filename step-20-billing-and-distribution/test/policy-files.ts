import dDiscounts from "../policies/distributor/discounts.txt?raw";
import dReturns from "../policies/distributor/returns.txt?raw";
import dCredit from "../policies/distributor/credit-terms.txt?raw";
import rDiscounts from "../policies/retail/discounts.txt?raw";
import rReturns from "../policies/retail/returns.txt?raw";
import rCredit from "../policies/retail/credit-terms.txt?raw";
import { embedProducts, replaceDocument, splitRules } from "../src/search";
import { testEmbedder } from "../src/embedder";
import type pg from "pg";

export type PolicyDoc = { id: string; title: string; text: string };
const doc = (id: string, text: string): PolicyDoc => ({ id, title: /^#\s*(.+)$/m.exec(text)![1]!.trim(), text });

export const POLICIES: Record<"distributor" | "retail", PolicyDoc[]> = {
  distributor: [doc("discounts", dDiscounts), doc("returns", dReturns), doc("credit-terms", dCredit)],
  retail: [doc("discounts", rDiscounts), doc("returns", rReturns), doc("credit-terms", rCredit)],
};

/** Loads a company's policies and product embeddings with the test embedder, inside the caller's tenant transaction. */
export async function loadCompany(db: pg.Client, orgId: string, profile: "distributor" | "retail"): Promise<void> {
  for (const d of POLICIES[profile]) {
    const split = splitRules(d.text);
    if (!split.ok) throw new Error(split.reason);
    const vectors = await testEmbedder.embed(split.rules.map((r) => r.text));
    await replaceDocument(db, orgId, d.id, d.title, null, split.rules, vectors);
  }
  await embedProducts(db, orgId, testEmbedder, true);
}
