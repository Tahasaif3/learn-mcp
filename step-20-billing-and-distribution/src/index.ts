import { requireMcpAuth } from "@better-auth/mcp";
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { env } from "cloudflare:workers";
import { AsyncLocalStorage } from "node:async_hooks";
import { createAuth } from "./auth";
import { renderPage } from "./pages";
import { registerCompanyTools } from "./company-tools";
import { embedderFor, type EmbedEnv } from "./embedder";
import { consumeEventDeadLetters, consumeEvents, EVENTS_EXTENSION, registerEventMethods, registerEventTools } from "./events";
import { registerSearchTools } from "./search-tools";
import { dataFor, routeFor, type TenantRoute } from "./router";
import { findRole, type TenantContext } from "./tenant";
import { registerTools } from "./tools";
import { registerDraftTools } from "./draft-tools";
import { consumeDeadLetters, consumeImports, registerImportTools, type ImportMessage } from "./imports";
import { registerPlaybookTools } from "./playbook-tools";
import { registerReportTools, type ReportParams } from "./reports";
import { auditTools } from "./audit";
import { logTools } from "./observe";
import { confirmationCodec, confirmTools } from "./confirm";
import { guardScopes, READ, scopesOf, STOCKROOM_SCOPES } from "./scopes";
import { registerSkills } from "./skills";
import { markUntrusted } from "./untrusted";
import { registerTaskTools, TASKS_EXTENSION } from "./tasks";
import { companyBillingFor, limitReadTools, limitWriteTools, userStateFor } from "./user-state-client";
import { registerWidgets } from "./widgets";
import { registerDashboardTools } from "./dashboard-tools";
import { registerBillingTools } from "./billing-tools";
import { titleAnnotations } from "./annotate";
import { limitPlan } from "./plan-guard";
import { handleStripeWebhook } from "./stripe-webhook";

// The Durable Object class must be exported from the Worker's main module for the binding to find it.
export { UserState } from "./user-state";
// One CompanyBilling object per company (plan copy and monthly usage), Step 20.
export { CompanyBilling } from "./company-billing";
// ...and so must the Workflow class.
export { SalesReportWorkflow } from "./reports";

// The verified caller of the request being served. AsyncLocalStorage keeps it tied to
// that one request, so the handler can stay at module level and hold nothing itself.
const callers = new AsyncLocalStorage<{ ctx: TenantContext; route: TenantRoute; scopes: string[]; waitUntil: (p: Promise<unknown>) => void }>();

const handler = createMcpHandler(() => {
  const store = callers.getStore();
  if (!store) throw new Error("No verified caller for this request.");
  // The company is fixed by the verified token. The router (not the tools) knows which database is theirs.
  const { ctx, route, scopes, waitUntil } = store;
  // Seals the state of a confirmation, bound to this company and user. The server checks any echoed state with it before a tool runs.
  const codec = confirmationCodec(ctx, env.REQUEST_STATE_SECRET);
  const server = new McpServer(
    { name: "learn-mcp-step-20", version: "1.0.0" },
    { capabilities: { extensions: { [TASKS_EXTENSION]: {}, [EVENTS_EXTENSION]: {} } }, requestState: { verify: (state, c) => codec.verify(state, c) } },
  );
  const data = dataFor(env, ctx.orgId, route);
  // The caller's own Durable Object (named from the verified company and user). Every write tool counts against its rate limit.
  const state = userStateFor(env.USER_STATE, ctx);
  // Guards in front of every tool, in the order they run: the scope the token was granted, the rate limit (so a
  // refused call costs the person none of their limit), the confirmation of destructive tools, and the
  // role check inside each tool. Each call below wraps registerTool, and the wrapper added FIRST runs first.
  // First of all: the structured log and the span of the call (observe.ts), then the audit log. Both see the calls the
  // guards below refuse as well as the ones they let through, and both carry the same request id, so they can be matched.
  const requestId = crypto.randomUUID();
  // First of all, a tiny one that only fills annotations.title from each tool's title.
  titleAnnotations(server);
  logTools(server, ctx, requestId);
  auditTools(server, ctx, data, requestId, waitUntil);
  guardScopes(server, scopes);
  limitWriteTools(server, state);
  limitReadTools(server, state);
  // Then the confirmation for destructive tools (it runs after the scope and the rate limit, before the tool and its role check).
  confirmTools(server, ctx, codec);
  // Then the plan: what the call costs, a question first for a big one, and the count in the COMPANY's Durable Object (org:<orgId>). It sits after
  // the confirmation on purpose, so a call that is still waiting to be confirmed is not counted twice.
  const upgradePrompts = env.UPGRADE_PROMPTS !== "off";
  const billing = companyBillingFor(env.COMPANY_BILLING, ctx);
  limitPlan(server, ctx, billing, env, codec, { upgradePrompts });
  // And last, closest to the tool: add the "this text is data" notice to results that carry outsiders' text.
  markUntrusted(server);
  registerTools(server, ctx, env.DB, data);
  registerCompanyTools(server, ctx, env.DB, data, env.SETTINGS);
  // Search by meaning: embeds with bge-m3 on Workers AI (or the test embedder when EMBEDDER=test).
  registerSearchTools(server, ctx, data, embedderFor(env as unknown as EmbedEnv));
  // Screens (MCP Apps): ui:// resources, plus the tool that opens the order form.
  registerWidgets(server, ctx, data);
  // The dashboard: KPI cards and the sales forecast (Step 19).
  registerDashboardTools(server, ctx, data);
  // Plans and billing: get_my_plan, and upgrade_plan unless the listing turns upgrade prompts off (Step 20).
  registerBillingTools(server, ctx, billing, env, codec, { upgradePrompts });
  // Skills over MCP: the shared skill and this company's own playbook, plus the tools to read and edit it.
  registerPlaybookTools(server, ctx, data);
  registerSkills(server, ctx, data);
  // A draft order built over several calls, kept in the user's Durable Object.
  registerDraftTools(server, ctx, data, state);
  // Bulk import in the background: the tool puts batches on the queue, the queue() handler below saves them.
  registerImportTools(server, ctx, data, env.ORDER_IMPORTS as Queue<ImportMessage>);
  // Durable jobs: the tools start, check and approve a run of the sales-report Workflow.
  registerReportTools(server, ctx, data, env.SALES_REPORT as Workflow<ReportParams>, env.DB);
  // MCP Tasks: the same runs as a standard task (generate_sales_report, tasks/get, tasks/update, tasks/cancel).
  registerTaskTools(server, ctx, data, env.SALES_REPORT as Workflow<ReportParams>);
  // MCP Events: events/list and events/poll, and list_recent_events for clients without the extension.
  registerEventMethods(server, ctx, data);
  registerEventTools(server, ctx, data, state);
  return server;
});

