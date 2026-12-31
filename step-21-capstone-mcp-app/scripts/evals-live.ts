// The live eval: the choice eval (scripts/evals.ts) only asks which tool the model picks and runs nothing. This one goes further for the
// READ-ONLY prompts: the model picks the tool, then the tool is really called on a deployed server as a signed-in test user, and the
// result is checked against facts about the seeded demo company (stock value, number of low products, the approval limit...).
//
//   npm run evals:live -- --setup     once: creates a test account (and its empty company) on the server, saves its login in .eval-live.json
//   npm run seed -- <company id>      once: copies the demo distributor stockroom into that company (the id --setup prints)
//   npm run evals:live                runs the read-only prompts and writes evals/results-live.md and .json
//   npm run evals:live -- --only 3 --repeat 5   runs chosen prompts, several times (to tell a one-off miss from a steady one); writes no files
//
// Settings (from .dev.vars or the environment): EVAL_BASE_URL (the server, no trailing slash) and ANTHROPIC_API_KEY.
// Nothing here changes business data: the prompts it runs are reads. It does create one test account on the server's sign-in
// database (an address ending in @example.test), and .eval-live.json holds that account's generated password, so it is git-ignored.
// The test user is the company's first member, so an admin: the manager and staff prompts are run as the same person.

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";

const BASE = process.env.EVAL_BASE_URL?.replace(/\/+$/, "");
const KEY = process.env.ANTHROPIC_API_KEY;
const MODEL = process.env.EVAL_MODEL ?? "claude-sonnet-5-6";
const LOGIN_FILE = ".eval-live.json";
const REDIRECT = "https://client.example/callback";
const SCOPE = "openid offline_access stockroom:read stockroom:write stockroom:admin";
const setup = process.argv.includes("--setup");

if (!BASE || !BASE.startsWith("https://")) {
  console.error("EVAL_BASE_URL is not set (for example https://learn-mcp-step-21-staging.<account>.workers.dev). Add it to .dev.vars or the environment.");
  process.exit(2);
}
if (!setup && !KEY) {
  console.error("ANTHROPIC_API_KEY is not set. Add it to .dev.vars (it is git-ignored).");
  process.exit(2);
}

const b64url = (bytes: ArrayBuffer | Uint8Array) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

