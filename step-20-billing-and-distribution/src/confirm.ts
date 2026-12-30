import {
  acceptedContent,
  createRequestStateCodec,
  inputRequired,
  type McpServer,
  type RequestStateCodec,
  type ServerContext,
} from "@modelcontextprotocol/server";
import { z } from "zod";
import { MAX_CSV_CHARS, parseImportCsv } from "./imports";
import { isAdmin, type TenantContext } from "./tenant";

// A person must agree, in their own words, before a destructive or irreversible tool runs.
//
// Two ways to ask, because clients differ (December 2026):
//   1. A client that declares elicitation gets a form (input_required): "type X to confirm". The server
//      keeps nothing; the question's context travels in `requestState`, sealed with an HMAC.
//   2. A client that does not gets the plain two-call fallback: the first call returns a summary and a
//      sealed confirmation token, and the second call must send that token back with the same arguments.
//
// What the sealed state holds, exactly (the codec only binds what we give it):
//   - bound by `bind`:  the company and the user of this request. A state minted for anyone else is refused.
//   - in the payload:   the tool name, a SHA-256 digest of its arguments, and which way it was asked.
//   - added by codec:   the expiry (5 minutes) and the HMAC. The state is signed, not encrypted: it holds no secret.
// On the way back we check all of it again, and that the typed words match, before the tool runs.

export const CONFIRM_TTL_SECONDS = 300;
// "cost" and "upgrade" are used by src/plan-guard.ts and src/billing-tools.ts: the same sealed, bound state, for a different question.
export const KIND = { elicit: "elicit", token: "token", cost: "cost", upgrade: "upgrade" } as const;
export type State = { tool: string; args: string; kind: (typeof KIND)[keyof typeof KIND] };
type Plan = { summary: string; phrase: string };
type Args = Record<string, unknown>;

/** What each confirmed tool will do and what the person has to type. A tool that is not listed here asks nothing. */
const PLANS: Record<string, (args: Args) => Plan | null> = {
  invite_member: ({ email, role }) => {
    const who = typeof email === "string" ? email.trim().toLowerCase() : "";
    // An invitation is a grant of access, and an injected instruction would use it to let an outsider in.
    return who ? { summary: `Invite ${who} to join your company as ${String(role)}. Once they accept, they can see and use your company's data with that role.`, phrase: who } : null;
  },
  remove_member: ({ email }) => {
    const who = typeof email === "string" ? email.trim().toLowerCase() : "";
    return who ? { summary: `Remove ${who} from your company. They lose access on their very next call, and the only way back is a new invitation.`, phrase: who } : null;
  },
  add_policy_document: ({ document_id, title }) =>
    typeof document_id === "string"
      ? { summary: `Add the policy document "${document_id}" (${String(title ?? "")}), or replace it if it already exists. A replaced document's old rules are lost.`, phrase: document_id }
      : null,
  update_company_playbook: () => ({
    summary: "Replace your company's whole playbook (sales targets, product terms and sign-off steps) with the new text. The old text is lost.",
    phrase: "REPLACE",
  }),
  bulk_import_orders: ({ csv }) => {
    if (typeof csv !== "string" || csv.length > MAX_CSV_CHARS) return null;
    const parsed = parseImportCsv(csv);
    // A CSV with a problem is not confirmed: the tool itself explains the problem.
    return parsed.ok ? { summary: `Import ${parsed.rows.length} order row(s) from the CSV as new orders, in the background. Saved orders cannot be unsaved by this tool.`, phrase: "IMPORT" } : null;
  },
  approve_report: ({ run_id }) =>
    typeof run_id === "string" ? { summary: `Approve and publish sales report ${run_id}. Once it is published the company sees it.`, phrase: run_id } : null,
};

export const CONFIRMED_TOOLS = Object.keys(PLANS);

const failure = (text: string) => ({ isError: true as const, content: [{ type: "text" as const, text }] });
const NOTHING = " Nothing was changed.";

const answer = z.object({ confirmation: z.string().max(200) });
const tokenField = z
  .string()
  .max(2000)
  .optional()
  .describe("Only for the second call, when the first call asked for a confirmation and the person agreed: the confirmation_token it gave, unchanged.");

/** Same value, same bytes: keys sorted at every level, so the digest does not depend on the order the client sent them in. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}
export async function digest(tool: string, args: Args): Promise<string> {
  const bytes = new TextEncoder().encode(`${tool}\n${canonical(args)}`);
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Did this request's client declare form-mode elicitation? Read the same way as the tasks extension. */
export function clientDeclaresElicitation(ctx: { mcpReq: { envelope?: unknown; _meta?: unknown } }): boolean {
  const key = "io.modelcontextprotocol/clientCapabilities";
  for (const source of [ctx.mcpReq.envelope, ctx.mcpReq._meta]) {
    const caps = (source as Record<string, unknown> | undefined)?.[key] as { elicitation?: { form?: unknown } | Record<string, never> } | undefined;
    if (caps?.elicitation !== undefined) return true;
  }
  return false;
}

