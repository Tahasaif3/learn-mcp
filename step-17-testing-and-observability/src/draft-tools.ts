import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { orderFailureMessage, placeOrder, NOT_FOUND } from "./orders";
import type { TenantData } from "./router";
import type { Caller } from "./tenant";
import { clean } from "./untrusted";
import { MAX_DRAFT_LINES, type DraftView, type UserState } from "./user-state";

const failure = (text: string) => ({ isError: true as const, content: [{ type: "text" as const, text }] });

type State = DurableObjectStub<UserState>;

const lineSchema = z.strictObject({
  product_id: z.number().int().positive(),
  quantity: z.number().int().positive().max(100_000),
});

const viewSchema = z.object({
  exists: z.boolean(),
  customer: z.object({ customer_id: z.number().int(), name: z.string() }).nullable(),
  ordered_on: z.string().nullable(),
  lines: z.array(z.object({ product_id: z.number().int(), name: z.string(), quantity: z.number().int(), unit_price: z.number(), line_total: z.number() })),
  total: z.number(),
  ready: z.boolean(),
  missing: z.array(z.string()),
  updated_at: z.string().nullable(),
});

const money = (n: number) => Math.round(n * 100) / 100;

/** Looks the draft's ids up in this company's data to show names and prices. Row-level security limits every lookup. */
async function describeDraft(data: TenantData, orgId: string, draft: DraftView | null): Promise<z.infer<typeof viewSchema>> {
  if (!draft) return { exists: false, customer: null, ordered_on: null, lines: [], total: 0, ready: false, missing: ["customer_id", "items"], updated_at: null };
  const { customer, products } = await data.run(async (client) => {
    const c =
      draft.customer_id === null
        ? null
        : (await client.query("select customer_id, name from customers where org_id = $1 and customer_id = $2", [orgId, draft.customer_id])).rows[0] ?? null;
    const p = draft.items.length
      ? (
          await client.query("select product_id, name, list_price::float8 as list_price from products where org_id = $1 and product_id = any($2::int[])", [
            orgId,
            draft.items.map((i) => i.product_id),
          ])
        ).rows
      : [];
    return { customer: c, products: p };
  });
  const byId = new Map(products.map((p) => [Number(p.product_id), p]));
  const lines = draft.items.map((i) => {
    const p = byId.get(i.product_id);
    const unit = Number(p?.list_price ?? 0);
    return { product_id: i.product_id, name: String(p?.name ?? "(not found)"), quantity: i.quantity, unit_price: unit, line_total: money(unit * i.quantity) };
  });
  const missing = [...(draft.customer_id === null ? ["customer_id"] : []), ...(draft.items.length === 0 ? ["items"] : [])];
  return {
    exists: true,
    customer: customer ? { customer_id: Number(customer.customer_id), name: String(customer.name) } : draft.customer_id === null ? null : { customer_id: draft.customer_id, name: "(not found)" },
    ordered_on: draft.ordered_on,
    lines,
    total: money(lines.reduce((sum, l) => sum + l.line_total, 0)),
    ready: missing.length === 0,
    missing,
    updated_at: draft.updatedAt,
  };
}

function draftText(v: z.infer<typeof viewSchema>): string {
  if (!v.exists) return "You have no draft order. Start one with add_to_draft.";
  const rows = v.lines.map((l) => `${l.quantity} x ${clean(l.name, 120)} (product ${l.product_id}) at ${l.unit_price} = ${l.line_total}`);
  return [
    `Draft order for ${v.customer ? `${clean(v.customer.name, 120)} (customer ${v.customer.customer_id})` : "no customer yet"}, dated ${v.ordered_on ?? "today (set when submitted)"}.`,
    ...(rows.length ? rows : ["No lines yet."]),
    `Total ${v.total}. ${v.ready ? "Ready: call submit_draft to save it." : `Not ready, still needs: ${v.missing.join(", ")}.`}`,
  ].join("\n");
}

