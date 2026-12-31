import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { withDb } from "../src/db";
import { removeCompanies } from "../src/seed";
import type { TestUser } from "./helpers";
import { bindings, companyWithData, wire } from "./wire";

// Step 17, architecture rule A5 (ARCHITECTURE.md): no tool takes a company or a person as input. The shell check
// (scripts/check-architecture.sh) reads the source; this test reads what the server really publishes, so a schema built
// some other way is caught too.

vi.setConfig({ testTimeout: 240_000 });

const companies: string[] = [];
let ann: TestUser;

beforeAll(async () => {
  ann = await companyWithData(companies);
}, 180_000);

afterAll(async () => {
  await withDb(bindings.DATABASE_URL, (db) => removeCompanies(db, companies));
});

const FORBIDDEN = /^(org_?id|company_?id|tenant_?id|user_?id)$/i;

type Schema = { properties?: Record<string, Schema>; items?: Schema; anyOf?: Schema[]; oneOf?: Schema[] };

function names(schema: Schema | undefined, path: string, out: string[]): void {
  if (!schema) return;
  for (const [key, child] of Object.entries(schema.properties ?? {})) {
    if (FORBIDDEN.test(key)) out.push(`${path}.${key}`);
    names(child, `${path}.${key}`, out);
  }
  names(schema.items, `${path}[]`, out);
  for (const s of [...(schema.anyOf ?? []), ...(schema.oneOf ?? [])]) names(s, path, out);
}

describe("A5 no company or person as a tool input", () => {
  it("has no org, company, tenant or user id field in the input of any published tool", async () => {
    const tools = (await wire(ann.token, "tools/list")).result.tools as { name: string; inputSchema: Schema }[];
    expect(tools.length).toBeGreaterThanOrEqual(21);
    const found: string[] = [];
    for (const t of tools) names(t.inputSchema, t.name, found);
    expect(found).toEqual([]);
  });

  it("catches a schema that does name one (the control: the rule can fail)", () => {
    const found: string[] = [];
    names({ properties: { items: { items: { properties: { orgId: {} } } }, email: {} } }, "demo", found);
    expect(found).toEqual(["demo.items[].orgId"]);
  });
});
