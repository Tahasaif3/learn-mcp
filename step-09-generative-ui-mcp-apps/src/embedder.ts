// Turns text into vectors. Two embedders share one interface:
//
//   bge-m3  The real model, on Workers AI through the `AI` binding. 1,024 numbers per text.
//   test    A deterministic stand-in for unit tests and CI, so they need no network and no
//           Cloudflare login. It is lexical (shared words, not meaning), so it can only be
//           trusted to test the plumbing: ranking, thresholds, isolation. Retrieval quality is
//           measured with the real model (npm run eval:retrieval -- --real).
//
// The passages and the question MUST be embedded by the same model. Vectors from two models live
// in different spaces: even when both have 1,024 numbers, their distances mean nothing together.

export const DIMENSIONS = 1024;
export const MODEL = "@cf/baai/bge-m3";

export type Embedder = {
  name: "bge-m3" | "test";
  /** Lowest cosine similarity at which a policy passage counts as an answer. Below it, abstain. */
  policyThreshold: number;
  /** Same, for a product description. */
  productThreshold: number;
  embed: (texts: string[]) => Promise<number[][]>;
};

type AiLike = { run: (model: string, input: unknown) => Promise<unknown> };
export type EmbedEnv = { AI?: AiLike; EMBEDDER?: string };

/** Fails loudly unless there is one vector per text and each has exactly 1,024 finite numbers. */
export function checkVectors(vectors: unknown, expected: number): number[][] {
  if (!Array.isArray(vectors) || vectors.length !== expected) {
    throw new Error(`Embedding failed: expected ${expected} vectors, got ${Array.isArray(vectors) ? vectors.length : "none"}.`);
  }
  for (const v of vectors) {
    if (!Array.isArray(v) || v.length !== DIMENSIONS || !v.every((n) => typeof n === "number" && Number.isFinite(n))) {
      throw new Error(`Embedding failed: every vector must have ${DIMENSIONS} numbers, got ${Array.isArray(v) ? v.length : typeof v}.`);
    }
  }
  return vectors as number[][];
}

const BATCH = 32;

// The thresholds below were chosen by running the question set with each embedder (see NOTES.md).
const BGE_POLICY_THRESHOLD = 0.6; // correct passages scored 0.677 or more; the best off-topic score was 0.498
const BGE_PRODUCT_THRESHOLD = 0.55; // looser: a loosely related product costs little, a wrong policy costs a lot

export function workersAiEmbedder(ai: AiLike): Embedder {
  return {
    name: "bge-m3",
    policyThreshold: BGE_POLICY_THRESHOLD,
    productThreshold: BGE_PRODUCT_THRESHOLD,
    async embed(texts) {
      const out: number[][] = [];
      for (let i = 0; i < texts.length; i += BATCH) {
        const batch = texts.slice(i, i + BATCH);
        const result = (await ai.run(MODEL, { text: batch })) as { data?: unknown };
        out.push(...checkVectors(result?.data, batch.length));
      }
      return out;
    },
  };
}

const STOP = new Set(
  "a an the of to in on at for and or is are was were be can i we you my our your it its this that with from by as do does how what who which when where may must any will have has not no up".split(" "),
);

/** Lowercase words, stop words dropped, each cut to five letters so "approve" and "approval" meet. */
function tokens(text: string): string[] {
  return (text.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((w) => !STOP.has(w)).map((w) => (/^\d+$/.test(w) ? w : w.slice(0, 5)));
}

function hash(word: string): number {
  let h = 2166136261;
  for (let i = 0; i < word.length; i++) h = Math.imul(h ^ word.charCodeAt(i), 16777619);
  return (h >>> 0) % DIMENSIONS;
}

export function testVector(text: string): number[] {
  const v = new Array<number>(DIMENSIONS).fill(0);
  for (const w of tokens(text)) v[hash(w)]! += 1;
  const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
  return v.map((x) => x / norm);
}

export const testEmbedder: Embedder = {
  name: "test",
  policyThreshold: 0.2,
  productThreshold: 0.2,
  embed: async (texts) => texts.map(testVector),
};

/** Picks the embedder for this Worker. The test embedder only runs when EMBEDDER=test is set, which production never sets. */
export function embedderFor(env: EmbedEnv): Embedder {
  if (env.EMBEDDER === "test") return testEmbedder;
  if (!env.AI) throw new Error("Search needs the AI binding, and it is not configured.");
  return workersAiEmbedder(env.AI);
}
