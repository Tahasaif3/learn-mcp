import { env } from "cloudflare:workers";
import { forTenant, withDb } from "../src/db";
import { EVENTS_EXTENSION } from "../src/events";
import { TASKS_EXTENSION } from "../src/tasks";
import { seedCompany } from "../src/seed";
import { givePlan, send, signIn, type TestUser } from "./helpers";

// Shared by the Step 16 security tests: wire-format requests (the 2026 request format) and company setup.

export const bindings = env as unknown as { DB: D1Database; DATABASE_URL: string; CONNECTOR_DATABASE_URL: string; ENTERPRISE_DATABASE_URL: string };

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Reply = { status: number; result?: any; error?: { code: number; message: string; data?: any } };
let wireId = 9000;

export async function wire(token: string | null, method: string, params: Record<string, unknown> = {}, extra: Record<string, string> = {}, elicitation = false): Promise<Reply & { headers: Headers }> {
  // The name header is the tool or event name, or the task id.
  const name = method === "tools/call" || method === "events/poll" ? params.name : method.startsWith("tasks/") ? params.taskId : undefined;
  const res = await send("/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      "mcp-protocol-version": "2026-07-28",
      "mcp-method": method,
      ...(name ? { "mcp-name": String(name) } : {}),
      ...extra,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: wireId++,
      method,
      params: {
        ...params,
        _meta: { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientInfo": { name: "security-test", version: "1.0.0" }, "io.modelcontextprotocol/clientCapabilities": { ...(elicitation ? { elicitation: { form: {} } } : {}), extensions: { [EVENTS_EXTENSION]: {}, [TASKS_EXTENSION]: {} } } },
      },
    }),
  });
  const text = await res.text();
  const body = text.startsWith("{") ? text : text.split("\n").find((l) => l.startsWith("data:"))?.slice(5).trim();
  return { status: res.status, headers: res.headers, ...(body ? JSON.parse(body) : {}) };
}

export const tool = (u: Pick<TestUser, "token">, name: string, args: Record<string, unknown> = {}) => wire(u.token, "tools/call", { name, arguments: args });
/** The text a tool answered with (its first content block). */
export const textOf = (r: Reply) => (r.result?.content?.[0]?.text ?? "") as string;

export const owner = <T>(u: { orgId: string }, work: Parameters<typeof forTenant<T>>[2]) => forTenant(bindings.DATABASE_URL, u.orgId, work);
export const connector = <T>(u: { orgId: string }, work: Parameters<typeof forTenant<T>>[2]) => forTenant(bindings.CONNECTOR_DATABASE_URL, u.orgId, work);

/** A new company (its owner is an admin), with sales data seeded. Add its id to `companies` for clean-up. */
export async function companyWithData(companies: string[]): Promise<TestUser> {
  const u = await signIn();
  companies.push(u.orgId);
  await withDb(bindings.DATABASE_URL, (db) => seedCompany(db, u.orgId));
  // These suites start reports and imports freely: Team, so the Free plan's small heavy limit and its "are you sure" question stay out of the way.
  await givePlan(u.orgId, "team");
  return u;
}

/** Another person who joins the owner's company with the given role, signed in to that company. */
export async function joinAs(o: TestUser, role: "admin" | "member", scope?: string): Promise<TestUser> {
  const user = await signIn();
  await bindings.DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, ?4, ?5)").bind(crypto.randomUUID(), o.orgId, user.userId, role, new Date().toISOString()).run();
  return signIn(user.email, o.orgId, scope);
}