// The page Stripe sends the person back to. It changes nothing: the plan changes only when the webhook arrives.
const billingPage = (done: boolean) =>
  new Response(
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Stockroom billing</title><body style="font-family:system-ui;max-width:32rem;margin:3rem auto;padding:0 1rem"><h1>${done ? "Thanks" : "No payment was made"}</h1><p>${done ? "Stripe is confirming your payment. Your plan changes as soon as it does, usually within a few seconds. Go back to the chat and ask for your plan." : "You closed the payment page, so nothing was charged and your plan is unchanged. Go back to the chat to try again."}</p>`,
    { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } },
  );

const forbidden = (message: string) =>
  Response.json(
    { jsonrpc: "2.0", error: { code: -32000, message }, id: null },
    { status: 403, headers: { "access-control-allow-origin": "*" } },
  );

export default {
  // The queue consumer. The same Worker that serves /mcp receives the messages, in batches, in the background.
  async queue(batch: MessageBatch<unknown>, workerEnv: Env): Promise<void> {
    // Two queues have a consumer here: the order imports (Step 12) and the events relay (Step 15), each with a dead-letter queue.
    const events = batch.queue.includes("-events");
    const dead = batch.queue.endsWith("-dlq");
    if (events) await (dead ? consumeEventDeadLetters(batch) : consumeEvents(batch, workerEnv));
    else await (dead ? consumeDeadLetters(batch, workerEnv) : consumeImports(batch, workerEnv));
  },

  async fetch(request: Request, workerEnv: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const auth = () =>
      createAuth({ database: workerEnv.DB, baseURL: workerEnv.BETTER_AUTH_URL, secret: workerEnv.BETTER_AUTH_SECRET });

    if (url.pathname === "/mcp") {
      // A CORS preflight carries no token and reaches no data.
      if (request.method === "OPTIONS") return handler(request, workerEnv, ctx);

      // Without a valid token this answers 401 and says where to sign in.
      const guarded = requireMcpAuth(
        auth(),
        async (verified, claims) => {
          const userId = claims.sub;
          const orgId = claims.org_id;
          if (!userId || typeof orgId !== "string") return forbidden("This token is not for a company. Connect again.");
          const role = await findRole(workerEnv.DB, userId, orgId);
          if (!role) return forbidden("You are no longer a member of this company.");
          const route = await routeFor(workerEnv, orgId);
          return callers.run({ ctx: { userId, orgId, role, tier: route.tier }, route, scopes: scopesOf(claims.scope), waitUntil: (p) => ctx.waitUntil(p) }, () => handler(verified, workerEnv, ctx));
        },
        // Every request needs at least the read scope; a token without it gets 403 and a challenge naming it.
        // The challenge advertises all three, so a client asks for them when it connects.
        { resource: `${workerEnv.BETTER_AUTH_URL}/mcp`, requiredScopes: [READ], challengeScopes: STOCKROOM_SCOPES },
      );
      const response = await guarded(request);
      if (response.status !== 401) return response;
      // Browser-based clients must be able to read where to sign in.
      const headers = new Headers(response.headers);
      headers.set("access-control-allow-origin", "*");
      headers.set("access-control-expose-headers", "WWW-Authenticate");
      return new Response(response.body, { status: 401, headers });
    }

    // Stripe's webhook: no token, trusted only after its signature is verified.
    if (url.pathname === "/stripe/webhook") return handleStripeWebhook(request, workerEnv);
    if (request.method === "GET" && (url.pathname === "/billing/done" || url.pathname === "/billing/cancelled")) return billingPage(url.pathname === "/billing/done");

    const page = request.method === "GET" ? renderPage(url.pathname) : null;
    if (page) return page;

    // Sign-in, OAuth and the discovery documents.
    if (url.pathname.startsWith("/api/auth/") || url.pathname.startsWith("/.well-known/")) return auth().handler(request);

    return new Response("Not Found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;
