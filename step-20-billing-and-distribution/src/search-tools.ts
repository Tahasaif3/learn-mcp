import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Embedder } from "./embedder";
import type { TenantData } from "./router";
import { nearestPassages, nearestProducts, replaceDocument, splitRules } from "./search";
import { isAdmin, type TenantContext } from "./tenant";
import { clean } from "./untrusted";
import { describeError } from "./redact";

// Search by meaning. No tool here takes a company or user ID: the company is the one in the
// verified token, set on the transaction by the tenant router, so a search can only ever see
// that company's passages and products.

const failure = (text: string) => ({ isError: true as const, content: [{ type: "text" as const, text }] });

const round = (n: number) => Math.round(n * 1000) / 1000;

export function registerSearchTools(server: McpServer, ctx: TenantContext, data: TenantData, embedder: Embedder): void {
  server.registerTool(
    "search_sales_policy",
    {
      title: "Search sales policy",
      description:
        "Search your company's own sales policies (discounts, returns, credit terms and any document an admin added) by meaning, using the user's own words. Returns up to three rules, each with its document and rule number and a similarity score. If nothing is close enough it returns abstained: true and no rules: then tell the user the policies do not cover the question, and do not guess an answer. When you answer, cite the document and rule number you used. Read-only.",
      inputSchema: z.strictObject({
        question: z.string().min(3).max(500).describe("The question, in the user's own words."),
      }),
      outputSchema: z.object({
        abstained: z.boolean(),
        message: z.string(),
        passages: z.array(z.object({ document: z.string(), title: z.string(), line: z.number(), text: z.string(), similarity: z.number() })),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ question }) => {
      let vector: number[];
      try {
        [vector] = await embedder.embed([question]);
      } catch (error) {
        console.error("Embedding failed:", describeError(error));
        return failure("Search is unavailable right now. Try again in a moment.");
      }
      const hits = await data.run((db) => nearestPassages(db, ctx.orgId, vector!));
      const found = hits.filter((h) => h.similarity >= embedder.policyThreshold);
      if (found.length === 0) {
        const message = "No policy is close enough to this question. Tell the user the company's policies do not cover it. Do not guess.";
        return { content: [{ type: "text", text: message }], structuredContent: { abstained: true, message, passages: [] } };
      }
      const passages = found.map((h) => ({ document: h.document_id, title: h.title, line: h.line, text: h.text, similarity: round(h.similarity) }));
      const message = "Answer from these rules only, and cite the document and rule number.";
      return {
        content: [
          { type: "text", text: `${message}\n\n${passages.map((p) => `[${p.document}, rule ${p.line}] (${p.similarity}) ${clean(p.text, 500)}`).join("\n")}` },
        ],
        structuredContent: { abstained: false, message, passages },
      };
    },
  );

  server.registerTool(
    "find_products",
    {
      title: "Find products by meaning",
      description:
        "Find your company's products by what they are for, from their descriptions, in the user's own words (for example \"something to write with\" or \"a drink for breakfast\"). Returns up to five products with product id, name, price and a similarity score, or none if nothing is close. Use it whenever the user asks which product to buy, stock, sell or recommend for a need, even a general one such as packing, gifts or office use: the answer must be a product from this catalogue, so do not answer that from general knowledge. Cite the product names you use. Read-only.",
      inputSchema: z.strictObject({
        description: z.string().min(3).max(300).describe("What the user is looking for, in their own words."),
      }),
      outputSchema: z.object({
        products: z.array(z.object({ product_id: z.number(), name: z.string(), description: z.string(), list_price: z.number(), similarity: z.number() })),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ description }) => {
      let vector: number[];
      try {
        [vector] = await embedder.embed([description]);
      } catch (error) {
        console.error("Embedding failed:", describeError(error));
        return failure("Search is unavailable right now. Try again in a moment.");
      }
      const hits = await data.run((db) => nearestProducts(db, ctx.orgId, vector!));
      const products = hits.filter((h) => h.similarity >= embedder.productThreshold).map((h) => ({ ...h, similarity: round(h.similarity) }));
      return {
        content: [
          {
            type: "text",
            text: products.length
              ? products.map((p) => `#${p.product_id} ${clean(p.name, 120)} (${p.list_price}) - ${clean(p.description, 300)}`).join("\n")
              : "No product description is close enough to this request.",
          },
        ],
        structuredContent: { products },
      };
    },
  );

  server.registerTool(
    "add_policy_document",
    {
      title: "Add or replace a policy document",
      description:
        "Add a policy document for your company, or replace its earlier version. Write one numbered rule per line (\"1. ...\", \"2. ...\"); each rule becomes one searchable passage, cited by its number. Replaces the whole earlier version of the same document_id for your company only. Only a company admin may use it; members get a 403 error. Documents over 20,000 characters or 60 rules are refused: split them.",
      inputSchema: z.strictObject({
        document_id: z.string().max(41).regex(/^[a-z0-9][a-z0-9-]{1,40}$/, "Use lowercase letters, digits and dashes, such as returns or credit-terms.").describe("A short name for the document, such as returns."),
        title: z.string().min(1).max(120),
        text: z.string().min(1).max(200_000).describe("The rules, one per line, each starting with its number."),
      }),
      outputSchema: z.object({ document: z.string(), rules: z.number(), replaced: z.boolean() }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ document_id, title, text }) => {
      if (!isAdmin(ctx)) return failure("403 Forbidden: only a company admin can add policy documents. Ask an admin of your company.");
      const split = splitRules(text);
      if (!split.ok) return failure(split.reason);
      let vectors: number[][];
      try {
        vectors = await embedder.embed(split.rules.map((r) => r.text));
      } catch (error) {
        console.error("Embedding failed:", describeError(error));
        return failure("Could not embed the document right now, so nothing was changed. Try again in a moment.");
      }
      const replaced = await data.run(async (db) => {
        const { rows } = await db.query("select 1 from policy_documents where org_id = $1 and document_id = $2", [ctx.orgId, document_id]);
        await replaceDocument(db, ctx.orgId, document_id, title, ctx.userId, split.rules, vectors);
        return rows.length > 0;
      });
      return {
        content: [{ type: "text", text: `${replaced ? "Replaced" : "Added"} ${document_id} with ${split.rules.length} searchable rules.` }],
        structuredContent: { document: document_id, rules: split.rules.length, replaced },
      };
    },
  );
}
