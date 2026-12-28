import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { TenantData } from "./router";
import { createInvitation, isAdmin, listMyCompanies, removeMember, ROLES, tenantKey, type TenantContext } from "./tenant";
import { clean } from "./untrusted";

// Company tools. None takes a company or user ID: the company is the one chosen when the
// person connected, and the caller is whoever the verified token says. Admin checks use the
// role read from the database on this request.

const failure = (text: string) => ({ isError: true as const, content: [{ type: "text" as const, text }] });
const forbidden = (what: string) => failure(`403 Forbidden: only a company admin can ${what}. Ask an admin of your company.`);

const SETTINGS_TTL_SECONDS = 60; // KV's minimum; a changed setting also clears the key at once.

export type CompanySettings = { currency: string; fiscal_year_start: number; sales_threshold: number };
export const DEFAULT_SETTINGS: CompanySettings = { currency: "USD", fiscal_year_start: 1, sales_threshold: 0 };

const settingsSchema = z.object({
  currency: z.string(),
  fiscal_year_start: z.number().int(),
  sales_threshold: z.number(),
});

/** Cached in Workers KV under org:<orgId>:settings; the database is the source of truth. */
export async function loadSettings(ctx: TenantContext, data: TenantData, kv: KVNamespace): Promise<CompanySettings> {
  const key = tenantKey(ctx, "settings");
  const cached = await kv.get(key, "json");
  const parsed = settingsSchema.safeParse(cached);
  if (parsed.success) return parsed.data;
  const found = await data.run(async (db) => {
    const { rows } = await db.query<CompanySettings>(
      "select currency, fiscal_year_start, sales_threshold::float8 as sales_threshold from company_settings where org_id = $1",
      [ctx.orgId],
    );
    return rows[0];
  });
  const settings = found ?? DEFAULT_SETTINGS;
  await kv.put(key, JSON.stringify(settings), { expirationTtl: SETTINGS_TTL_SECONDS });
  return settings;
}

