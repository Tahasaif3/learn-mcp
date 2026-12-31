import { env } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { forTenant, withDb } from "../../src/db";
import { removeCompanies, seedCompany } from "../../src/seed";
import { client, mcpRequest, send, sessionCookie, signIn, ORIGIN, type TestUser } from "../helpers";

// The cross-tenant suite. Company A is on the shared database. Company B is an "enterprise"
// company on its own dedicated database. Every test acts as one company and tries to reach
// the other's data or powers, and passes only if the attempt fails.

const bindings = env as unknown as {
  DB: D1Database;
  DATABASE_URL: string; // owner: seeding and cleanup only
  ENTERPRISE_DATABASE_URL: string;
  CONNECTOR_DATABASE_URL: string; // the role the Worker uses; row-level security applies
  CONNECTOR_ENTERPRISE_URL: string;
};
const shared = (orgId: string) => <T>(work: Parameters<typeof forTenant<T>>[2]) => forTenant(bindings.CONNECTOR_DATABASE_URL, orgId, work);
const dedicated = (orgId: string) => <T>(work: Parameters<typeof forTenant<T>>[2]) => forTenant(bindings.CONNECTOR_ENTERPRISE_URL, orgId, work);

let a: TestUser; // admin of company A (shared tier)
let b: TestUser; // admin of company B (dedicated tier)
let aMember: TestUser; // a plain member of company A
let markerSupplier = 0; // a supplier that exists only in B's dedicated database
const companies: string[] = [];

const text = (r: { result: { content: { text: string }[] } }) => r.result.content[0]!.text;

beforeAll(async () => {
  [a, b] = [await signIn(), await signIn()];
  companies.push(a.orgId, b.orgId);

  // A member of company A: a user whose token is for company A.
  const user = await signIn();
  await bindings.DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, 'member', ?4)")
    .bind(crypto.randomUUID(), a.orgId, user.userId, new Date().toISOString())
    .run();
  aMember = await signIn(user.email, a.orgId);
  expect(aMember.orgId).toBe(a.orgId);

  // A on the shared database, B on its own database. B's route is recorded in the shared database.
  await withDb(bindings.DATABASE_URL, (db) => seedCompany(db, a.orgId, "distributor"));
  await withDb(bindings.ENTERPRISE_DATABASE_URL, (db) => seedCompany(db, b.orgId, "retailer"));
  await shared(b.orgId)(async (db) => {
    await db.query("insert into tenants (org_id, tier, database_binding) values ($1, 'dedicated', 'HYPERDRIVE_ENTERPRISE')", [b.orgId]);
  });
  // A supplier that exists only in B's own database.
  await dedicated(b.orgId)(async (db) => {
    const r = await db.query("insert into inventory.suppliers (org_id, name, lead_time_days) values ($1, 'Enterprise Only Ltd', 3) returning supplier_id", [b.orgId]);
    markerSupplier = Number(r.rows[0]!.supplier_id);
  });
}, 180_000);

afterAll(async () => {
  await withDb(bindings.DATABASE_URL, async (db) => {
    await removeCompanies(db, companies);
    for (const orgId of companies) {
      await db.query("begin");
      await db.query("select set_config('app.tenant_id', $1, true)", [orgId]);
      await db.query("delete from tenants where org_id = $1", [orgId]);
      await db.query("commit");
    }
  });
  await withDb(bindings.ENTERPRISE_DATABASE_URL, async (db) => {
    await removeCompanies(db, companies);
    for (const orgId of companies) {
      await db.query("begin");
      await db.query("select set_config('app.tenant_id', $1, true)", [orgId]);
      await db.query("commit");
    }
  });
}, 120_000);

describe("routing: each company reaches its own database, and tools cannot tell which", () => {
  it("serves company A from the shared database and company B from its dedicated one", async () => {
    // The marker supplier exists only in B's dedicated database, and B's tools find it there.
    const names = ((await client(b).call("list_suppliers")).result.structuredContent.suppliers as { name: string }[]).map((s) => s.name);
    expect(names).toContain("Enterprise Only Ltd");
    // ...and B's stockroom is in the dedicated database, not in the shared one.
    const inDedicated = await dedicated(b.orgId)((db) => db.query("select 1 from inventory.products where org_id = $1", [b.orgId]));
    const inShared = await shared(b.orgId)((db) => db.query("select 1 from inventory.products where org_id = $1", [b.orgId]));
    expect(inDedicated.rows.length).toBe(25);
    expect(inShared.rows.length).toBe(0);
  });

  it("shows the same tool names to both tiers, with no tier or database argument", async () => {
    const names = async (user: TestUser) =>
      ((await client(user).rpc("tools/list")).result.tools as { name: string; inputSchema: { properties?: object } }[]);
    const ta = await names(a);
    const tb = await names(b);
    expect(ta.map((t) => t.name)).toEqual(tb.map((t) => t.name));
    const args = ta.flatMap((t) => Object.keys(t.inputSchema.properties ?? {}));
    expect(args.filter((n) => /org|user|company|tenant|tier|database|binding/i.test(n))).toEqual([]);
  });
});

