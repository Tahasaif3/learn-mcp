import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { fetchClientMetadata } from "../src/client-metadata-fetch";
import { ORIGIN, client, mcpRequest, send, signIn } from "./helpers";

const bindings = env as unknown as { DB: D1Database };

describe("the protected endpoint", () => {
  it("answers 401 with where to sign in when there is no token or a bad one", async () => {
    for (const token of [null, "not-a-token"]) {
      const res = await mcpRequest(token, "tools/list");
      expect(res.status).toBe(401);
      expect(res.headers.get("www-authenticate")).toContain("/.well-known/oauth-protected-resource");
    }
  });

  it("serves the discovery documents clients look for", async () => {
    const resource = (await (await send("/.well-known/oauth-protected-resource/mcp")).json()) as {
      resource: string;
      authorization_servers: string[];
    };
    expect(resource.resource).toBe(`${ORIGIN}/mcp`);
    expect(resource.authorization_servers).toEqual([`${ORIGIN}/api/auth`]);

    const server = (await (await send("/.well-known/oauth-authorization-server/api/auth")).json()) as Record<string, unknown>;
    expect(server.issuer).toBe(`${ORIGIN}/api/auth`);
    expect(server.client_id_metadata_document_supported).toBe(true);
    expect(server.code_challenge_methods_supported).toContain("S256");
  });

  it("shows sign-in pages that cannot be framed", async () => {
    for (const path of ["/login", "/consent", "/select-company"]) {
      const res = await send(path);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    }
  });

  it("keeps the member list endpoints of the sign-in service switched off", async () => {
    for (const path of ["/api/auth/organization/list-members", "/api/auth/organization/get-full-organization"]) {
      expect((await send(path)).status).toBe(404);
    }
  });
});

describe("companies, owners and roles", () => {
  it("creates a personal company on first sign-in and puts it in the token", async () => {
    const user = await signIn();
    const row = await bindings.DB.prepare("SELECT role FROM member WHERE userId = ?1 AND organizationId = ?2")
      .bind(user.userId, user.orgId)
      .first();
    expect(row).toEqual({ role: "admin" });
  });

  it("does not let one user list, read or delete another user's note, even in the same company", async () => {
    const owner = await signIn();
    const other = await signIn();
    const created = await client(owner).call("create_note", { title: "Private", body: "Owner only text" });
    const { id } = created.result.structuredContent.note;

    // Move the second user into the first user's company: same company, different person.
    await bindings.DB.prepare("UPDATE member SET organizationId = ?1, role = 'member' WHERE userId = ?2")
      .bind(owner.orgId, other.userId)
      .run();
    const colleague = await signIn(other.email);
    expect(colleague.orgId).toBe(owner.orgId);

    for (const person of [colleague, await signIn()]) {
      const them = client(person);
      expect((await them.call("list_notes", { limit: 50 })).result.structuredContent.notes).toEqual([]);
      expect((await them.call("get_note", { id })).result.isError).toBe(true);
      expect((await them.call("delete_note", { id })).result.isError).toBe(true);
      expect((await them.rpc("resources/list")).result.resources).toEqual([]);
      expect((await them.rpc("resources/read", { uri: `note://${id}` })).error).toBeDefined();
    }
    expect((await client(owner).call("get_note", { id })).result.structuredContent.note.body).toBe("Owner only text");
  });

  it("lets an admin list the company and refuses a member, with the role read on every call", async () => {
    const user = await signIn();
    const me = client(user);
    const asAdmin = (await me.call("list_company_members")).result;
    expect(asAdmin.structuredContent.members).toEqual([expect.objectContaining({ email: user.email, role: "admin" })]);

    await bindings.DB.prepare("UPDATE member SET role = 'member' WHERE userId = ?1").bind(user.userId).run();
    const asMember = (await me.call("list_company_members")).result; // the same token
    expect(asMember.isError).toBe(true);
    expect(asMember.content[0].text).toContain("403");
    expect(JSON.stringify(asMember)).not.toContain(user.email);
  });

  it("refuses a removed member on their next call", async () => {
    const user = await signIn();
    expect((await mcpRequest(user.token, "tools/list")).status).toBe(200);
    await bindings.DB.prepare("DELETE FROM member WHERE userId = ?1").bind(user.userId).run();
    expect((await mcpRequest(user.token, "tools/list")).status).toBe(403);
  });

  it("takes no company or user ID as tool input", async () => {
    const { result } = await client(await signIn()).rpc("tools/list");
    const inputs = result.tools.flatMap((t: { inputSchema: { properties?: object } }) => Object.keys(t.inputSchema.properties ?? {}));
    expect(inputs.filter((name: string) => /org|user|company|tenant/i.test(name))).toEqual([]);
  });
});

describe("fetching a client's metadata document", () => {
  const answering = (status: number) => (async () => new Response(null, { status })) as typeof fetch;

  it.each([301, 302, 303, 307, 308])("refuses a %i redirect", async (status) => {
    await expect(fetchClientMetadata("https://client.example/id.json", {}, answering(status))).rejects.toThrow("redirect");
  });

  it("lets 304 Not Modified through", async () => {
    expect((await fetchClientMetadata("https://client.example/id.json", {}, answering(304))).status).toBe(304);
  });

  it("refuses plain HTTP", async () => {
    await expect(fetchClientMetadata("http://client.example/id.json", {}, answering(200))).rejects.toThrow("HTTPS");
  });
});
