import { ProtocolError, requireScopes, type ProtocolErrorCode, type McpServer } from "@modelcontextprotocol/server";

// Scopes are the SECOND guard on every tool. The first guard is the person's role, read from the
// database on every request (isAdmin in each tool). A call needs both: a token that was granted the
// scope AND a person who still holds the role. Neither one is enough alone.
//
// What requireScopes (MCP SDK v2) checks: that the verified token's scope list contains every scope
// it was given, and if not it returns a challenge naming the missing scopes. What it leaves to us:
// deciding which tool needs which scope (the map below), and the role check in the database.

export const READ = "stockroom:read";
export const WRITE = "stockroom:write";
export const ADMIN = "stockroom:admin";
/** What a connection can be granted, from the least to the most. */
export const STOCKROOM_SCOPES = [READ, WRITE, ADMIN] as const;

type Needed = typeof READ | typeof WRITE | typeof ADMIN;

/**
 * Every tool, with the scope it needs. Written out by hand, not worked out from the annotations,
 * because the two differ: list_company_members only reads but lists people's emails, so it is admin.
 * A tool that is not in this list needs the ADMIN scope, so a new tool cannot be public by mistake;
 * a test lists the server's tools and fails if one is missing here.
 */
export const TOOL_SCOPE: Record<string, Needed> = {
  // read: look at the company's data, never change it
  answer_business_question: READ,
  compare_designs: READ,
  describe_schema: READ,
  find_products: READ,
  get_company_playbook: READ,
  get_company_settings: READ,
  get_import_status: READ,
  get_report_status: READ,
  get_kpi_summary: READ,
  // plans: looking at the plan only reads; upgrade_plan starts a payment, so it needs write, and checks owner or admin itself
  get_my_plan: READ,
  get_sales_forecast: READ,
  get_sales_summary: READ,
  list_my_companies: READ,
  list_orders: READ,
  search_sales_policy: READ,
  show_order_form: READ,
  show_task_status: READ,
  view_draft: READ,
  // list_recent_events changes only the caller's own read position, so it is a read
  list_recent_events: READ,
  // write: create or change the caller's own work, or the company's orders and reports
  add_to_draft: WRITE,
  clear_draft: WRITE,
  confirm_sales_report: WRITE,
  create_order: WRITE,
  generate_sales_report: WRITE,
  start_sales_report: WRITE,
  upgrade_plan: WRITE,
  submit_draft: WRITE,
  // admin: people, company settings, shared knowledge, bulk and irreversible work
  add_policy_document: ADMIN,
  approve_report: ADMIN,
  bulk_import_orders: ADMIN,
  invite_member: ADMIN,
  list_company_members: ADMIN,
  remove_member: ADMIN,
  update_company_playbook: ADMIN,
  update_company_settings: ADMIN,
};

/** The protocol methods that are not tools. Anything not listed here (initialize-free discovery, listings) needs only READ at the gate. */
export const METHOD_SCOPE: Record<string, Needed> = {
  "events/list": READ,
  "events/poll": READ,
  "tasks/get": READ,
  "tasks/update": WRITE,
  "tasks/cancel": WRITE,
};

export const scopesOf = (claim: unknown): string[] => (typeof claim === "string" ? claim.split(/\s+/).filter(Boolean) : []);

/** The scope this tool needs; unknown tools need ADMIN. */
export const scopeForTool = (name: string): Needed => TOOL_SCOPE[name] ?? ADMIN;

/** null when the connection may do it, or the scopes that are missing. */
export async function missingScopes(granted: readonly string[], needed: Needed): Promise<string[] | null> {
  const request = { jsonrpc: "2.0" as const, id: 0, method: "scope-check" };
  const challenge = await requireScopes(needed)({ request, authInfo: { token: "", clientId: "", scopes: [...granted] } });
  return challenge ? [...challenge.scopes] : null;
}

/** The answer the model gets, in the same shape as the other 403 answers. */
export function scopeRefusal(missing: readonly string[]) {
  return {
    isError: true as const,
    content: [
      {
        type: "text" as const,
        text: `403 Forbidden: this connection was not granted the permission ${missing.join(" ")} that this action needs. Disconnect and connect again, and approve it. Nothing was changed.`,
      },
    ],
  };
}

type Handler = (...args: unknown[]) => unknown;
type Register = (name: string, config: unknown, handler: Handler) => unknown;
type SetHandler = (method: string, schema: unknown, handler: Handler) => unknown;

/**
 * Puts the scope check in front of EVERY tool and the task and event methods, in one place, so a tool
 * added later cannot forget it. Call it before limitWriteTools, so a refused call does not use up the
 * person's rate limit.
 */
export function guardScopes(server: McpServer, granted: readonly string[]): void {
  const register = server.registerTool.bind(server) as unknown as Register;
  (server as unknown as { registerTool: Register }).registerTool = (name, config, handler) =>
    register(name, config, async (...args: unknown[]) => {
      const missing = await missingScopes(granted, scopeForTool(name));
      return missing ? scopeRefusal(missing) : handler(...args);
    });

  const inner = server.server as unknown as { setRequestHandler: SetHandler };
  const setHandler = inner.setRequestHandler.bind(inner) as SetHandler;
  inner.setRequestHandler = (method, schema, handler) => {
    const needed = METHOD_SCOPE[method];
    if (!needed) return setHandler(method, schema, handler);
    return setHandler(method, schema, async (...args: unknown[]) => {
      const missing = await missingScopes(granted, needed);
      if (missing) throw new ProtocolError(-32024 as ProtocolErrorCode, scopeRefusal(missing).content[0]!.text, { missing });
      return handler(...args);
    });
  };
}