async function body(res: Response): Promise<any> {
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${res.status} ${text.slice(0, 200)}`);
  }
}

const cookieOf = (res: Response) => res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
const headersFor = (extra: Record<string, string> = {}) => ({ origin: BASE!, "content-type": "application/json", accept: "application/json", ...extra });

type Login = { email: string; password: string };
type Session = { token: string; orgId: string };

/** Signs the test account up (first time) or in, and takes the real OAuth route the clients take. Returns the access token. */
async function signInAndGetToken(login: Login, signUp: boolean): Promise<Session> {
  const client = await body(
    await fetch(`${BASE}/api/auth/oauth2/register`, {
      method: "POST",
      headers: headersFor(),
      body: JSON.stringify({ client_name: "Stockroom live eval", redirect_uris: [REDIRECT], token_endpoint_auth_method: "none", grant_types: ["authorization_code", "refresh_token"], response_types: ["code"] }),
    }),
  );
  const auth = await fetch(`${BASE}/api/auth/${signUp ? "sign-up" : "sign-in"}/email`, {
    method: "POST",
    headers: headersFor(),
    body: JSON.stringify({ email: login.email, password: login.password, name: "Live eval" }),
  });
  if (!auth.ok) throw new Error(`${signUp ? "sign-up" : "sign-in"} failed: ${auth.status} ${(await auth.text()).slice(0, 200)}`);
  const cookie = cookieOf(auth);

  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const query = new URLSearchParams({
    response_type: "code",
    client_id: client.client_id,
    redirect_uri: REDIRECT,
    scope: SCOPE,
    state: "state",
    code_challenge: b64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))),
    code_challenge_method: "S256",
    resource: `${BASE}/mcp`,
  });
  const authorize = await fetch(`${BASE}/api/auth/oauth2/authorize?${query}`, { headers: { cookie }, redirect: "manual" });
  const location = authorize.headers.get("location") ?? (await body(authorize)).url;
  let consentPage = new URL(location, BASE);
  if (consentPage.pathname === "/select-company") {
    const next = await body(
      await fetch(`${BASE}/api/auth/oauth2/continue`, { method: "POST", headers: headersFor({ cookie }), body: JSON.stringify({ postLogin: true, oauth_query: consentPage.search.slice(1) }) }),
    );
    consentPage = new URL(next.url, BASE);
  }
  if (consentPage.pathname !== "/consent") throw new Error(`expected the consent page, got ${location}`);
  const consent = await body(
    await fetch(`${BASE}/api/auth/oauth2/consent`, { method: "POST", headers: headersFor({ cookie }), body: JSON.stringify({ accept: true, oauth_query: consentPage.search.slice(1) }) }),
  );
  const code = new URL(consent.url).searchParams.get("code");
  if (!code) throw new Error("the server gave no authorization code");
  const tokens = await body(
    await fetch(`${BASE}/api/auth/oauth2/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: REDIRECT, client_id: client.client_id, code_verifier: verifier, resource: `${BASE}/mcp` }).toString(),
    }),
  );
  if (!tokens.access_token) throw new Error("the server gave no access token");
  const claims = JSON.parse(atob(tokens.access_token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
  return { token: tokens.access_token, orgId: String(claims.org_id) };
}

if (setup) {
  if (existsSync(LOGIN_FILE)) {
    console.error(`${LOGIN_FILE} already exists: the test account is made. Delete the file only if you want a second account.`);
    process.exit(1);
  }
  const login: Login = { email: `eval-${randomBytes(4).toString("hex")}@example.test`, password: randomBytes(18).toString("base64url") };
  const session = await signInAndGetToken(login, true);
  writeFileSync(LOGIN_FILE, JSON.stringify(login));
  console.log(`Test account created on ${BASE} (login saved in ${LOGIN_FILE}, git-ignored).`);
  console.log(`Its company id is ${session.orgId}. Next: npm run seed -- ${session.orgId}   (with DATABASE_URL in .dev.vars pointing at that server's database)`);
  process.exit(0);
}

if (!existsSync(LOGIN_FILE)) {
  console.error(`No ${LOGIN_FILE}. Run once: npm run evals:live -- --setup`);
  process.exit(2);
}
const session = await signInAndGetToken(JSON.parse(readFileSync(LOGIN_FILE, "utf8")) as Login, false);

// ---- the live tools list, the prompts and the model's choice -----------------------------------------------------------------

let nextId = 1;
async function rpc(method: string, params: Record<string, unknown> = {}): Promise<any> {
  const res = await fetch(`${BASE}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${session.token}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: nextId++, method, params }),
  });
  const text = await res.text();
  const data = text.trimStart().startsWith("{") ? text : (text.split("\n").find((l) => l.startsWith("data:")) ?? "data: {}").slice(5);
  const msg = JSON.parse(data);
  if (msg.error) throw new Error(`${method}: ${msg.error.message}`);
  return msg.result;
}

function firstArrayOf(sc: any): unknown[] {
  return (Object.values(sc ?? {}).find((v) => Array.isArray(v)) as unknown[]) ?? [];
}

type Tool = { name: string; description: string; inputSchema: { required?: string[] }; outputSchema?: { required?: string[] } };
type Prompt = { id: number; persona: string; prompt: string; history?: { role: "user" | "assistant"; content: string }[]; expect_tool: string; expect_any_of?: string[] };

const liveTools = ((await rpc("tools/list")).tools ?? []) as Tool[];
// Ids are numbered across ALL companies, so the ids written into a prompt's earlier conversation (supplier 2, product 4) belong to another
// company. Here the live company's own ids are looked up by name and put into the history, so the prompt asks about this company's data.
const supplierIds = new Map<string, number>();
const productIds = new Map<string, number>();
const listed = await rpc("tools/call", { name: "list_suppliers", arguments: {} });
for (const s of firstArrayOf(listed.structuredContent) as { supplier_id: number; name: string }[]) supplierIds.set(s.name, s.supplier_id);
const products = await rpc("tools/call", { name: "list_products", arguments: { limit: 50 } });
for (const p of (products.structuredContent?.products ?? []) as { product_id: number; sku: string }[]) productIds.set(p.sku, p.product_id);
// The earlier conversations in prompts 2 and 3 were written for another demo catalog (a supplier "Delta Cement", an M10 bolt with SKU D-BLT-M10).
// Here they are rebuilt from this company's real data: the supplier list is regenerated, and the M10 bolt is the seeded D-FAS-BOLT.
const SKU_ALIAS: Record<string, string> = { "D-BLT-M10": "D-FAS-BOLT" };
function localIds(text: string): string {
  if (text.startsWith("Our suppliers (supplier_id | name):")) return `Our suppliers (supplier_id | name): ${[...supplierIds].map(([n, id]) => `${id} | ${n}`).join(", ")}.`;
  return text.replace(/product_id (\d+), SKU ([A-Z0-9-]+), ([^.]+)\./g, (m, _id, sku) => {
    const real = SKU_ALIAS[sku] ?? sku;
    return productIds.has(real) ? `product_id ${productIds.get(real)}, SKU ${real}, M10 hex bolts.` : m;
  });
}
const all = (JSON.parse(readFileSync("evals/prompts.json", "utf8")) as { prompts: Prompt[] }).prompts;
const SYSTEM =
  "You are the inventory assistant of Stockroom Inventory, back-office software for small distributors and retailers. " +
  "The person talking to you is a stockroom manager or a member of the stockroom staff of one company. " +
  "Use the tools to do what they ask. Choose the single tool that fits best and fill in its arguments from what they said.";

async function choose(p: Prompt): Promise<{ tool: string | null; input: Record<string, unknown> }> {
  for (let attempt = 1; ; attempt++) {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "x-api-key": KEY!, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({
        model: MODEL,
        max_tokens: 1024,
        system: SYSTEM,
        tools: liveTools.map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema })),
        tool_choice: { type: "auto" },
        messages: [...(p.history ?? []).map((h) => ({ ...h, content: localIds(h.content) })), { role: "user", content: p.prompt }],
      }),
    });
    if (res.status === 429 || res.status >= 500) {
      if (attempt >= 4) throw new Error(`the API answered ${res.status} four times in a row`);
      await new Promise((r) => setTimeout(r, 2000 * attempt));
      continue;
    }
    if (!res.ok) throw new Error(`the API answered ${res.status}: ${(await res.text()).slice(0, 200).replace(KEY!, "[key]")}`);
    const out = (await res.json()) as { content: { type: string; name?: string; input?: Record<string, unknown> }[] };
    const use = out.content.find((c) => c.type === "tool_use");
    return { tool: use?.name ?? null, input: use?.input ?? {} };
  }
}

// ---- what a correct live answer looks like, for the demo distributor that `npm run seed` writes ------------------------------
// Each check gets the tool's structured result and returns a problem, or null when the result is right. Only reads are here.
type Check = (sc: any, text: string) => string | null;
const firstArray = firstArrayOf;
const eq = (what: string, got: unknown, want: unknown) => (got === want ? null : `${what} is ${JSON.stringify(got)}, expected ${JSON.stringify(want)}`);
const has = (what: string, text: string, part: string) => (text.toLowerCase().includes(part.toLowerCase()) ? null : `${what}: "${part}" not in the result`);

const CHECKS: Record<number, Check> = {
  1: (sc) => (Array.isArray(sc?.products) && sc.products.length > 0 ? null : "no products came back"),
  2: (sc) => (Array.isArray(sc?.products) && sc.products.length > 0 && sc.products.every((p: any) => p.supplier === "Gulf Fasteners") ? null : "not every product is from Gulf Fasteners, or none came back"),
  3: (sc) => eq("sku", sc?.product?.sku, "D-FAS-BOLT") ?? (Array.isArray(sc?.recent_movements) ? null : "no recent_movements list"),
  4: (sc) => (firstArray(sc).length === 6 ? null : `${firstArray(sc).length} products listed, expected the 6 low ones`),
  // A low product already covered by an open order gets 0 by design (on hand + on order above the reorder point), so each item must follow that rule.
  5: (sc) =>
    Array.isArray(sc?.items) && sc.items.length === 6 && sc.items.some((i: any) => i.suggested_quantity > 0) && sc.items.every((i: any) => (i.suggested_quantity > 0) === (i.on_hand + i.on_order <= i.reorder_point))
      ? null
      : "expected 6 low products, with a suggestion only where on hand plus on order is at or below the reorder point",
  6: (sc) => eq("stock_value", sc?.stock_value, 21541) ?? eq("units_on_hand", sc?.units_on_hand, 2847) ?? eq("products", sc?.products, 25) ?? eq("low_products", sc?.low_products, 6),
  7: (sc) => (firstArray(sc).length > 0 ? null : "no suppliers came back"),
  15: (_sc, t) => has("orders", t, "pending_approval") ?? has("orders", t, "sent"),
  16: (_sc, t) => has("orders waiting", t, "pending_approval"),
  21: (sc) => eq("approval_threshold", sc?.approval_threshold, 500) ?? eq("currency", sc?.currency, "USD"),
  22: (sc) => (firstArray(sc).length > 0 ? null : "no members came back"),
  24: (_sc, t) => has("plan", t, "free"),
};

const onlyArg = process.argv.indexOf("--only");
const only = onlyArg > 0 ? new Set(process.argv[onlyArg + 1].split(",").map(Number)) : null;
const repeatArg = process.argv.indexOf("--repeat");
const repeat = repeatArg > 0 ? Math.max(1, Number(process.argv[repeatArg + 1])) : 1;
const base = all.filter((p) => CHECKS[p.id] && (!only || only.has(p.id)));
const prompts = Array.from({ length: repeat }, () => base).flat();
const results: { id: number; persona: string; expected: string; chose: string; pass: boolean; problem: string }[] = [];
for (const p of prompts) {
  const expected = (p.expect_any_of ?? [p.expect_tool]).join(" or ");
  const got = await choose(p);
  let problem = "";
  if (got.tool === null) problem = "the model chose no tool";
  else if (!(p.expect_any_of ?? [p.expect_tool]).includes(got.tool)) problem = `wrong tool (${got.tool})`;
  else {
    try {
      const result = await rpc("tools/call", { name: got.tool, arguments: got.input });
      const text = JSON.stringify(result.structuredContent ?? result.content ?? "");
      const tool = liveTools.find((t) => t.name === got.tool);
      if (result.isError) problem = `the tool returned an error: ${String(result.content?.[0]?.text ?? "").slice(0, 120)}`;
      else if (tool?.outputSchema?.required?.some((k) => result.structuredContent?.[k] === undefined)) problem = "the result is missing a field its output schema requires";
      else problem = CHECKS[p.id](result.structuredContent, text) ?? "";
    } catch (e) {
      problem = `the call failed: ${(e as Error).message.slice(0, 120)}`;
    }
  }
  const pass = problem === "";
  results.push({ id: p.id, persona: p.persona, expected, chose: got.tool ?? "(none)", pass, problem });
  console.log(`${String(p.id).padStart(2)} ${pass ? "PASS" : "FAIL"}  ${expected} -> ${got.tool ?? "(none)"}${problem ? `   ${problem}` : ""}`);
}

const passed = results.filter((r) => r.pass).length;
if (only || repeat > 1) {
  console.log(`\n${passed} of ${results.length} passed (partial or repeated run: results files not written)`);
  process.exit(passed === results.length ? 0 : 1);
}
const stamp = new Date().toISOString();
const host = new URL(BASE).host;
writeFileSync("evals/results-live.json", JSON.stringify({ server: host, model: MODEL, run_at: stamp, passed, total: results.length, results }, null, 1));
writeFileSync(
  "evals/results-live.md",
  `# Live eval (automated, read-only prompts)\n\nServer \`${host}\`, model \`${MODEL}\`, run ${stamp}. For each prompt the model chose a tool, the tool was **really called** on the server as a signed-in test user, and its result was checked against the seeded demo distributor. **${passed} of ${results.length} passed.** The earlier conversations of prompts 2 and 3 are rebuilt from this company's own suppliers and products (ids are numbered across all companies, and the prompts' first catalog had a supplier and an M10 bolt SKU that the seeded company does not have). The write prompts (stock changes, purchase orders, approvals, invitations, plan upgrades) are not run here: they are covered by the tests and by the hand runs in TEST-PLAN.md.\n\n| # | Who (asked as) | Expected | Chose | Result | What was wrong |\n| --- | --- | --- | --- | --- | --- |\n` +
    results.map((r) => `| ${r.id} | ${r.persona} | ${r.expected} | ${r.chose} | ${r.pass ? "pass" : "FAIL"} | ${r.problem || "-"} |`).join("\n") +
    "\n",
);
console.log(`\n${passed} of ${results.length} passed; wrote evals/results-live.json and evals/results-live.md`);
process.exit(passed === results.length ? 0 : 1);
