import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { withDb } from "../src/db";
import { removeCompanies } from "../src/seed";
import snapshot from "../evals/tools.json";
import prompts from "../evals/prompts.json";
import dashboard from "../evals/dashboard-prompts.json";
import billing from "../evals/billing-prompts.json";
import type { TestUser } from "./helpers";
import { bindings, companyWithData, wire } from "./wire";

// Step 17: the eval set is only worth running while it describes the server that is really published. This file keeps
// evals/tools.json (what the choice-only run shows the model) equal to the live tools/list, and every prompt's
// expectation pointing at a tool and a widget that exist. A reworded tool description turns this red until the snapshot
// is regenerated on purpose, and then the evals are run again.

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

describe("the eval set matches the server", () => {
  it("has a snapshot equal to the published tools: names, descriptions, input schemas and widgets", async () => {
    const live = ((await wire(ann.token, "tools/list")).result.tools as Live[])
      .map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema, widget: t._meta?.ui?.resourceUri?.split("/").pop()?.replace(".html", "") ?? null }))
      .sort((a, b) => a.name.localeCompare(b.name));
    const saved = [...snapshot.tools].sort((a, b) => a.name.localeCompare(b.name));
    expect(saved.map((t) => t.name)).toEqual(live.map((t) => t.name));
    for (const t of live) expect(saved.find((s) => s.name === t.name), `${t.name} changed since evals/tools.json was taken`).toEqual(t);
  });

  it("has 30 prompts with distinct ids, and every expectation names a real tool and a real widget", () => {
    const tools = new Map(snapshot.tools.map((t) => [t.name, t.widget]));
    expect(prompts.prompts).toHaveLength(30);
    expect(new Set(prompts.prompts.map((p) => p.id)).size).toBe(30);
    for (const p of prompts.prompts as { id: number; persona: string; prompt: string; expect_tool: string; expect_any_of?: string[]; expect_widget?: string }[]) {
      expect(["manager", "staff"], `prompt ${p.id}`).toContain(p.persona);
      expect(p.prompt.length, `prompt ${p.id}`).toBeGreaterThan(10);
      for (const name of [p.expect_tool, ...(p.expect_any_of ?? [])]) expect(tools.has(name), `prompt ${p.id}: ${name}`).toBe(true);
      if (p.expect_any_of) expect(p.expect_any_of, `prompt ${p.id}`).toContain(p.expect_tool);
      // a prompt that expects a widget expects the tool that opens that widget
      if (p.expect_widget) expect(tools.get(p.expect_tool), `prompt ${p.id}`).toBe(p.expect_widget);
    }
  });

  it("covers the tools that matter: every widget tool and both kinds of write (with and without a confirmation)", () => {
    const covered = new Set([...(prompts.prompts as { expect_tool: string }[]), ...(dashboard.prompts as { expect_tool: string }[]), ...(billing.prompts as { expect_tool: string }[])].map((p) => p.expect_tool));
    for (const t of snapshot.tools.filter((x) => x.widget)) expect(covered.has(t.name), `${t.name} has no eval prompt`).toBe(true);
    for (const name of ["create_order", "invite_member", "remove_member", "bulk_import_orders", "approve_report"]) expect(covered.has(name), name).toBe(true);
  });

  it("has 6 billing prompts, each naming a real tool and the widget that tool opens, and one that must not pick a plan tool", () => {
    const tools = new Map(snapshot.tools.map((t) => [t.name, t.widget]));
    const list = billing.prompts as { id: number; expect_tool: string; expect_widget?: string }[];
    expect(list).toHaveLength(6);
    expect(new Set(list.map((p) => p.id)).size).toBe(6);
    for (const p of list) {
      expect(tools.has(p.expect_tool), `billing prompt ${p.id}: ${p.expect_tool}`).toBe(true);
      expect(p.expect_widget ?? null, `billing prompt ${p.id}`).toBe(tools.get(p.expect_tool) ?? null);
    }
    expect(list.some((p) => !p.expect_tool.endsWith("_plan"))).toBe(true);
  });

  it("has 20 dashboard prompts, each naming a real tool and the widget that tool opens, and the widget tools of Step 19 are all asked for", () => {
    const tools = new Map(snapshot.tools.map((t) => [t.name, t.widget]));
    const list = dashboard.prompts as { id: number; persona: string; prompt: string; expect_tool: string; expect_any_of?: string[]; expect_widget?: string }[];
    expect(list).toHaveLength(20);
    expect(new Set(list.map((p) => p.id)).size).toBe(20);
    for (const p of list) {
      expect(["manager", "staff"], `dashboard prompt ${p.id}`).toContain(p.persona);
      for (const name of [p.expect_tool, ...(p.expect_any_of ?? [])]) expect(tools.has(name), `dashboard prompt ${p.id}: ${name}`).toBe(true);
      if (p.expect_any_of) expect(p.expect_any_of).toContain(p.expect_tool);
      if (p.expect_widget) expect(tools.get(p.expect_tool), `dashboard prompt ${p.id}`).toBe(p.expect_widget);
    }
    // every dashboard screen has at least two prompts that should open it, so a model that never picks one shows up
    for (const w of ["kpi-dashboard", "sales-chart"]) expect(list.filter((p) => p.expect_widget === w).length, w).toBeGreaterThanOrEqual(2);
  });
});
