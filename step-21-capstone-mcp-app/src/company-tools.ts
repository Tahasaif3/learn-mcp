import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { TenantData } from "./router";
import { createInvitation, isAdmin, listMembers, listMyCompanies, removeMember, ROLES, type TenantContext } from "./tenant";
import { clean } from "./untrusted";

// Company tools. None takes a company or user ID: the company is the one chosen when the
// person connected, and the caller is whoever the verified token says. Admin checks use the
// role read from the database on this request.

const failure = (text: string) => ({ isError: true as const, content: [{ type: "text" as const, text }] });
const forbidden = (what: string) => failure(`403 Forbidden: only a company admin can ${what}. Ask an admin of your company.`);

export type CompanySettings = { currency: string; approval_threshold: number };
export const DEFAULT_SETTINGS: CompanySettings = { currency: "USD", approval_threshold: 500 };

const settingsSchema = z.object({ currency: z.string(), approval_threshold: z.number() });

/** Read from inventory.company_settings, under row-level security. One small row: no cache, so a change is seen at once. */
export async function loadSettings(ctx: TenantContext, data: TenantData): Promise<CompanySettings> {
  const found = await data.run(async (db) => {
    const { rows } = await db.query("select currency, approval_threshold::float8 as approval_threshold from inventory.company_settings where org_id = $1", [ctx.orgId]);
    return rows[0] ? { currency: String(rows[0].currency).trim(), approval_threshold: Number(rows[0].approval_threshold) } : undefined;
  });
  return found ?? DEFAULT_SETTINGS;
}

export function registerCompanyTools(
  server: McpServer,
  ctx: TenantContext,
  db: D1Database,
  data: TenantData,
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
        "Show your company's settings: the currency and the approval threshold, the purchase-order total above which a manager must approve the order before it is sent. Any member may read them. It does not change anything.",
      inputSchema: z.strictObject({}),
      outputSchema: settingsSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      const s = await loadSettings(ctx, data);
      return {
        content: [{ type: "text", text: `currency: ${s.currency}\napproval_threshold: ${s.approval_threshold.toFixed(2)} (orders above this need a manager's approval)` }],
        structuredContent: s,
      };
    },
  );

  server.registerTool(
    "update_company_settings",
    {
      title: "Update company settings",
      description:
        "Change your company's settings: currency (a three-letter code such as USD or PKR) and approval_threshold (zero or more; purchase orders with a total above it need a manager's approval, and 0 means every order does). Pass only the fields to change. Only a company admin (a manager) may use it; staff get a 403 error. It changes settings only: orders already waiting keep the decision they were saved with.",
      inputSchema: z.strictObject({
        currency: z.string().length(3).regex(/^[A-Z]{3}$/, "Use a three-letter uppercase code such as USD.").optional(),
        approval_threshold: z.number().min(0).max(1_000_000_000).optional(),
      }),
      outputSchema: settingsSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (input) => {
      if (!isAdmin(ctx)) return forbidden("change company settings");
      if (input.currency === undefined && input.approval_threshold === undefined) return failure("Nothing to change. Pass currency or approval_threshold.");
      const saved = await data.run(async (client) => {
        const { rows } = await client.query(
          `insert into inventory.company_settings (org_id, currency, approval_threshold, updated_by)
           values ($1, coalesce($2, 'USD'), coalesce($3, 500), $4)
           on conflict (org_id) do update set
             currency = coalesce($2, inventory.company_settings.currency),
             approval_threshold = coalesce($3, inventory.company_settings.approval_threshold),
             updated_by = $4, updated_at = now()
           returning currency, approval_threshold::float8 as approval_threshold`,
          [ctx.orgId, input.currency ?? null, input.approval_threshold ?? null, ctx.userId],
        );
        return { currency: String(rows[0]!.currency).trim(), approval_threshold: Number(rows[0]!.approval_threshold) };
      });
      return {
        content: [{ type: "text", text: `Saved. currency ${saved.currency}, approval threshold ${saved.approval_threshold.toFixed(2)}.` }],
        structuredContent: saved,
      };
    },
  );

  server.registerTool(
    "list_company_members",
    {
      title: "List company members",
      description:
        "List the people in your company: name, email and role (admin means a manager, member means staff). Only a company admin may use it. It takes no input, because the company is the one chosen when you connected, and it does not add, remove or change anyone.",
      inputSchema: z.strictObject({}),
      outputSchema: z.object({ members: z.array(z.object({ name: z.string(), email: z.string(), role: z.string() })) }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      if (!isAdmin(ctx)) return forbidden("list members");
      const members = await listMembers(db, ctx.orgId);
      return {
        content: [{ type: "text", text: members.map((m) => `- ${clean(m.name, 80)} <${clean(m.email, 120)}> (${m.role})`).join("\n") }],
        structuredContent: { members },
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
