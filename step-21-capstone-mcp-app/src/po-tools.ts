import type { McpServer } from "@modelcontextprotocol/server";
import { UI } from "./widgets";
import type pg from "pg";
import { z } from "zod";
import { MAX_MOVEMENT, needsApproval } from "./inventory";
import { withSpan } from "./observe";
import { APPROVAL_EVENT, DELIVERY_EVENT, type PoParams } from "./po-workflow";
import type { TenantData } from "./router";
import { isAdmin, makeEnvelope, type TenantContext } from "./tenant";
import type { UserState } from "./user-state";
import { clean } from "./untrusted";

// Purchase orders. A person builds a DRAFT over several messages (kept in their own Durable Object), then submits it. Submitting saves the
// order in Neon and starts a Workflow that waits for a manager when the total is above the company's threshold, re-checks who may act,
// marks the order sent, and then waits for the goods. None of these tools takes a company or user ID: both come from the verified token.

const failure = (text: string) => ({ isError: true as const, content: [{ type: "text" as const, text }] });
const num = (v: unknown) => Number(v);
const cents = (v: unknown) => Math.round(Number(v) * 100);

type Stub = DurableObjectStub<UserState>;
type PoWorkflow = Workflow<PoParams>;
type Db = pg.Client;

const SETTINGS_DEFAULT = { threshold: "500.00", currency: "USD" };
async function settingsOf(db: Db, orgId: string): Promise<{ threshold: string; currency: string }> {
  const r = await db.query("select approval_threshold::text as t, currency from inventory.company_settings where org_id = $1", [orgId]);
  return r.rows[0] ? { threshold: String(r.rows[0].t), currency: String(r.rows[0].currency).trim() } : SETTINGS_DEFAULT;
}

const NEXT: Record<string, string> = {
  pending_approval: "Waiting for a manager to approve or reject it.",
  approved: "Approved. It is being sent to the supplier.",
  sent: "Sent to the supplier. Record the delivery with confirm_delivery when the goods arrive.",
  received: "Received. The stock has been added.",
  rejected: "Not sent.",
  cancelled: "Cancelled. Nothing was ordered.",
};

const lineOut = z.object({ product_id: z.number(), sku: z.string(), name: z.string(), unit: z.string(), quantity: z.number(), unit_cost: z.number(), line_total: z.number() });

/** The draft with product names and today's costs, for show_po_draft and for submit's checks. Costs here are for display; submit re-reads them. */
async function describeDraft(db: Db, orgId: string, draft: { supplier_id: number; note: string | null; lines: { product_id: number; quantity: number }[] }) {
  const sup = await db.query("select name, lead_time_days from inventory.suppliers where org_id = $1 and supplier_id = $2", [orgId, draft.supplier_id]);
  const ids = draft.lines.map((l) => l.product_id);
  const prods = ids.length
    ? await db.query("select product_id, sku, name, unit, unit_cost::text as unit_cost, supplier_id, active from inventory.products where org_id = $1 and product_id = any($2::bigint[])", [orgId, ids])
    : { rows: [] as Record<string, unknown>[] };
  const byId = new Map(prods.rows.map((p) => [num(p.product_id), p]));
  const lines = draft.lines.map((l) => {
    const p = byId.get(l.product_id);
    const c = p ? cents(p.unit_cost) : 0;
    return { product_id: l.product_id, sku: p ? String(p.sku) : "?", name: p ? String(p.name) : "(unknown product)", unit: p ? String(p.unit) : "", quantity: l.quantity, unit_cost: c / 100, line_total: (c * l.quantity) / 100, _ok: !!p && p.active === true && num(p.supplier_id) === draft.supplier_id };
  });
  const totalCents = lines.reduce((s, l) => s + Math.round(l.line_total * 100), 0);
  return { supplier: sup.rows[0] ? { name: String(sup.rows[0].name), lead_time_days: num(sup.rows[0].lead_time_days) } : null, lines, totalCents };
}

