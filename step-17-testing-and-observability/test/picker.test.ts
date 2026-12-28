import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { ORIGIN, send, signIn } from "./helpers";

// The company picker: a person in two companies chooses one when they connect. It once looped on
// the deployed server (the page followed a redirect it should not have asked for), so this test
// walks the same calls the page makes, in the same order.

const bindings = env as unknown as { DB: D1Database };
const b64 = (bytes: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

async function startConnect() {
  const user = await signIn(); // has a personal company
  const otherCompany = crypto.randomUUID().replace(/-/g, "");
  await bindings.DB.prepare("INSERT INTO organization (id, name, slug, createdAt) VALUES (?1, 'Second company', ?2, ?3)")
    .bind(otherCompany, `second-${otherCompany}`, new Date().toISOString())
    .run();
  await bindings.DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, 'member', ?4)")
    .bind(crypto.randomUUID(), otherCompany, user.userId, new Date().toISOString())
    .run();

  const headers = { origin: ORIGIN, "cf-connecting-ip": "203.0.113.150", "content-type": "application/json", accept: "application/json" };
  const client = (await (
    await send("/api/auth/oauth2/register", {
      method: "POST",
      headers,
      body: JSON.stringify({
        client_name: "Picker test",
        redirect_uris: ["https://client.example/callback"],
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code"],
        response_types: ["code"],
      }),
    })
  ).json()) as { client_id: string };
  const signedIn = await send("/api/auth/sign-in/email", {
    method: "POST",
    headers,
    body: JSON.stringify({ email: user.email, password: "correct-horse-battery" }),
  });
  const cookie = signedIn.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  const verifier = b64(crypto.getRandomValues(new Uint8Array(32)));
  const query = new URLSearchParams({
    response_type: "code",
    client_id: client.client_id,
    redirect_uri: "https://client.example/callback",
    scope: "openid offline_access",
    state: "s",
    code_challenge: b64(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))),
    code_challenge_method: "S256",
    resource: `${ORIGIN}/mcp`,
  });
  const authorize = await send(`/api/auth/oauth2/authorize?${query}`, { headers: { cookie, "cf-connecting-ip": "203.0.113.150" } });
  const picker = new URL(authorize.headers.get("location") ?? ((await authorize.json()) as { url: string }).url, ORIGIN);
  return { headers, cookie, picker, otherCompany };
}

describe("the company picker", () => {
  it("sends a person in two companies to the picker, and set-active then continue reaches the consent page", async () => {
    const { headers, cookie, picker, otherCompany } = await startConnect();
    expect(picker.pathname).toBe("/select-company");

    // What the page does: set-active WITHOUT the OAuth query...
    const active = await send("/api/auth/organization/set-active", {
      method: "POST",
      headers: { ...headers, cookie },
      body: JSON.stringify({ organizationId: otherCompany }),
    });
    expect(active.status).toBe(200);
    const body = (await active.json()) as { id?: string; redirect?: boolean };
    expect(body.redirect).toBeUndefined(); // no redirect, so the page does not reload the picker
    expect(body.id).toBe(otherCompany);

    // ...then continue WITH it, which resumes the connection and lands on the consent page.
    const next = await send("/api/auth/oauth2/continue", {
      method: "POST",
      headers: { ...headers, cookie },
      body: JSON.stringify({ postLogin: true, oauth_query: picker.search.slice(1) }),
    });
    const resumed = (await next.json()) as { url: string };
    expect(new URL(resumed.url, ORIGIN).pathname).toBe("/consent");
  });

  it("is why the page must not send the OAuth query with set-active: that call answers with a redirect to the picker", async () => {
    const { headers, cookie, picker, otherCompany } = await startConnect();
    const active = await send("/api/auth/organization/set-active", {
      method: "POST",
      headers: { ...headers, cookie },
      body: JSON.stringify({ organizationId: otherCompany, oauth_query: picker.search.slice(1) }),
    });
    const body = (await active.json()) as { redirect?: boolean; url?: string };
    expect(body.redirect).toBe(true);
    expect(new URL(body.url!, ORIGIN).pathname).toBe("/select-company");
  });

  it("serves a picker page whose set-active call carries no OAuth query", async () => {
    const html = await (await send("/select-company")).text();
    expect(html).toContain('post("/organization/set-active", { organizationId: company.id }, false)');
    expect(html).toContain('post("/oauth2/continue", { postLogin: true })'); // continue still carries it
  });
});
