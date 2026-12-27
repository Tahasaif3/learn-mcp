// Reads policies/<profile>/*.txt: one file per document, "# Title" on the first line, then numbered rules.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { splitRules, type Rule } from "../src/search.ts";

export type PolicyFile = { documentId: string; title: string; rules: Rule[] };

export function readPolicies(profile: string): PolicyFile[] {
  const dir = join("policies", profile);
  return readdirSync(dir)
    .filter((f) => f.endsWith(".txt"))
    .sort()
    .map((file) => {
      const text = readFileSync(join(dir, file), "utf8");
      const split = splitRules(text);
      if (!split.ok) throw new Error(`${join(dir, file)}: ${split.reason}`);
      const title = /^#\s*(.+)$/m.exec(text)?.[1]?.trim() ?? file;
      return { documentId: file.replace(/\.txt$/, ""), title, rules: split.rules };
    });
}
