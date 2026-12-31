import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { withDb } from "../src/db";
import { removeCompanies } from "../src/seed";
import snapshot from "../evals/tools.json";
import prompts from "../evals/prompts.json";
import type { TestUser } from "./helpers";
import { bindings, companyWithData, wire } from "./wire";

// The eval set is only worth running while it describes the server that is really published. This file keeps evals/tools.json (what the
// choice-only run shows the model) equal to the live tools/list, and every prompt's expectation pointing at a tool and a screen that exist.
// A reworded tool description turns this red until the snapshot is regenerated on purpose, and then the evals are run again.

vi.setConfig({ testTimeout: 240_000 });

const companies: string[] = [];
let ann: TestUser;

beforeAll(async () => {
  ann = await companyWithData(companies);
}, 180_000);

afterAll(async () => {
  await withDb(bindings.DATABASE_URL, (db) => removeCompanies(db, companies));
});

type Live = { name: string; description: string; inputSchema: unknown; _meta?: { ui?: { resourceUri?: string } } };
type Prompt = { id: number; persona: string; prompt: string; expect_tool: string; expect_any_of?: string[]; expect_widget?: string };

describe("the eval set matches the server", () => {
  it("has a snapshot equal to the published tools: names, descriptions, input schemas and screens", async () => {
    const live = ((await wire(ann.token, "tools/list")).result.tools as Live[])
      .map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema, widget: t._meta?.ui?.resourceUri?.split("/").pop()?.replace(".html", "") ?? null }))
      .sort((a, b) => a.name.localeCompare(b.name));
    const saved = [...snapshot.tools].sort((a, b) => a.name.localeCompare(b.name));
    expect(saved.map((t) => t.name)).toEqual(live.map((t) => t.name));
    for (const t of live) expect(saved.find((s) => s.name === t.name), `${t.name} changed since evals/tools.json was taken`).toEqual(t);
  });

  it("has 25 prompts with distinct ids, and every expectation names a real tool and the screen it opens", () => {
    const tools = new Map(snapshot.tools.map((t) => [t.name, t.widget]));
    const list = prompts.prompts as Prompt[];
    expect(list).toHaveLength(25);
    expect(new Set(list.map((p) => p.id)).size).toBe(25);
    for (const p of list) {
      expect(["manager", "staff"], `prompt ${p.id}`).toContain(p.persona);
      expect(p.prompt.length, `prompt ${p.id}`).toBeGreaterThan(10);
      for (const name of [p.expect_tool, ...(p.expect_any_of ?? [])]) expect(tools.has(name), `prompt ${p.id}: ${name}`).toBe(true);
      if (p.expect_any_of) expect(p.expect_any_of, `prompt ${p.id}`).toContain(p.expect_tool);
      if (p.expect_widget) expect(tools.get(p.expect_tool), `prompt ${p.id}`).toBe(p.expect_widget);
    }
  });

  it("covers every screen, both kinds of write (with and without a confirmation) and both kinds of person", () => {
    const list = prompts.prompts as Prompt[];
    const covered = new Set(list.map((p) => p.expect_tool));
    for (const t of snapshot.tools.filter((x) => x.widget)) expect(covered.has(t.name), `${t.name} has no eval prompt`).toBe(true);
    for (const name of ["record_stock_movement", "submit_purchase_order", "approve_purchase_order", "invite_member", "confirm_delivery", "upgrade_plan"]) expect(covered.has(name), name).toBe(true);
    expect(new Set(list.map((p) => p.persona))).toEqual(new Set(["manager", "staff"]));
    expect(new Set(list.map((p) => p.expect_widget).filter(Boolean))).toEqual(new Set(["stock-table", "stock-summary", "purchase-orders", "plan-status"]));
  });
});
