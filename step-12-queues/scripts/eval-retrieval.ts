// Measures retrieval: for each question, are the right rule in the top three, and does an off-topic
// question get no answer? In memory (cosine in JavaScript, the same maths as pgvector's <=>).
//
// npm run eval:retrieval            the deterministic test embedder (what CI runs)
// npm run eval:retrieval -- --real  the real model, bge-m3 on Workers AI through your Wrangler login
// Exits 1 if either score falls below the minimum in evals/retrieval.json.
import { readFileSync } from "node:fs";
import { abstainRate, foundRate, scoreRetrieval, type EvalFile } from "../src/retrieval-eval.ts";
import { cosine } from "../src/search.ts";
import { cliEmbedder } from "./cli-embedder.ts";
import { readPolicies } from "./policies.ts";

const real = process.argv.includes("--real");
const file = JSON.parse(readFileSync("evals/retrieval.json", "utf8")) as EvalFile;
const { embedder, dispose } = await cliEmbedder(real);

try {
  const companies = [...new Set(file.questions.map((q) => q.company))];
  const index = new Map<string, { document: string; line: number; vector: number[] }[]>();
  for (const company of companies) {
    const passages = readPolicies(company).flatMap((p) => p.rules.map((r) => ({ document: p.documentId, line: r.line, text: r.text })));
    const vectors = await embedder.embed(passages.map((p) => p.text));
    index.set(company, passages.map((p, i) => ({ document: p.document, line: p.line, vector: vectors[i]! })));
  }

  const result = await scoreRetrieval(
    file.questions,
    async (company, question) => {
      const [q] = await embedder.embed([question]);
      return index
        .get(company)!
        .map((p) => ({ document: p.document, line: p.line, similarity: cosine(q!, p.vector) }))
        .sort((a, b) => b.similarity - a.similarity)
        .slice(0, 3);
    },
    embedder.policyThreshold,
  );

  console.log(`Embedder: ${embedder.name}   threshold: ${embedder.policyThreshold}\n`);
  for (const r of result.rows) {
    const want = r.expect === "abstain" ? "abstain" : `${r.expect.document} #${r.expect.line}`;
    const got = r.kept.length ? `${r.kept[0]!.document} #${r.kept[0]!.line} (${r.kept[0]!.similarity.toFixed(3)})` : `abstained (best ${r.top?.similarity.toFixed(3)})`;
    console.log(`${r.ok ? "ok  " : "MISS"} ${r.question}\n       want ${want}, got ${got}`);
  }
  console.log(`\nFound in the top three: ${result.found}/${result.answerable}`);
  console.log(`Abstained correctly:    ${result.abstained}/${result.offTopic}`);
  console.log(`Lowest similarity of a correct passage: ${result.lowestCorrect.toFixed(3)}   highest similarity on an off-topic question: ${result.highestOffTopic.toFixed(3)}`);
  const pass = foundRate(result) >= file.minimum.found_in_top_three && abstainRate(result) >= file.minimum.abstained_correctly;
  console.log(pass ? "\nPASS" : "\nFAIL: below the minimum in evals/retrieval.json");
  process.exitCode = pass ? 0 : 1;
} finally {
  await dispose();
}