export function registerPoTools(server: McpServer, caller: TenantContext, data: TenantData, state: Stub, workflow: PoWorkflow): void {
  server.registerTool(
    "create_purchase_order_draft",
    {
      title: "Start a purchase order draft",
      description:
        "Start a purchase-order draft for ONE supplier (supplier_id from list_suppliers). Then add products with add_po_line, look at it with show_po_draft, and send it with submit_purchase_order. Nothing is ordered until it is submitted. If you already have a draft with lines, this refuses unless replace_existing is true, so a second 'start an order' cannot throw your work away by accident.",
      inputSchema: z.strictObject({
        supplier_id: z.number().int().positive(),
        note: z.string().trim().max(500).optional().describe("Optional note for the order, for example 'urgent, site delivery Friday'."),
        replace_existing: z.boolean().default(false).describe("Only true when the person has said to throw away their current draft."),
      }),
      outputSchema: z.object({ supplier_id: z.number(), supplier: z.string(), lines: z.number() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ supplier_id, note, replace_existing }) => {
      const sup = await data.run((db) => db.query("select name from inventory.suppliers where org_id = $1 and supplier_id = $2", [caller.orgId, supplier_id]));
      if (!sup.rows[0]) return failure("No supplier with that id in your company. Use list_suppliers to find it. Nothing was changed.");
      const started = await state.startDraft(supplier_id, note ?? null, replace_existing);
      if (!started.ok && started.reason === "submitting") return failure("Your draft is being submitted right now. Wait a moment and try again. Nothing was changed.");
      if (!started.ok) return failure(`You already have a draft for supplier ${started.draft.supplier_id} with ${started.draft.lines.length} line(s). Keep adding to it with add_po_line, or start again with replace_existing set to true if the person wants to throw it away. Nothing was changed.`);
      const name = String(sup.rows[0].name);
      return {
        content: [{ type: "text", text: `Started a draft for ${clean(name)}. Add products with add_po_line.` }],
        structuredContent: { supplier_id, supplier: name, lines: 0 },
      };
    },
  );

  server.registerTool(
    "add_po_line",
    {
      title: "Add a product to the draft",
      description:
        "Add a quantity of one product to your purchase-order draft (mode add, the default: the same product twice becomes one line with the sum), or set the line to an exact quantity (mode set; a quantity of 0 removes the line). The product must belong to the draft's supplier. Use list_low_stock first to see what is worth ordering.",
      inputSchema: z.strictObject({
        product_id: z.number().int().positive(),
        quantity: z.number().int().min(0).max(MAX_MOVEMENT),
        mode: z.enum(["add", "set"]).default("add"),
      }),
      outputSchema: z.object({ lines: z.number(), units: z.number() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ product_id, quantity, mode }) => {
      if (mode === "add" && quantity === 0) return failure("To add, the quantity must be at least 1. To remove a line, use mode set with quantity 0. Nothing was changed.");
      const draft = await state.getDraft();
      if (!draft) return failure("You have no draft. Start one with create_purchase_order_draft. Nothing was changed.");
      if (quantity > 0) {
        const p = await data.run((db) =>
          db.query("select name, supplier_id, active from inventory.products where org_id = $1 and product_id = $2", [caller.orgId, product_id]),
        );
        const row = p.rows[0];
        if (!row) return failure("No product with that id in your company. Use list_products to find it. Nothing was changed.");
        if (row.active !== true) return failure(`"${clean(row.name)}" is no longer sold, so it cannot be ordered. Nothing was changed.`);
        if (num(row.supplier_id) !== draft.supplier_id) {
          return failure(`"${clean(row.name)}" comes from supplier ${num(row.supplier_id)}, but this draft is for supplier ${draft.supplier_id}. One order has one supplier: submit this one first, then start another. Nothing was changed.`);
        }
      }
      const r = await state.changeLine(product_id, quantity, mode);
      if (!r.ok) {
        const why = { no_draft: "You have no draft.", submitting: "Your draft is being submitted right now.", too_many_lines: "A purchase order can have at most 50 lines.", no_such_line: "That product is not on the draft." }[r.reason];
        return failure(`${why} Nothing was changed.`);
      }
      const units = r.draft.lines.reduce((s, l) => s + l.quantity, 0);
      return {
        content: [{ type: "text", text: `The draft now has ${r.draft.lines.length} line(s), ${units} unit(s) in all.` }],
        structuredContent: { lines: r.draft.lines.length, units },
      };
    },
  );

  server.registerTool(
    "show_po_draft",
    {
      title: "Show my purchase order draft",
      description:
        "Show your purchase-order draft: the supplier, each line with today's unit cost and line total, the order total, and whether a manager will have to approve it before it is sent (when the total is above the company's threshold). Use it before submit_purchase_order, and whenever the person asks what is in the order.",
      inputSchema: z.strictObject({}),
      outputSchema: z.object({
        draft: z
          .object({
            supplier: z.string(),
            lead_time_days: z.number(),
            note: z.string().nullable(),
            lines: z.array(lineOut),
            total: z.number(),
            currency: z.string(),
            approval_threshold: z.number(),
            needs_approval: z.boolean(),
          })
          .nullable(),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: UI.purchaseOrders } },
    },
    async () => {
      const draft = await state.getDraft();
      if (!draft) return { content: [{ type: "text", text: "You have no draft. Start one with create_purchase_order_draft." }], structuredContent: { draft: null } };
      const { d, settings } = await data.run(async (db) => ({ d: await describeDraft(db, caller.orgId, draft), settings: await settingsOf(db, caller.orgId) }));
      const total = d.totalCents / 100;
      const out = {
        supplier: d.supplier?.name ?? "(unknown supplier)",
        lead_time_days: d.supplier?.lead_time_days ?? 0,
        note: draft.note,
        lines: d.lines.map(({ _ok, ...l }) => l),
        total,
        currency: settings.currency,
        approval_threshold: Number(settings.threshold),
        needs_approval: needsApproval(total, Number(settings.threshold)),
      };
      const text = [
        `Draft for ${clean(out.supplier)} (lead time ${out.lead_time_days} days)${out.note ? `, note: ${clean(out.note, 200)}` : ""}.`,
        ...out.lines.map((l) => `${l.sku} | ${clean(l.name)} | ${l.quantity} ${clean(l.unit, 20)} x ${l.unit_cost.toFixed(2)} = ${l.line_total.toFixed(2)}`),
        `Total ${out.total.toFixed(2)} ${out.currency}. ${out.needs_approval ? `This is above the ${out.approval_threshold.toFixed(2)} threshold, so a manager must approve it before it is sent.` : "This is within the threshold, so it is sent without a manager's approval."}`,
      ].join("\n");
      return { content: [{ type: "text", text }], structuredContent: { draft: out } };
    },
  );

  server.registerTool(
    "submit_purchase_order",
    {
      title: "Submit the purchase order",
      description:
        "Submit your purchase-order draft. The order is saved at today's unit costs. If its total is above the company's approval threshold it waits for a manager (who decides with approve_purchase_order); otherwise it is sent at once. Submitting the same draft twice saves one order. It takes no input: it submits the draft that show_po_draft shows. If the person has already seen the draft (in this chat) and says to send or submit it, call this at once; call show_po_draft first only when they have not seen the current draft.",
      inputSchema: z.strictObject({}),
      outputSchema: z.object({ order_id: z.number(), status: z.string(), total: z.number(), needs_approval: z.boolean(), next: z.string() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async () => {
      const begun = await state.beginSubmit();
      if (!begun.ok) {
        const why = { no_draft: "You have no draft to submit.", empty: "Your draft has no lines. Add some with add_po_line.", submitting: "Your draft is already being submitted. Check get_purchase_order_status in a moment." }[begun.reason];
        return failure(`${why} Nothing was changed.`);
      }
      const abort = async (text: string) => {
        await state.abortSubmit(begun.token);
        return failure(`${text} Nothing was ordered, and your draft is kept.`);
      };
      try {
        const saved = await data.run(async (db) => {
          const existing = await db.query("select po_id, status, workflow_id from inventory.purchase_orders where org_id = $1 and draft_id = $2", [caller.orgId, begun.draftId]);
          const settings = await settingsOf(db, caller.orgId);
          const d = await describeDraft(db, caller.orgId, begun.draft);
          if (existing.rows[0]) {
            // A retry of a submit that was cut short: the order is already saved, so reuse it.
            const poId = num(existing.rows[0].po_id);
            return { poId, status: String(existing.rows[0].status), workflowId: existing.rows[0].workflow_id ? String(existing.rows[0].workflow_id) : null, totalCents: d.totalCents, settings, lead: d.supplier?.lead_time_days ?? 0, reused: true as const };
          }
          if (!d.supplier) return { problem: "That supplier no longer exists." };
          const bad = d.lines.find((l) => !l._ok);
          if (bad) return { problem: `"${clean(bad.name)}" is no longer sold by this supplier or no longer exists. Remove it with add_po_line (mode set, quantity 0).` };
          const needs = needsApproval(d.totalCents / 100, Number(settings.threshold));
          const status = needs ? "pending_approval" : "approved";
          const created = await db.query(
            "insert into inventory.purchase_orders (org_id, supplier_id, status, note, created_by, draft_id, decided_note) values ($1, $2, $3, $4, $5, $6, $7) returning po_id",
            [caller.orgId, begun.draft.supplier_id, status, begun.draft.note, caller.userId, begun.draftId, needs ? null : "Within the approval threshold, so no manager was needed."],
          );
          const poId = num(created.rows[0]!.po_id);
          for (const [i, l] of d.lines.entries()) {
            await db.query("insert into inventory.purchase_order_lines (org_id, po_id, line_no, product_id, quantity, unit_cost) values ($1, $2, $3, $4, $5, $6)", [caller.orgId, poId, i + 1, l.product_id, l.quantity, l.unit_cost.toFixed(2)]);
          }
          return { poId, status, workflowId: null, totalCents: d.totalCents, settings, lead: d.supplier.lead_time_days, reused: false as const };
        });
        if ("problem" in saved) return abort(saved.problem as string);

        const needs = saved.status === "pending_approval";
        let workflowId = saved.workflowId;
        if (!workflowId && (saved.status === "pending_approval" || saved.status === "approved")) {
          workflowId = `po-${saved.poId}-${crypto.randomUUID()}`;
          try {
            const id = workflowId;
            await withSpan("workflow.create", { "workflow.name": "po-approval" }, () =>
              workflow.create({ id, params: { envelope: makeEnvelope(caller), poId: saved.poId, needsApproval: needs, leadTimeDays: saved.lead } }),
            );
          } catch {
            await data.run((db) => db.query("update inventory.purchase_orders set status = 'cancelled', decided_note = 'The order could not be started, so it was cancelled.', updated_at = now() where org_id = $1 and po_id = $2 and workflow_id is null", [caller.orgId, saved.poId]));
            return abort("The order could not be started.");
          }
          await data.run((db) => db.query("update inventory.purchase_orders set workflow_id = $3 where org_id = $1 and po_id = $2", [caller.orgId, saved.poId, workflowId]));
        }
        await state.finishSubmit(begun.token);
        const total = saved.totalCents / 100;
        const next = needs ? "It is waiting for a manager to approve it (approve_purchase_order)." : "It is within the approval threshold, so it is being sent now.";
        return {
          content: [{ type: "text", text: `Saved purchase order ${saved.poId} for ${total.toFixed(2)} ${saved.settings.currency}. ${next}` }],
          structuredContent: { order_id: saved.poId, status: saved.status, total, needs_approval: needs, next },
        };
      } catch (error) {
        await state.abortSubmit(begun.token);
        throw error;
      }
    },
  );

  server.registerTool(
    "approve_purchase_order",
    {
      title: "Approve or reject a purchase order",
      description:
        "A manager decides a purchase order that is waiting for approval: approve it (it is then sent to the supplier) or reject it (nothing is ordered). Only a company admin (a manager) may use it. Approving asks the manager to confirm first. Use get_purchase_order_status to see which orders are waiting and their totals.",
      inputSchema: z.strictObject({
        order_id: z.number().int().positive(),
        decision: z.enum(["approve", "reject"]),
        reason: z.string().trim().max(300).optional().describe("Optional, shown on the order, for example why it was rejected."),
      }),
      outputSchema: z.object({ order_id: z.number(), status: z.string() }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
    async ({ order_id, decision, reason }) => {
      if (!isAdmin(caller)) return failure("403 Forbidden: only a company manager (admin) can approve or reject purchase orders. Ask a manager of your company.");
      const done = await data.run(async (db) => {
        const found = await db.query("select status, workflow_id from inventory.purchase_orders where org_id = $1 and po_id = $2 for update", [caller.orgId, order_id]);
        const row = found.rows[0];
        if (!row) return { missing: true as const };
        if (row.status !== "pending_approval") return { status: String(row.status) };
        const to = decision === "approve" ? "approved" : "rejected";
        await db.query(
          "update inventory.purchase_orders set status = $3, approved_by = $4, decided_note = $5, updated_at = now() where org_id = $1 and po_id = $2",
          [caller.orgId, order_id, to, caller.userId, reason ?? null],
        );
        return { ok: true as const, workflowId: row.workflow_id ? String(row.workflow_id) : null, to };
      });
      if ("missing" in done) return failure("No purchase order with that id in your company. Use get_purchase_order_status. Nothing was changed.");
      if ("status" in done) return failure(`Order ${order_id} is not waiting for approval (its status is ${done.status}). Nothing was changed.`);
      if (done.workflowId) {
        try {
          const instance = await workflow.get(done.workflowId);
          await instance.sendEvent({ type: APPROVAL_EVENT, payload: { approverId: caller.userId, decision } });
        } catch {
          // The decision could not reach the order's Workflow. Put the order back, so it is not left "approved" but never sent.
          await data.run((db) => db.query("update inventory.purchase_orders set status = 'pending_approval', approved_by = null, decided_note = null, updated_at = now() where org_id = $1 and po_id = $2 and status = $3", [caller.orgId, order_id, done.to]));
          return failure(`The decision could not be delivered to the order, so it is still waiting for approval. Try again in a moment. Nothing was changed.`);
        }
      }
      const text = decision === "approve" ? `Approved purchase order ${order_id}. It is being sent to the supplier.` : `Rejected purchase order ${order_id}. Nothing will be ordered.`;
      return { content: [{ type: "text", text }], structuredContent: { order_id, status: done.to } };
    },
  );

  server.registerTool(
    "confirm_delivery",
    {
      title: "Record a delivery",
      description:
        "Record that the goods of a SENT purchase order have arrived. It adds every line's quantity to stock as a receipt and marks the order received. It can be done once per order: a second call changes nothing. (Partial deliveries are not supported yet: record a short delivery with record_stock_movement instead, and note it.)",
      inputSchema: z.strictObject({ order_id: z.number().int().positive() }),
      outputSchema: z.object({ order_id: z.number(), lines: z.number(), units: z.number() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ order_id }) => {
      const done = await data.run(async (db) => {
        const found = await db.query("select status, workflow_id from inventory.purchase_orders where org_id = $1 and po_id = $2 for update", [caller.orgId, order_id]);
        const row = found.rows[0];
        if (!row) return { missing: true as const };
        if (row.status === "received") return { already: true as const };
        if (row.status !== "sent") return { status: String(row.status) };
        const lines = await db.query("select product_id, quantity from inventory.purchase_order_lines where org_id = $1 and po_id = $2 order by line_no", [caller.orgId, order_id]);
        for (const l of lines.rows) {
          await db.query("insert into inventory.stock_movements (org_id, product_id, quantity, reason, note, po_id, created_by) values ($1, $2, $3, 'receipt', $4, $5, $6)", [caller.orgId, l.product_id, l.quantity, `Delivery of order ${order_id}`, order_id, caller.userId]);
        }
        await db.query("update inventory.purchase_orders set status = 'received', updated_at = now() where org_id = $1 and po_id = $2", [caller.orgId, order_id]);
        return { ok: true as const, lines: lines.rows.length, units: lines.rows.reduce((s, l) => s + num(l.quantity), 0), workflowId: row.workflow_id ? String(row.workflow_id) : null };
      });
      if ("missing" in done) return failure("No purchase order with that id in your company. Use get_purchase_order_status. Nothing was changed.");
      if ("already" in done) return failure(`Order ${order_id} was already received, and its stock was added once. Nothing was changed.`);
      if ("status" in done) return failure(`Order ${order_id} cannot be received yet: its status is ${done.status}, and only a sent order can be. Nothing was changed.`);
      if (done.workflowId) {
        // Tell the order's Workflow to stop waiting. The order is already marked received, so a failure here changes nothing important.
        try {
          await (await workflow.get(done.workflowId)).sendEvent({ type: DELIVERY_EVENT, payload: { by: caller.userId } });
        } catch {
          /* the Workflow had already finished */
        }
      }
      return {
        content: [{ type: "text", text: `Recorded the delivery of order ${order_id}: ${done.units} unit(s) on ${done.lines} line(s) added to stock.` }],
        structuredContent: { order_id, lines: done.lines, units: done.units },
      };
    },
  );

  server.registerTool(
    "get_purchase_order_status",
    {
      title: "Purchase order status",
      description:
        "Show purchase orders. With order_id: that order's supplier, lines, total, status, what happens next and how many late-delivery reminders it has. Without: the open orders (waiting for approval, approved or sent), newest first. Use it for 'where is my order', 'what is waiting for approval' and 'what have we ordered'.",
      inputSchema: z.strictObject({ order_id: z.number().int().positive().optional() }),
      outputSchema: z.object({
        orders: z.array(
          z.object({
            order_id: z.number(),
            supplier: z.string(),
            status: z.string(),
            total: z.number(),
            lines: z.number(),
            next: z.string(),
            reminders: z.number(),
            note: z.string().nullable(),
            decided_note: z.string().nullable(),
            items: z.array(z.object({ sku: z.string(), name: z.string(), quantity: z.number(), unit_cost: z.number() })).optional(),
          }),
        ),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: UI.purchaseOrders } },
    },
    async ({ order_id }) => {
      const rows = await data.run(async (db) => {
        const r = await db.query(
          `select o.po_id, sup.name as supplier, o.status, t.total::float8 as total, t.lines, o.reminders, o.note, o.decided_note
           from inventory.purchase_orders o
           join inventory.suppliers sup on sup.org_id = o.org_id and sup.supplier_id = o.supplier_id
           join inventory.purchase_order_totals t on t.org_id = o.org_id and t.po_id = o.po_id
           where o.org_id = $1 and (($2::bigint is not null and o.po_id = $2) or ($2::bigint is null and o.status in ('pending_approval', 'approved', 'sent')))
           order by o.created_at desc, o.po_id desc limit 25`,
          [caller.orgId, order_id ?? null],
        );
        const items = order_id
          ? (await db.query(
              `select p.sku, p.name, l.quantity, l.unit_cost::float8 as unit_cost from inventory.purchase_order_lines l
               join inventory.products p on p.org_id = l.org_id and p.product_id = l.product_id
               where l.org_id = $1 and l.po_id = $2 order by l.line_no`,
              [caller.orgId, order_id],
            )).rows
          : [];
        return { orders: r.rows, items };
      });
      if (order_id && rows.orders.length === 0) return failure("No purchase order with that id in your company.");
      const orders = rows.orders.map((o) => ({
        order_id: num(o.po_id),
        supplier: String(o.supplier),
        status: String(o.status),
        total: num(o.total),
        lines: num(o.lines),
        next: `${NEXT[String(o.status)] ?? ""}${num(o.reminders) > 0 && o.status === "sent" ? ` The goods are late: ${num(o.reminders)} reminder(s) recorded.` : ""}`.trim(),
        reminders: num(o.reminders),
        note: o.note === null ? null : String(o.note),
        decided_note: o.decided_note === null ? null : String(o.decided_note),
        ...(order_id ? { items: rows.items.map((i) => ({ sku: String(i.sku), name: String(i.name), quantity: num(i.quantity), unit_cost: num(i.unit_cost) })) } : {}),
      }));
      const text = orders.length
        ? orders.map((o) => `Order ${o.order_id} | ${clean(o.supplier)} | ${o.status} | ${o.total.toFixed(2)} | ${o.lines} line(s) | ${o.next}${o.decided_note ? ` | ${clean(o.decided_note, 200)}` : ""}`).join("\n")
        : "No open purchase orders.";
      return { content: [{ type: "text", text }], structuredContent: { orders } };
    },
  );
}
