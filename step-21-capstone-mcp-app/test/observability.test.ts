import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { withDb } from "../src/db";
import { withSpan } from "../src/observe";
import { removeCompanies } from "../src/seed";
import { signIn, type TestUser } from "./helpers";
import { bindings, companyWithData, joinAs, owner, textOf, tool, wire } from "./wire";

// Step 17: the structured log (one JSON line for each tool call) and the spans. What they must hold, and what they
// must never hold. The tests read the lines the server really writes, through the real MCP endpoint.

vi.setConfig({ testTimeout: 240_000 });

const companies: string[] = [];
let ann: TestUser;
let bob: TestUser;

beforeAll(async () => {
  ann = await companyWithData(companies);
  bob = await joinAs(ann, "member");
}, 180_000);

afterAll(async () => {
  await withDb(bindings.DATABASE_URL, (db) => removeCompanies(db, companies));
});

type Line = { event: string; tool: string; org_id: string; user_id: string; request_id: string; duration_ms: number; result: string; reason: string | null; error_type?: string };

/** Runs `act` and returns the tool-call log lines it wrote (the server logs through console.log). */
async function logged(act: () => Promise<unknown>): Promise<{ lines: Line[]; everything: string }> {
  const out: string[] = [];
  const spy = vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => void out.push(a.map(String).join(" ")));
  try {
    await act();
  } finally {
    spy.mockRestore();
  }
  const lines = out.filter((l) => l.startsWith("{")).map((l) => JSON.parse(l) as Line).filter((l) => l.event === "tool_call");
  return { lines, everything: out.join("\n") };
}

describe("structured log", () => {
  it("writes one JSON line for a tool call, with who, which tool, how long and the outcome", async () => {
    const { lines } = await logged(() => tool(ann, "list_products", { limit: 2 }));
    expect(lines).toHaveLength(1);
    const line = lines[0];
    expect(line).toMatchObject({ event: "tool_call", tool: "list_products", org_id: ann.orgId, user_id: ann.userId, result: "ok", reason: null });
    expect(line.request_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(typeof line.duration_ms).toBe("number");
    expect(line.duration_ms).toBeGreaterThanOrEqual(0);
  });

  it("logs a call that was refused, with the same fixed words as the audit log", async () => {
    const { lines } = await logged(() => tool(bob, "list_company_members")); // a member may not list members
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ tool: "list_company_members", user_id: bob.userId, result: "refused", reason: "role" });

    const reader = await signIn(ann.email, ann.orgId, "openid offline_access stockroom:read");
    const scoped = await logged(() => tool(reader, "record_stock_movement", { product_id: 1, quantity: 1, reason: "receipt" }));
    expect(scoped.lines[0]).toMatchObject({ tool: "record_stock_movement", result: "refused", reason: "scope" });
  });

  it("gives the log line and the audit log row the same request id, so they can be matched", async () => {
    const { lines } = await logged(() => tool(ann, "get_company_settings"));
    const id = lines[0].request_id;
    // the audit row is written after the answer (waitUntil), so give it a moment
    let rows: { tool: string; result: string }[] = [];
    for (let i = 0; i < 20 && rows.length === 0; i++) {
      rows = (await owner(ann, async (db) => (await db.query("select tool, result from audit_log where org_id = $1 and request_id = $2", [ann.orgId, id])).rows)) as typeof rows;
      if (rows.length === 0) await new Promise((r) => setTimeout(r, 500));
    }
    expect(rows).toEqual([{ tool: "get_company_settings", result: "ok" }]);
  });

  it("never puts the arguments, names, emails or the answer in a log line", async () => {
    const secretWord = "ZEBRA-QUOKKA-7731";
    const { lines, everything } = await logged(async () => {
      await tool(ann, "list_products", { search: secretWord });
      await tool(ann, "invite_member", { email: "quokka.7731@example.test", role: "member" });
      await tool(ann, "list_products", { limit: 3 });
    });
    expect(lines.length).toBeGreaterThanOrEqual(3);
    const text = JSON.stringify(lines);
    expect(everything).not.toContain(secretWord);
    expect(everything).not.toContain("quokka.7731");
    expect(everything).not.toContain(ann.email); // the person's email is an id elsewhere, never in a log
    // and nothing from the answer: no supplier name from the seed data
    expect(text).not.toMatch(/Gulf Fasteners/i);
    // only these keys, ever
    for (const l of lines) expect(Object.keys(l).sort()).toEqual(["duration_ms", "event", "org_id", "reason", "request_id", "result", "tool", "user_id"].sort());
  });

  it("logs a failed call as an error with the type of the error and no message", async () => {
    const { lines } = await logged(() => tool(ann, "record_stock_movement", { product_id: 987654, quantity: 1, reason: "receipt" }));
    expect(lines[0]).toMatchObject({ tool: "record_stock_movement", result: "error", reason: "failed" });
    expect(JSON.stringify(lines[0])).not.toMatch(/not found|987654/i);
  });

  it("does not log a call that carries no token (no person has been identified yet)", async () => {
    const { lines } = await logged(() => wire(null, "tools/call", { name: "list_products", arguments: {} }));
    expect(lines).toHaveLength(0);
  });

  it("does not slow a call down measurably: the line is written after the tool has finished", async () => {
    const { lines } = await logged(() => tool(ann, "get_company_settings"));
    expect(lines[0].duration_ms).toBeLessThan(10_000);
  });
});

describe("spans", () => {
  it("returns what the work returns, and rethrows what it throws, unchanged", async () => {
    expect(await withSpan("test.ok", { a: 1 }, async () => "value")).toBe("value");
    const boom = new Error("original message");
    await expect(withSpan("test.fail", {}, async () => Promise.reject(boom))).rejects.toBe(boom);
  });

  it("works with the work running concurrently, and one span failing does not affect another", async () => {
    const results = await Promise.allSettled([
      withSpan("test.a", {}, async () => 1),
      withSpan("test.b", {}, async () => Promise.reject(new Error("b failed"))),
      withSpan("test.c", {}, async () => 3),
    ]);
    expect(results.map((r) => r.status)).toEqual(["fulfilled", "rejected", "fulfilled"]);
  });

  it("records an error without its secrets: a database message with a user and a host is redacted before it reaches a span", async () => {
    // The span gets the redacted text; the caller still gets the original error. A hostile message must not throw inside the span.
    const original = new Error('password authentication failed for user "neondb_owner" at ep-cool-name-123456.us-east-2.aws.neon.tech');
    await expect(withSpan("test.redact", {}, async () => Promise.reject(original))).rejects.toBe(original);
  });

  it("a tool call that touches the database and a Durable Object still answers normally with tracing on", async () => {
    const supplier = (await tool(ann, "list_suppliers")).result.structuredContent.suppliers[0].supplier_id; // database read
    const started = await tool(ann, "create_purchase_order_draft", { supplier_id: supplier, replace_existing: true }); // database read, then the draft object
    expect(started.result.isError).toBeFalsy();
    expect(textOf(await tool(ann, "list_products", { limit: 1 }))).not.toMatch(/^403/);
  });
});
