import { describe, expect, it } from "vitest";
import { DIMENSIONS, checkVectors, embedderFor, testEmbedder, testVector, workersAiEmbedder } from "../src/embedder";
import { abstainRate, foundRate, scoreRetrieval } from "../src/retrieval-eval";
import { MAX_RULES, cosine, splitRules, toVector } from "../src/search";

describe("splitting a document into one passage per rule", () => {
  it("makes one passage per numbered rule and keeps the rule's own number", () => {
    const r = splitRules("# Returns\n1. Unopened goods come back in 30 days.\n\n3) Perishable goods cannot be returned.");
    expect(r).toEqual({ ok: true, rules: [{ line: 1, text: "Unopened goods come back in 30 days." }, { line: 3, text: "Perishable goods cannot be returned." }] });
  });
  it("joins a continuation line onto the rule above it", () => {
    const r = splitRules("1. A rule that\ncontinues here.\n2. Next.");
    expect(r.ok && r.rules[0]!.text).toBe("A rule that continues here.");
  });
  it("refuses text with no rules, text before the first rule, repeated numbers and too many rules", () => {
    expect(splitRules("   \n# Only a heading")).toMatchObject({ ok: false });
    expect(splitRules("Some intro\n1. Rule")).toMatchObject({ ok: false });
    expect(splitRules("1. One\n1. Again")).toMatchObject({ ok: false, reason: expect.stringContaining("twice") });
    const many = Array.from({ length: MAX_RULES + 1 }, (_, i) => `${i + 1}. rule`).join("\n");
    expect(splitRules(many)).toMatchObject({ ok: false, reason: expect.stringContaining("Too many") });
  });
  it("refuses a document that is too large, and says to split it", () => {
    const big = splitRules("1. " + "x".repeat(20_001));
    expect(big).toMatchObject({ ok: false, reason: expect.stringContaining("too large") });
  });
});

describe("embedding", () => {
  it("fails loudly unless every vector has 1,024 numbers", () => {
    expect(() => checkVectors([[1, 2, 3]], 1)).toThrow(/1024 numbers/);
    expect(() => checkVectors([], 1)).toThrow(/expected 1 vectors/);
    expect(() => checkVectors([new Array(DIMENSIONS).fill(Number.NaN)], 1)).toThrow();
    expect(checkVectors([new Array(DIMENSIONS).fill(0.1)], 1)).toHaveLength(1);
  });
  it("rejects a model answer of the wrong size, so a wrong model can never be stored", async () => {
    const wrongModel = workersAiEmbedder({ run: async () => ({ data: [[0.1, 0.2]] }) });
    await expect(wrongModel.embed(["hello"])).rejects.toThrow(/1024 numbers/);
  });
  it("gives the test embedder 1,024 unit-length numbers, the same every time", async () => {
    const [a] = await testEmbedder.embed(["Discounts above 10% need approval"]);
    expect(a).toHaveLength(DIMENSIONS);
    expect(a).toEqual(testVector("Discounts above 10% need approval"));
    expect(cosine(a!, a!)).toBeCloseTo(1, 6);
  });
  it("puts related text closer than unrelated text", () => {
    const q = testVector("discount approval");
    expect(cosine(q, testVector("Discounts above 10% need approval"))).toBeGreaterThan(cosine(q, testVector("Refunds go to the original payment method")));
  });
  it("formats a vector the way pgvector reads it", () => {
    expect(toVector([0.5, -1, 0])).toBe("[0.5,-1,0]");
  });
  it("uses the test embedder only when EMBEDDER=test, and otherwise needs the AI binding", () => {
    expect(embedderFor({ EMBEDDER: "test" }).name).toBe("test");
    expect(() => embedderFor({})).toThrow(/AI binding/);
    expect(embedderFor({ AI: { run: async () => ({}) } }).name).toBe("bge-m3");
  });
});

describe("the retrieval score can fail", () => {
  const questions = [
    { company: "c", question: "q1", expect: { document: "d", line: 1 } },
    { company: "c", question: "q2", expect: "abstain" as const },
  ];
  it("passes when the right rule comes back and the off-topic question gets nothing", async () => {
    const r = await scoreRetrieval(questions, async (_c, q) => (q === "q1" ? [{ document: "d", line: 1, similarity: 0.9 }] : []), 0.5);
    expect([foundRate(r), abstainRate(r)]).toEqual([1, 1]);
  });
  it("fails when retrieval is broken: wrong rule, answers everything, or below the threshold", async () => {
    const wrong = await scoreRetrieval(questions, async () => [{ document: "other", line: 9, similarity: 0.9 }], 0.5);
    expect([foundRate(wrong), abstainRate(wrong)]).toEqual([0, 0]); // wrong passage, and it never abstains
    const low = await scoreRetrieval(questions, async () => [{ document: "d", line: 1, similarity: 0.3 }], 0.5);
    expect(foundRate(low)).toBe(0); // a correct passage under the threshold is a miss
  });
});