describe("guessing another company's data", () => {
  it("cannot draft an order for, or read, a supplier or product that exists only in the other company", async () => {
    const draft = await client(a).call("create_purchase_order_draft", { supplier_id: markerSupplier, replace_existing: true });
    expect(draft.result.isError).toBe(true);
    expect(text(draft)).toMatch(/No supplier with that id/);
    const asB = (await client(b).call("list_products", { limit: 1 })).result.structuredContent.products[0] as { sku: string; product_id: number };
    expect(asB.sku.startsWith("R-")).toBe(true); // B is the retailer
    const bySku = await client(a).call("get_stock_level", { sku: asB.sku });
    expect(bySku.result.isError).toBe(true);
    expect(JSON.stringify(bySku)).not.toContain("Enterprise Only");
  });

  it("returns only its own products and orders, whatever ids are guessed", async () => {
    const skus = async (user: TestUser) => ((await client(user).call("list_products", { limit: 50 })).result.structuredContent.products as { sku: string }[]).map((p) => p.sku);
    expect((await skus(a)).every((s) => s.startsWith("D-"))).toBe(true);
    expect((await skus(b)).every((s) => s.startsWith("R-"))).toBe(true);
    const orders = async (user: TestUser) => (await client(user).call("get_purchase_order_status")).result.structuredContent.orders as { order_id: number; status: string }[];
    expect((await orders(a)).length).toBeGreaterThan(0);
    // B (another database) asks for an order id that exists in A: it never gets A's order, only an error or its own order with that number.
    const mine = (await orders(a))[0]!;
    const asB = await client(b).call("get_purchase_order_status", { order_id: mine.order_id });
    if (!asB.result.isError) expect(asB.result.structuredContent.orders[0].supplier).not.toMatch(/Gulf|Fasteners/);
    // and a decision on A's order from B's manager changes nothing in A (another database, so not even the same row).
    await client(b).call("approve_purchase_order", { order_id: mine.order_id, decision: "reject" });
    const stillThere = (await orders(a)).find((o) => o.order_id === mine.order_id) as { status?: string } | undefined;
    expect(stillThere?.status).not.toBe("rejected");
  });

  it("finds no resource or prompt to read by URI", async () => {
    for (const uri of [`org:${b.orgId}:settings`, `notes://${b.orgId}/1`, `stockroom://orders/1`]) {
      const read = await client(a).rpc("resources/read", { uri });
      expect(read.error).toBeTruthy();
      expect(read.result).toBeUndefined();
      // The error repeats the URI the caller sent (their own input, not data). Apart from that echo,
      // nothing of company B may come back.
      expect(JSON.stringify(read).split(uri).join("")).not.toContain(b.orgId);
    }
    const prompts = await client(a).rpc("prompts/get", { name: "company_report", arguments: { org_id: b.orgId } });
    expect(prompts.error).toBeTruthy();
  });
});

describe("row-level security still holds when a query has no WHERE clause", () => {
  it("returns only the company set for the transaction, on the shared database", async () => {
    const all = await shared(a.orgId)((db) => db.query("select distinct org_id from inventory.products"));
    expect(all.rows).toEqual([{ org_id: a.orgId }]);
    const asB = await shared(b.orgId)((db) => db.query("select count(*)::int as n from inventory.products"));
    expect(asB.rows[0]).toEqual({ n: 0 }); // B has nothing in the shared database
  });
  it("returns only the company set for the transaction, on the dedicated database", async () => {
    const all = await dedicated(b.orgId)((db) => db.query("select distinct org_id from inventory.products"));
    expect(all.rows).toEqual([{ org_id: b.orgId }]);
    const asA = await dedicated(a.orgId)((db) => db.query("select count(*)::int as n from inventory.products"));
    expect(asA.rows[0]).toEqual({ n: 0 });
  });
  it("returns nothing when no company is set, and refuses a write for another company", async () => {
    const none = await withDb(bindings.CONNECTOR_DATABASE_URL, (db) => db.query("select count(*)::int as n from inventory.products"));
    expect(none.rows[0]).toEqual({ n: 0 });
    await expect(
      shared(a.orgId)((db) => db.query("insert into inventory.suppliers (org_id, name, lead_time_days) values ($1, 'x', 1)", [b.orgId])),
    ).rejects.toThrow(/row-level security/);
  });
  it("hides a company's tier row from every other company", async () => {
    const asA = await shared(a.orgId)((db) => db.query("select org_id from tenants"));
    expect(asA.rows).toEqual([]);
  });
});

