// The three small pages a person sees while connecting. They call Better Auth's own
// endpoints, passing back the signed OAuth query from the address so the flow resumes.
// Values from the query or the database are written with textContent, never as HTML.

const shared = `
const $ = (id) => document.getElementById(id);
const oauthQuery = location.search.slice(1);
// withQuery = false for calls that must not be read as a step of the connect flow (see /select-company).
async function post(path, body, withQuery = true) {
  const res = await fetch("/api/auth" + path, {
    method: body ? "POST" : "GET",
    headers: body ? { "content-type": "application/json" } : {},
    body: body ? JSON.stringify(withQuery ? { ...body, oauth_query: oauthQuery } : body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    // A sign-in link is signed and lasts 10 minutes. A 400 with no message is almost always an expired link.
    const expired = res.status === 400 && !data.message && oauthQuery.includes("sig=");
    $("error").textContent = expired
      ? "This sign-in link has expired (they last 10 minutes). Go back to the app and connect again."
      : data.message || data.error_description || "Something went wrong.";
    return null;
  }
  if (data && data.url) { location.href = data.url; return null; }
  return data;
}`;

const pages: Record<string, { title: string; body: string; script: string }> = {
  "/login": {
    title: "Sign in to Stockroom",
    body: `<form id="form">
<label>Name (only for a new account)<input id="name" autocomplete="name"></label>
<label>Email<input id="email" type="email" required autocomplete="email"></label>
<label>Password (at least 10 characters)<input id="password" type="password" required minlength="10" autocomplete="current-password"></label>
<button name="mode" value="in">Sign in</button> <button name="mode" value="up">Create account</button>
</form>`,
    script: `$("form").addEventListener("submit", (event) => {
  event.preventDefault();
  const creating = event.submitter.value === "up";
  const body = { email: $("email").value, password: $("password").value };
  if (creating) body.name = $("name").value || body.email.split("@")[0];
  post(creating ? "/sign-up/email" : "/sign-in/email", body);
});`,
  },
  "/consent": {
    title: "Allow access to your notes?",
    body: `<p>An app wants to read and change your Stockroom notes.</p>
<p>App: <strong id="client"></strong></p>
<p>It will send you back to: <strong id="redirect"></strong></p>
<button id="allow">Allow</button> <button id="deny">Deny</button>`,
    script: `const query = new URLSearchParams(location.search);
$("client").textContent = query.get("client_id") || "unknown";
try { $("redirect").textContent = new URL(query.get("redirect_uri")).host || query.get("redirect_uri"); } catch { $("redirect").textContent = "unknown"; }
$("allow").onclick = () => post("/oauth2/consent", { accept: true });
$("deny").onclick = () => post("/oauth2/consent", { accept: false });`,
  },
  // The server sends no email, so an invitee opens this page, signs in with the invited address
  // and pastes the invitation id. Better Auth accepts only when the signed-in user's email
  // matches the invitation's.
  "/accept-invitation": {
    title: "Accept an invitation",
    body: `<form id="form">
<label>Invitation id<input id="invite" required autocomplete="off"></label>
<label>Email (the address that was invited)<input id="email" type="email" required autocomplete="email"></label>
<label>Password<input id="password" type="password" required minlength="10" autocomplete="current-password"></label>
<button name="mode" value="in">Sign in and accept</button> <button name="mode" value="up">Create account and accept</button>
</form><p id="done" role="status"></p>`,
    script: `$("invite").value = new URLSearchParams(location.search).get("id") || "";
$("form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const creating = event.submitter.value === "up";
  const body = { email: $("email").value, password: $("password").value };
  if (creating) body.name = body.email.split("@")[0];
  if (!(await post(creating ? "/sign-up/email" : "/sign-in/email", body))) return;
  const accepted = await post("/organization/accept-invitation", { invitationId: $("invite").value.trim() });
  if (accepted) $("done").textContent = "You have joined the company. Reconnect the connector and choose it when asked.";
});`,
  },
  "/select-company": {
    title: "Which company is this connection for?",
    body: `<div id="companies"></div>`,
    script: `post("/organization/list").then((companies) => {
  for (const company of companies || []) {
    const button = document.createElement("button");
    button.textContent = company.name;
    button.onclick = async () => {
      // set-active must NOT carry the OAuth query: with it, the sign-in service answers with a redirect
      // back to this picker, and the page loops. Only continue carries it, to resume the connection.
      if (await post("/organization/set-active", { organizationId: company.id }, false)) post("/oauth2/continue", { postLogin: true });
    };
    $("companies").append(button);
  }
});`,
  },
};

export function renderPage(pathname: string): Response | null {
  const page = pages[pathname];
  if (!page) return null;
  const nonce = crypto.randomUUID();
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${page.title}</title><style>body{font:16px system-ui;max-width:26rem;margin:3rem auto;padding:0 1rem}label{display:block;margin:.8rem 0}input{display:block;width:100%;padding:.5rem;box-sizing:border-box}button{padding:.6rem 1rem;margin:.3rem .3rem 0 0}#error{color:#b00020}</style></head>
<body><h1>${page.title}</h1>${page.body}<p id="error" role="alert"></p><script nonce="${nonce}">${shared}\n${page.script}</script></body></html>`;
  return new Response(html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      // No framing (clickjacking), and no script except the one above.
      "content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`,
      "referrer-policy": "no-referrer",
      "cache-control": "no-store",
    },
  });
}
