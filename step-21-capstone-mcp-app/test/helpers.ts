import { exports } from "cloudflare:workers";

// Signs a test user in through the real OAuth flow and talks to /mcp with the token.

export const ORIGIN = "https://example.com";
const REDIRECT = "https://client.example/callback";
let nextUser = 1;
let nextId = 1;

export const send = (path: string, init: RequestInit = {}) =>
  exports.default.fetch(new Request(ORIGIN + path, { redirect: "manual", ...init }));

const base64url = (bytes: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

async function json(res: Response) {
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${res.status} ${text.slice(0, 300)}`);
  }
}

export type TestUser = { token: string; email: string; userId: string; orgId: string };

/** Creates a new account, or signs an existing one in again when its email is given. */
/** What a normal connection asks for: the sign-in scopes and all three Stockroom scopes. */
export const ALL_SCOPES = "openid offline_access stockroom:read stockroom:write stockroom:admin";

export async function signIn(existing?: string, company?: string, scope: string = ALL_SCOPES): Promise<TestUser> {
  const n = nextUser++;
  const email = existing ?? `user${n}-${crypto.randomUUID().slice(0, 8)}@example.test`;
  // A different address per user, so the sign-up rate limit does not apply across tests.
  const ip = `203.0.113.${n}`;
  const headers = { origin: ORIGIN, "cf-connecting-ip": ip, "content-type": "application/json", accept: "application/json" };

  const client = await json(
    await send("/api/auth/oauth2/register", {
      method: "POST",
      headers,
      body: JSON.stringify({
        client_name: "Test client",
        redirect_uris: [REDIRECT],
        token_endpoint_auth_method: "none",
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
      }),
    }),
  );

  const signUp = await send(existing ? "/api/auth/sign-in/email" : "/api/auth/sign-up/email", {
    method: "POST",
    headers,
    body: JSON.stringify({ email, password: "correct-horse-battery", name: `User ${n}` }),
  });
  if (!signUp.ok) throw new Error(`sign-up failed: ${signUp.status} ${await signUp.text()}`);
  const cookie = signUp.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
  // Work in another company the user belongs to: the same step the company picker page takes.
  if (company) {
    const active = await send("/api/auth/organization/set-active", {
      method: "POST",
      headers: { ...headers, cookie },
      body: JSON.stringify({ organizationId: company }),
    });
    if (!active.ok) throw new Error(`set-active failed: ${active.status} ${await active.text()}`);
  }

  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const query = new URLSearchParams({
    response_type: "code",
    client_id: client.client_id,
    redirect_uri: REDIRECT,
    scope,
    state: "state",
    code_challenge: base64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))),
    code_challenge_method: "S256",
    resource: `${ORIGIN}/mcp`,
  });
  const authorize = await send(`/api/auth/oauth2/authorize?${query}`, { headers: { cookie, "cf-connecting-ip": ip } });
  const location = authorize.headers.get("location") ?? (await json(authorize)).url;
  let consentPage = new URL(location, ORIGIN);
  if (consentPage.pathname === "/select-company") {
    const next = await json(
      await send("/api/auth/oauth2/continue", {
        method: "POST",
        headers: { ...headers, cookie },
        body: JSON.stringify({ postLogin: true, oauth_query: consentPage.search.slice(1) }),
      }),
    );
    consentPage = new URL(next.url, ORIGIN);
  }
  if (consentPage.pathname !== "/consent") throw new Error(`expected the consent page, got ${location}`);

  const consent = await json(
    await send("/api/auth/oauth2/consent", {
      method: "POST",
      headers: { ...headers, cookie },
      body: JSON.stringify({ accept: true, oauth_query: consentPage.search.slice(1) }),
    }),
  );
  const code = new URL(consent.url).searchParams.get("code");
  if (!code) throw new Error(`no code in ${consent.url}`);

  const tokens = await json(
    await send("/api/auth/oauth2/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", "cf-connecting-ip": ip },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: REDIRECT,
        client_id: client.client_id,
        code_verifier: verifier,
        resource: `${ORIGIN}/mcp`,
      }).toString(),
    }),
  );
  if (!tokens.access_token) throw new Error(`no access token: ${JSON.stringify(tokens)}`);
  const claims = JSON.parse(atob(tokens.access_token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
  return { token: tokens.access_token, email, userId: claims.sub, orgId: claims.org_id };
}

export const mcpRequest = (token: string | null, method: string, params: Record<string, unknown> = {}) =>
  send("/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: nextId++, method, params }),
  });

export function client(user: TestUser) {
  const rpc = async (method: string, params: Record<string, unknown> = {}) => {
    const text = await (await mcpRequest(user.token, method, params)).text();
    // The reply is plain JSON or a single SSE event, depending on the transport.
    const body = text.startsWith("{") ? text : text.split("\n").find((l) => l.startsWith("data:"))?.slice(5).trim();
    return JSON.parse(body ?? "{}");
  };
  // The destructive tools ask for a confirmation first (Step 16). Unless a test says confirm: false, this helper does what a
  // person who says yes does: it takes the confirmation_token from the first answer and calls again with the same arguments.
  const call = async (name: string, args: Record<string, unknown> = {}, options: { confirm?: boolean } = {}) => {
    const first = await rpc("tools/call", { name, arguments: args });
    const token = first.result?.isError ? /confirmation_token set to: (\S+)/.exec(first.result?.content?.[0]?.text ?? "")?.[1] : undefined;
    if (!token || options.confirm === false) return first;
    return rpc("tools/call", { name, arguments: { ...args, confirmation_token: token } });
  };
  return { rpc, call };
}

/** A browser session for an existing test user, for the pages that need one (accepting an invitation). */
export async function sessionCookie(email: string): Promise<string> {
  const res = await send("/api/auth/sign-in/email", {
    method: "POST",
    headers: { origin: ORIGIN, "content-type": "application/json", "cf-connecting-ip": `203.0.113.${nextUser++}` },
    body: JSON.stringify({ email, password: "correct-horse-battery" }),
  });
  if (!res.ok) throw new Error(`sign-in failed: ${res.status} ${await res.text()}`);
  return res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
}

/** Puts a test company on a paid plan, for tests that start many reports or searches (the Free plan allows 20 heavy calls a month). */
export async function givePlan(orgId: string, plan: "pro" | "team"): Promise<void> {
  const { withDb } = await import("../src/db");
  const { env } = await import("cloudflare:workers");
  const url = (env as unknown as { DATABASE_URL: string }).DATABASE_URL;
  await withDb(url, (db) =>
    db.query("insert into company_plans (org_id, plan, status, last_event_at) values ($1, $2, 'active', now()) on conflict (org_id) do update set plan = excluded.plan", [orgId, plan]),
  );
}