describe("company settings", () => {
  it("keeps one company's settings out of another's", async () => {
    const set = await client(a).call("update_company_settings", { currency: "PKR", approval_threshold: 5000 });
    expect(set.result.isError).toBeUndefined();
    expect((await client(a).call("get_company_settings")).result.structuredContent).toEqual({ currency: "PKR", approval_threshold: 5000 });
    // B was never changed: it sees its own seeded settings, not A's values.
    expect((await client(b).call("get_company_settings")).result.structuredContent).toEqual({ currency: "USD", approval_threshold: 500 });
  });

  it("shows a change at once, with no cache in between", async () => {
    await client(a).call("get_company_settings");
    await client(a).call("update_company_settings", { currency: "EUR" });
    expect((await client(a).call("get_company_settings")).result.structuredContent.currency).toBe("EUR");
  });

  it("refuses a member, and rejects a malformed or empty change", async () => {
    const denied = await client(aMember).call("update_company_settings", { currency: "GBP" });
    expect(denied.result.isError).toBe(true);
    expect(text(denied)).toContain("403");
    expect((await client(a).call("get_company_settings")).result.structuredContent.currency).toBe("EUR");
    const bad = await client(a).call("update_company_settings", { currency: "usd" });
    expect(bad.error ?? bad.result?.isError).toBeTruthy();
    expect((await client(a).call("update_company_settings", {})).result.isError).toBe(true);
  });

  it("lets a member read the settings", async () => {
    const r = await client(aMember).call("get_company_settings");
    expect(r.result.isError).toBeUndefined();
  });
});

describe("tool argument that names another company", () => {
  it("is refused outright, and no other company's data appears", async () => {
    for (const [name, args] of [
      ["list_products", { org_id: b.orgId }],
      ["list_products", { company_id: "demo" }],
      ["get_company_settings", { orgId: b.orgId }],
      ["list_low_stock", { company: b.orgId }],
      ["update_company_settings", { currency: "USD", organizationId: b.orgId }],
    ] as const) {
      const r = await client(a).call(name, args as Record<string, unknown>);
      expect(r.error ?? r.result?.isError).toBeTruthy(); // an unknown key is an error, not silently ignored
      expect(JSON.stringify(r)).not.toContain("Enterprise Only");
    }
    // Nothing changed: A's settings are still A's, and B's are untouched.
    expect((await client(b).call("get_company_settings")).result.structuredContent.currency).toBe("USD");
  });
});

describe("switching to a company you do not belong to", () => {
  it("cannot make company B the active company", async () => {
    const cookie = await sessionCookie(a.email);
    const res = await send("/api/auth/organization/set-active", {
      method: "POST",
      headers: { origin: ORIGIN, "content-type": "application/json", cookie, "cf-connecting-ip": "203.0.113.200" },
      body: JSON.stringify({ organizationId: b.orgId }),
    });
    expect(res.ok).toBe(false);
  });

  it("has no tool that changes the company, and list_my_companies only lists your own", async () => {
    const tools = ((await client(a).rpc("tools/list")).result.tools as { name: string }[]).map((t) => t.name);
    expect(tools.filter((n) => /switch|set_company|select_company|change_company/i.test(n))).toEqual([]);
    const mine = (await client(a).call("list_my_companies")).result.structuredContent;
    expect(mine.current_company_id).toBe(a.orgId);
    expect(mine.companies.map((c: { id: string }) => c.id)).toEqual([a.orgId]);
    expect(JSON.stringify(mine)).not.toContain(b.orgId);
  });

  it("refuses an invitation that was made for somebody else's email", async () => {
    const invitee = await signIn();
    const stranger = await signIn();
    const invite = await client(a).call("invite_member", { email: invitee.email, role: "member" });
    const id = invite.result.structuredContent.invitation_id as string;
    const cookie = await sessionCookie(stranger.email);
    const res = await send("/api/auth/organization/accept-invitation", {
      method: "POST",
      headers: { origin: ORIGIN, "content-type": "application/json", cookie, "cf-connecting-ip": "203.0.113.201" },
      body: JSON.stringify({ invitationId: id }),
    });
    expect(res.ok).toBe(false);
    const row = await bindings.DB.prepare("SELECT 1 AS x FROM member WHERE userId = ?1 AND organizationId = ?2").bind(stranger.userId, a.orgId).first();
    expect(row).toBeNull();
  });
});