/** A draft order the user builds over several messages. The draft lives in the user's UserState object, not in Neon. */
export function registerDraftTools(server: McpServer, caller: Caller, data: TenantData, state: State): void {
  server.registerTool(
    "add_to_draft",
    {
      title: "Add to the draft order",
      description:
        "Build your draft order over several messages. Set the customer_id and ordered_on (YYYY-MM-DD, optional: submit_draft uses today if you leave it out) and add product lines (product_id + quantity, at most 50 lines; adding a product that is already in the draft raises its quantity). Pass only what you want to change; call it again for more. The draft is yours alone and is kept for 24 hours after you last touch it. Nothing is saved as an order until you call submit_draft. It takes no user or company id: the draft is the signed-in user's. This counts toward your limit of 20 write calls per minute.",
      inputSchema: z.strictObject({
        customer_id: z.number().int().positive().optional(),
        ordered_on: z.string().date().optional(),
        items: z.array(lineSchema).min(1).max(MAX_DRAFT_LINES).optional(),
      }),
      outputSchema: viewSchema,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ customer_id, ordered_on, items }) => {
      if (customer_id === undefined && ordered_on === undefined && items === undefined) {
        return failure("Nothing to add. Pass customer_id, ordered_on and/or items.");
      }
      // Fail early, in the same words as create_order, when an id is not this company's.
      const known = await data.run(async (client) => {
        if (customer_id !== undefined) {
          const c = await client.query("select 1 from customers where org_id = $1 and customer_id = $2", [caller.orgId, customer_id]);
          if (c.rows.length === 0) return false;
        }
        if (items) {
          const ids = [...new Set(items.map((i) => i.product_id))];
          const p = await client.query("select product_id from products where org_id = $1 and product_id = any($2::int[])", [caller.orgId, ids]);
          if (p.rows.length !== ids.length) return false;
        }
        return true;
      });
      if (!known) return failure(NOT_FOUND);
      const result = await state.addToDraft({ customer_id, ordered_on, items });
      if (!result.ok) {
        return failure(
          result.reason === "submitting"
            ? "Your draft is being submitted right now. Wait a moment, then call view_draft."
            : `A draft can have at most ${MAX_DRAFT_LINES} lines.`,
        );
      }
      const v = await describeDraft(data, caller.orgId, result.draft);
      return { content: [{ type: "text", text: draftText(v) }], structuredContent: v };
    },
  );

  server.registerTool(
    "view_draft",
    {
      title: "View the draft order",
      description:
        "Show your current draft order: the customer, the lines with names and prices, the total, and whether it is ready to submit (and what is missing). Use it before submit_draft so the user can check it. It takes no input, because the draft is the signed-in user's, and it changes nothing. Reading does not count toward the write limit.",
      inputSchema: z.strictObject({}),
      outputSchema: viewSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      const v = await describeDraft(data, caller.orgId, await state.getDraft());
      return { content: [{ type: "text", text: draftText(v) }], structuredContent: v };
    },
  );

  server.registerTool(
    "clear_draft",
    {
      title: "Clear the draft order",
      description:
        "Throw away your draft order and start again. It deletes only your own draft and cannot be undone, so use it when the user asks to cancel or start over. It never touches saved orders. It takes no input.",
      inputSchema: z.strictObject({}),
      outputSchema: z.object({ cleared: z.boolean() }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async () => {
      const r = await state.clearDraft();
      return { content: [{ type: "text", text: r.cleared ? "Draft cleared." : "There was no draft to clear." }], structuredContent: r };
    },
  );

  server.registerTool(
    "submit_draft",
    {
      title: "Submit the draft order",
      description:
        "Save your draft as a real order (it needs a customer and at least one line; the date defaults to today). It uses the same checks as create_order, and the draft is deleted only after the order is saved, so if something fails the draft is still there to fix. It creates an order, so the user must have seen the draft first: if they have just said it looks right or asked you to save it, that is their confirmation and you call this straight away; otherwise call view_draft and ask. It takes no input and saves one order at most: a second call at the same moment is refused.",
      inputSchema: z.strictObject({}),
      outputSchema: z.object({ order_id: z.number().int(), ordered_on: z.string(), customer_id: z.number().int(), lines: z.number().int(), total: z.number() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async () => {
      const today = new Date().toISOString().slice(0, 10);
      const begun = await state.beginSubmit(today);
      if (!begun.ok) {
        if (begun.reason === "empty") return failure("Your draft is empty. Add a customer and at least one line with add_to_draft first.");
        if (begun.reason === "submitting") return failure("Your draft is already being submitted. Call view_draft to check, and do not submit again.");
        return failure(`Your draft is not complete yet. Still needed: ${begun.missing!.join(", ")}.`);
      }
      const { draft, token, draftId } = begun;
      try {
        // The draft's id is the order's source_ref: if an earlier submit saved the order but died before clearing the
        // draft, this retry finds that order instead of saving a second one.
        const { duplicate, ...created } = await placeOrder(
          data,
          caller.orgId,
          { customer_id: draft.customer_id!, ordered_on: draft.ordered_on!, items: draft.items },
          `draft:${draftId}`,
          caller,
        );
        await state.finishSubmit(token);
        const text = duplicate
          ? `This draft was already saved as order ${created.order_id} (an earlier submit finished saving but not clearing), so no second order was made. The draft is cleared now.`
          : `Created order ${created.order_id} on ${created.ordered_on} with ${created.lines} line(s), total ${created.total}. The draft is cleared.`;
        return { content: [{ type: "text", text }], structuredContent: created };
      } catch (err) {
        await state.abortSubmit(token);
        return failure(`${orderFailureMessage(err)} Your draft is kept: fix it with add_to_draft and submit again.`);
      }
    },
  );
}