/** The codec for one request: bound to the company and user whose token this request carries. */
export function confirmationCodec(caller: Pick<TenantContext, "orgId" | "userId">, secret: string): RequestStateCodec<State> {
  return createRequestStateCodec<State>({
    key: secret, // the request-state secret, a Worker secret of at least 32 bytes; a shorter one stops the server at once
    ttlSeconds: CONFIRM_TTL_SECONDS,
    bind: () => `${caller.orgId}\u0000${caller.userId}`,
  });
}

type Handler = (args: Args, ctx: ServerContext) => unknown;
type Register = (name: string, config: { inputSchema?: unknown }, handler: Handler) => unknown;

/**
 * Puts the confirmation in front of every tool listed in PLANS, in one place, so a tool cannot forget it.
 * Call it after guardScopes and limitWriteTools: the wrapper added first runs first, so those two run before this.
 * A person who is not an admin skips it, so the tool gives them its own 403 and is never asked to confirm.
 */
export function confirmTools(server: McpServer, caller: TenantContext, codec: RequestStateCodec<State>): void {
  const register = server.registerTool.bind(server) as unknown as Register;
  (server as unknown as { registerTool: Register }).registerTool = (name, config, handler) => {
    const planFor = PLANS[name];
    if (!planFor) return register(name, config, handler);
    // The same schema plus one optional field, for the second call of the fallback.
    const schema = config.inputSchema as z.ZodObject;
    const withToken = { ...config, inputSchema: schema.extend({ confirmation_token: tokenField }) };

    return register(name, withToken, async (input, ctx) => {
      if (!isAdmin(caller)) return handler(input, ctx);
      const { confirmation_token: token, ...args } = input as Args & { confirmation_token?: string };
      const plan = planFor(args);
      if (!plan) return handler(args, ctx);

      const sum = await digest(name, args);
      const state = ctx.mcpReq.requestState<State | string | undefined>();

      // Second round of the elicitation: the codec already proved the state is ours, unexpired and for this person.
      if (state !== undefined) {
        if (typeof state !== "object" || state.kind !== KIND.elicit || state.tool !== name || state.args !== sum) {
          return failure(`That confirmation was for a different request, so it was not used.${NOTHING}`);
        }
        const typed = acceptedContent(ctx.mcpReq.inputResponses, "confirm", answer);
        if (!typed) return failure(`The confirmation was declined or not given.${NOTHING} Call the tool again to be asked again.`);
        if (typed.confirmation.trim() !== plan.phrase) return failure(`What was typed does not match "${plan.phrase}".${NOTHING}`);
        return handler(args, ctx);
      }

      // Second call of the fallback: the sealed token from the first call.
      if (token !== undefined) {
        let sealed: State;
        try {
          sealed = await codec.verify(token, ctx);
        } catch {
          // The codec says only malformed, mac, expired or bind, never the contents: one answer for all of them.
          return failure(`That confirmation token is not valid: it is missing a part, was changed, has expired (${CONFIRM_TTL_SECONDS / 60} minutes), or belongs to someone else.${NOTHING} Call the tool again without a token to start over.`);
        }
        if (sealed.kind !== KIND.token || sealed.tool !== name || sealed.args !== sum) {
          return failure(`That confirmation token was for a different request, so it was not used.${NOTHING}`);
        }
        return handler(args, ctx);
      }

      // First call: ask.
      if (clientDeclaresElicitation(ctx)) {
        return inputRequired({
          inputRequests: {
            confirm: inputRequired.elicit({
              message: `${plan.summary} To confirm, type: ${plan.phrase}`,
              requestedSchema: answer.extend({ confirmation: z.string().max(200).describe(`Type ${plan.phrase} to confirm`) }),
            }),
          },
          requestState: await codec.mint({ tool: name, args: sum, kind: KIND.elicit }, ctx),
        });
      }
      const sealed = await codec.mint({ tool: name, args: sum, kind: KIND.token }, ctx);
      return {
        ...failure(
          `Confirmation needed before this runs. ${plan.summary}${NOTHING} Show this to the person and ask if they want it. Only if they say yes, call ${name} again with exactly the same arguments plus confirmation_token set to: ${sealed}  (it works for ${CONFIRM_TTL_SECONDS / 60} minutes, for this person only).`,
        ),
        _meta: { confirmationRequired: true },
      };
    });
  };
}