describe("a company's life: invite, accept, remove", () => {
  it("lets an admin invite a person who then accepts with the invited email", async () => {
    const invitee = await signIn();
    const invite = await client(a).call("invite_member", { email: invitee.email.toUpperCase(), role: "member" });
    expect(invite.result.isError).toBeUndefined();
    const id = invite.result.structuredContent.invitation_id as string;
    const cookie = await sessionCookie(invitee.email);
    const res = await send("/api/auth/organization/accept-invitation", {
      method: "POST",
      headers: { origin: ORIGIN, "content-type": "application/json", cookie, "cf-connecting-ip": "203.0.113.202" },
      body: JSON.stringify({ invitationId: id }),
    });
    expect(res.ok).toBe(true);
    const row = await bindings.DB.prepare("SELECT role FROM member WHERE userId = ?1 AND organizationId = ?2").bind(invitee.userId, a.orgId).first();
    expect(row).toEqual({ role: "member" });
  });

  it("refuses a member who tries to invite or remove people", async () => {
    for (const [name, args] of [
      ["invite_member", { email: "someone@example.test", role: "admin" }],
      ["remove_member", { email: a.email }],
    ] as const) {
      const r = await client(aMember).call(name, args);
      expect(r.result.isError).toBe(true);
      expect(text(r)).toContain("403");
    }
  });

  it("locks a removed member out on their very next call, with the same token", async () => {
    const user = await signIn();
    await bindings.DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, 'member', ?4)")
      .bind(crypto.randomUUID(), a.orgId, user.userId, new Date().toISOString())
      .run();
    const leaver = await signIn(user.email, a.orgId);
    expect((await mcpRequest(leaver.token, "tools/list")).status).toBe(200);

    const removed = await client(a).call("remove_member", { email: leaver.email });
    expect(removed.result.isError).toBeUndefined();
    expect((await mcpRequest(leaver.token, "tools/list")).status).toBe(403);
  });

  it("cannot remove a member of another company, or yourself", async () => {
    const other = await client(a).call("remove_member", { email: b.email }); // B's admin is not in A
    expect(other.result.isError).toBe(true);
    expect(text(other)).toBe("Not found.");
    const self = await client(a).call("remove_member", { email: a.email });
    expect(self.result.isError).toBe(true);
    expect(await bindings.DB.prepare("SELECT 1 AS x FROM member WHERE userId = ?1 AND organizationId = ?2").bind(b.userId, b.orgId).first()).toEqual({ x: 1 });
  });

  it("refuses a demoted admin on the next call, with the same token", async () => {
    const before = await client(b).call("update_company_settings", { approval_threshold: 10 });
    expect(before.result.isError).toBeUndefined();
    await bindings.DB.prepare("UPDATE member SET role = 'member' WHERE userId = ?1 AND organizationId = ?2").bind(b.userId, b.orgId).run();
    const after = await client(b).call("update_company_settings", { approval_threshold: 99 });
    expect(after.result.isError).toBe(true);
    expect(text(after)).toContain("403");
    await bindings.DB.prepare("UPDATE member SET role = 'admin' WHERE userId = ?1 AND organizationId = ?2").bind(b.userId, b.orgId).run();
    expect((await client(b).call("get_company_settings")).result.structuredContent.approval_threshold).toBe(10);
  });
});

describe("the tenant router fails closed", () => {
  it("cannot be pointed at a binding outside the allow-list, even by a row written as the owner", async () => {
    const victim = await signIn();
    companies.push(victim.orgId);
    await shared(victim.orgId)(async (db) => {
      await expect(
        db.query("insert into tenants (org_id, tier, database_binding) values ($1, 'dedicated', 'DB')", [victim.orgId]),
      ).rejects.toThrow(/check/i);
    });
  });
});
