// Scores retrieval against a fixed question set. Pure logic, no database and no network, so the
// same function scores the real tool in CI (test/retrieval.test.ts) and the real model by hand
// (npm run eval:retrieval -- --real).

export type Expect = { document: string; line: number } | "abstain";
export type EvalQuestion = { company: string; question: string; expect: Expect };
export type EvalFile = { minimum: { found_in_top_three: number; abstained_correctly: number }; questions: EvalQuestion[] };
export type Ranked = { document: string; line: number; similarity: number };

export type EvalResult = {
  found: number;
  answerable: number;
  abstained: number;
  offTopic: number;
  /** For each question: what the search returned after the threshold, and whether that was right. */
  rows: { question: string; expect: Expect; top: Ranked | undefined; kept: Ranked[]; ok: boolean }[];
  /** Lowest similarity of a correct passage, and highest similarity of any hit for an off-topic question. Used to choose the threshold. */
  lowestCorrect: number;
  highestOffTopic: number;
};

/**
 * `search` returns the top three passages for a question in a company, best first, with their
 * similarity. Anything under `threshold` is dropped, exactly as the tool does, so a correct
 * passage that scores too low counts as a miss, and an off-topic question must leave nothing.
 */
export async function scoreRetrieval(
  questions: EvalQuestion[],
  search: (company: string, question: string) => Promise<Ranked[]>,
  threshold: number,
): Promise<EvalResult> {
  const result: EvalResult = { found: 0, answerable: 0, abstained: 0, offTopic: 0, rows: [], lowestCorrect: 1, highestOffTopic: 0 };
  for (const q of questions) {
    const top3 = await search(q.company, q.question);
    const kept = top3.filter((h) => h.similarity >= threshold);
    if (q.expect === "abstain") {
      result.offTopic++;
      result.highestOffTopic = Math.max(result.highestOffTopic, top3[0]?.similarity ?? 0);
      const ok = kept.length === 0;
      if (ok) result.abstained++;
      result.rows.push({ question: q.question, expect: q.expect, top: top3[0], kept, ok });
    } else {
      result.answerable++;
      const want = q.expect;
      const right = top3.find((h) => h.document === want.document && h.line === want.line);
      if (right) result.lowestCorrect = Math.min(result.lowestCorrect, right.similarity);
      const ok = kept.some((h) => h.document === want.document && h.line === want.line);
      if (ok) result.found++;
      result.rows.push({ question: q.question, expect: q.expect, top: top3[0], kept, ok });
    }
  }
  return result;
}

export const foundRate = (r: EvalResult) => (r.answerable ? r.found / r.answerable : 1);
export const abstainRate = (r: EvalResult) => (r.offTopic ? r.abstained / r.offTopic : 1);
