import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withDb } from "../src/db";
import { removeCompanies } from "../src/seed";
import { client, type TestUser } from "./helpers";
import { bindings, companyWithData } from "./wire";

// The screens (MCP Apps). Four of them, each for one kind of question; each tool that fills one names it, so the model chooses the screen
// from the question. They hold no company data (the same HTML for everyone) and only show: no screen can order or approve.

const companies: string[] = [];
let a: TestUser;
beforeAll(async () => {
  a = await companyWithData(companies);
}, 180_000);
afterAll(async () => {
  await withDb(bindings.DATABASE_URL, (db) => removeCompanies(db, companies));
}, 120_000);

const SCREENS = ["stock-table", "purchase-orders", "stock-summary", "plan-status"];

describe("the screens", () => {
  it("are listed as ui:// resources, four in all", async () => {
    const res = (await client(a).rpc("resources/list")).result.resources as { uri: string }[];
    const uis = res.map((r) => r.uri).filter((u) => u.startsWith("ui://"));
    expect(uis.sort()).toEqual(SCREENS.map((s) => `ui://stockroom/${s}.html`).sort());
  });

  it("are chosen by the tools: each question's tool names its screen", async () => {
    const tools = (await client(a).rpc("tools/list")).result.tools as { name: string; _meta?: { ui?: { resourceUri?: string } } }[];
    const screenOf = (n: string) => tools.find((t) => t.name === n)?._meta?.ui?.resourceUri;
    expect(screenOf("list_products")).toBe("ui://stockroom/stock-table.html");
    expect(screenOf("list_low_stock")).toBe("ui://stockroom/stock-table.html");
    expect(screenOf("get_inventory_kpis")).toBe("ui://stockroom/stock-summary.html");
    expect(screenOf("show_po_draft")).toBe("ui://stockroom/purchase-orders.html");
    expect(screenOf("get_purchase_order_status")).toBe("ui://stockroom/purchase-orders.html");
    expect(screenOf("get_my_plan")).toBe("ui://stockroom/plan-status.html");
    // A tool that changes things opens no screen: the model reports the result in words.
    expect(screenOf("approve_purchase_order")).toBeUndefined();
    expect(screenOf("submit_purchase_order")).toBeUndefined();
  });

  it("are served as self-contained HTML with no company data, no network access and no raw HTML rendering", async () => {
    for (const s of SCREENS) {
      const read = await client(a).rpc("resources/read", { uri: `ui://stockroom/${s}.html` });
      const html = read.result.contents[0].text as string;
      expect(html).toContain("<div id=\"root\">");
      expect(html).not.toContain(a.orgId);
      expect(html).not.toMatch(/document\.write\(/); // the screens' own source is checked for raw HTML in security.test.ts (React itself names dangerouslySetInnerHTML)
      expect(JSON.stringify(read.result.contents[0]._meta ?? {})).not.toMatch(/connectDomains|resourceDomains/);
    }
  });
});