export function registerCompanyTools(
  server: McpServer,
  ctx: TenantContext,
  db: D1Database,
  data: TenantData,
  kv: KVNamespace,
): void {
  server.registerTool(
    "list_my_companies",
    {
      title: "List my companies",
      description:
        "List the companies you belong to, with your role in each, and say which one this connection is for. A connection speaks for exactly one company for its whole life, and no tool can change that. To work in another company, disconnect and connect again, then pick that company on the sign-in page. It does not change anything.",
      inputSchema: z.strictObject({}),
      outputSchema: z.object({
        current_company_id: z.string(),
        companies: z.array(z.object({ id: z.string(), name: z.string(), role: z.string(), current: z.boolean() })),
        note: z.string(),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      const companies = (await listMyCompanies(db, ctx.userId)).map((c) => ({ ...c, current: c.id === ctx.orgId }));
      const note = "To work in another company, reconnect this connector and choose that company when asked.";
      return {
        content: [
          {
            type: "text",
            text: `${companies.map((c) => `${c.current ? "*" : "-"} ${clean(c.name, 80)} (${c.role})`).join("\n")}\n\n* = this connection. ${note}`,
          },
        ],
        structuredContent: { current_company_id: ctx.orgId, companies, note },
      };
    },
  );

  server.registerTool(
    "get_company_settings",
    {
      title: "Get company settings",
      description:
        "Show your company's settings: currency, the month the fiscal year starts (1 to 12) and the sales threshold used to flag large orders. Any member may read them. It does not change anything.",
      inputSchema: z.strictObject({}),
      outputSchema: settingsSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      const s = await loadSettings(ctx, data, kv);
      return {
        content: [
          {
            type: "text",
            text: `currency: ${s.currency}\nfiscal_year_start: ${s.fiscal_year_start}\nsales_threshold: ${s.sales_threshold}`,
          },
        ],
        structuredContent: s,
      };
    },
  );

  server.registerTool(
    "update_company_settings",
    {
      title: "Update company settings",
      description:
        "Change your company's settings: currency (a three-letter code such as USD or PKR), fiscal_year_start (1 to 12) and sales_threshold (zero or more). Pass only the fields to change. Only a company admin may use it; members get a 403 error. It changes settings for the whole company and takes no company ID.",
      inputSchema: z.strictObject({
        currency: z.string().length(3).regex(/^[A-Z]{3}$/, "Use a three-letter uppercase code such as USD.").optional(),
        fiscal_year_start: z.number().int().min(1).max(12).optional(),
        sales_threshold: z.number().min(0).max(1_000_000_000).optional(),
      }),
      outputSchema: settingsSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (input) => {
      if (!isAdmin(ctx)) return forbidden("change company settings");
      if (input.currency === undefined && input.fiscal_year_start === undefined && input.sales_threshold === undefined) {
        return failure("Nothing to change. Pass currency, fiscal_year_start or sales_threshold.");
      }
      const saved = await data.run(async (client) => {
        const { rows } = await client.query<CompanySettings>(
          `insert into company_settings (org_id, currency, fiscal_year_start, sales_threshold, updated_by)
           values ($1, coalesce($2, 'USD'), coalesce($3, 1), coalesce($4, 0), $5)
           on conflict (org_id) do update set
             currency = coalesce($2, company_settings.currency),
             fiscal_year_start = coalesce($3, company_settings.fiscal_year_start),
             sales_threshold = coalesce($4, company_settings.sales_threshold),
             updated_by = $5, updated_at = now()
           returning currency, fiscal_year_start, sales_threshold::float8 as sales_threshold`,
          [ctx.orgId, input.currency ?? null, input.fiscal_year_start ?? null, input.sales_threshold ?? null, ctx.userId],
        );
        return rows[0]!;
      });
      // Clear the cache so the next read sees the change at once.
      await kv.delete(tenantKey(ctx, "settings"));
      return {
        content: [{ type: "text", text: `Saved. currency ${saved.currency}, fiscal year starts in month ${saved.fiscal_year_start}, threshold ${saved.sales_threshold}.` }],
        structuredContent: saved,
      };
    },
  );

  server.registerTool(
    "invite_member",
    {
      title: "Invite a member",
      description:
        "Invite a person to your company by email, as a member or an admin. The server sends no email: tell the person to sign in at the server's /accept-invitation page with that same email and enter the invitation id returned here. Only a company admin may use it. It adds nobody until the person accepts.",
      inputSchema: z.strictObject({
        email: z.string().email().max(254).describe("The invitee's email address."),
        role: z.enum(ROLES).default("member"),
      }),
      outputSchema: z.object({ invitation_id: z.string(), email: z.string(), role: z.string(), accept_at: z.string() }),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async ({ email, role }) => {
      if (!isAdmin(ctx)) return forbidden("invite members");
      const result = await createInvitation(db, ctx, email, role);
      if (!result.ok) return failure(result.reason);
      const out = { invitation_id: result.id, email: email.trim().toLowerCase(), role, accept_at: "/accept-invitation" };
      return {
        content: [
          { type: "text", text: `Invitation ${result.id} created for ${out.email} as ${role}. They accept it at /accept-invitation while signed in with that email.` },
        ],
        structuredContent: out,
      };
    },
  );

  server.registerTool(
    "remove_member",
    {
      title: "Remove a member",
      description:
        "Remove a person from your company by email. They lose access on their very next call. You cannot remove yourself or the owner. Only a company admin may use it. This cannot be undone except by inviting them again.",
      inputSchema: z.strictObject({ email: z.string().email().max(254) }),
      outputSchema: z.object({ removed: z.string() }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ email }) => {
      if (!isAdmin(ctx)) return forbidden("remove members");
      const result = await removeMember(db, ctx, email);
      if (!result.ok) return failure(result.reason);
      return {
        content: [{ type: "text", text: `Removed ${email.trim().toLowerCase()} from your company.` }],
        structuredContent: { removed: email.trim().toLowerCase() },
      };
    },
  );
}
