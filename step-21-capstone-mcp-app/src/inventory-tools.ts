import type { McpServer } from "@modelcontextprotocol/server";
import { UI } from "./widgets";
import { z } from "zod";
import { MAX_MOVEMENT, MOVEMENT_REASONS, checkMovement, isLow, money, negativeStockMessage, suggestedQuantity } from "./inventory";
import type { TenantData } from "./router";
import type { Caller } from "./tenant";
import { clean } from "./untrusted";

// The stockroom tools: products, stock, suppliers and the stock ledger. None takes a company or user ID: the company is the one chosen
// when the person connected, and every query also names it (org_id = $1) on top of row-level security, so a mistake in one is caught by
// the other. Stock on hand is always the SUM of a product's movements (the view inventory.stock_levels), never a number someone typed.

const failure = (text: string) => ({ isError: true as const, content: [{ type: "text" as const, text }] });
const num = (v: unknown) => Number(v);

const productRow = z.object({
  product_id: z.number(),
  sku: z.string(),
  name: z.string(),
  unit: z.string(),
  on_hand: z.number(),
  reorder_point: z.number(),
  reorder_qty: z.number(),
  low: z.boolean(),
  supplier: z.string(),
});

/** LIKE treats % and _ as wildcards; a search for "50%" must find "50%", not everything. */
const likeEscape = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

export function registerInventoryTools(server: McpServer, caller: Caller, data: TenantData): void {
  server.registerTool(
    "list_products",
    {
      title: "List products and stock",
      description:
        "Show the company's products with how many are on hand, the reorder point and the supplier, as a stock table. Use it for 'what do we have', 'show stock', 'what do we stock from <supplier>' or 'find <product>'. Optional filters: supplier_id, a text search on name or SKU, low_only (only products at or below their reorder point) or out_of_stock (only products with nothing on hand: use it for 'what is out of stock', not low_only). Returns one page (default 20, max 50) and a next_cursor. For a single product's history use get_stock_level; for what to reorder use list_low_stock.",
      inputSchema: z.strictObject({
        supplier_id: z.number().int().positive().optional().describe("Only this supplier's products (from list_suppliers)."),
        search: z.string().trim().min(1).max(80).optional().describe("Part of a product name or SKU."),
        low_only: z.boolean().default(false).describe("Only products at or below their reorder point."),
        out_of_stock: z.boolean().default(false).describe("Only products with nothing on hand (zero or less)."),
        cursor: z.string().max(40).optional().describe("Opaque cursor from a previous list_products call."),
        limit: z.number().int().min(1).max(50).default(20),
      }),
      outputSchema: z.object({ products: z.array(productRow), next_cursor: z.string().nullable(), summary: z.string() }),
      annotations: { readOnlyHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: UI.stockTable } },
    },
    async ({ supplier_id, search, low_only, out_of_stock, cursor, limit }) => {
      const after = cursor === undefined ? 0 : /^\d{1,15}$/.test(cursor) ? Number(cursor) : null;
      if (after === null) return failure("Invalid cursor. Pass next_cursor exactly as returned.");
      const rows = await data.run(async (client) => {
        const r = await client.query(
          `select s.product_id, s.sku, s.name, s.unit, s.on_hand::int as on_hand, s.reorder_point, s.reorder_qty, sup.name as supplier
           from inventory.stock_levels s
           join inventory.suppliers sup on sup.org_id = s.org_id and sup.supplier_id = s.supplier_id
           where s.org_id = $1 and s.active and s.product_id > $2
             and ($3::bigint is null or s.supplier_id = $3)
             and ($4::text is null or s.name ilike '%' || $4 || '%' escape '\\' or s.sku ilike '%' || $4 || '%' escape '\\')
             and (not $5 or s.on_hand <= s.reorder_point)
             and (not $7 or s.on_hand <= 0)
           order by s.product_id
           limit $6`,
          [caller.orgId, after, supplier_id ?? null, search ? likeEscape(search) : null, low_only, limit, out_of_stock],
        );
        return r.rows;
      });
      const products = rows.map((r) => ({
        product_id: num(r.product_id),
        sku: String(r.sku),
        name: String(r.name),
        unit: String(r.unit),
        on_hand: num(r.on_hand),
        reorder_point: num(r.reorder_point),
        reorder_qty: num(r.reorder_qty),
        low: isLow(num(r.on_hand), num(r.reorder_point)),
        supplier: String(r.supplier),
      }));
      const last = products[products.length - 1];
      const next_cursor = products.length === limit && last ? String(last.product_id) : null;
      const lowCount = products.filter((p) => p.low).length;
      const summary = `${products.length} product(s) on this page, ${lowCount} at or below the reorder point.${next_cursor ? " More pages available." : " End of list."}`;
      const lines = products.map((p) => `${p.sku} | ${clean(p.name)} | ${p.on_hand} ${clean(p.unit, 20)} | reorder at ${p.reorder_point}${p.low ? " | LOW" : ""} | ${clean(p.supplier)}`);
      return { content: [{ type: "text", text: [summary, ...lines].join("\n") }], structuredContent: { products, next_cursor, summary } };
    },
  );

  server.registerTool(
    "get_stock_level",
    {
      title: "Get one product's stock",
      description:
        "Show one product's stock on hand, its reorder point and quantity, its supplier, and its ten most recent stock movements (who changed it, why and when). Identify the product by product_id or by sku (one of the two). Use it for 'how many X do we have', 'what happened to X' and 'what moved lately' when one product is meant, including a product already named earlier in the chat.",
      inputSchema: z.strictObject({
        product_id: z.number().int().positive().optional(),
        sku: z.string().trim().min(1).max(40).optional().describe("The product's SKU, for example D-CEM-50."),
      }),
      outputSchema: z.object({
        product: productRow.extend({ unit_cost: z.number() }),
        recent_movements: z.array(z.object({ quantity: z.number(), reason: z.string(), note: z.string().nullable(), at: z.string() })),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ product_id, sku }) => {
      if ((product_id === undefined) === (sku === undefined)) return failure("Give either product_id or sku, not both and not neither.");
      const found = await data.run(async (client) => {
        const p = await client.query(
          `select s.product_id, s.sku, s.name, s.unit, s.unit_cost::float8 as unit_cost, s.on_hand::int as on_hand, s.reorder_point, s.reorder_qty, sup.name as supplier
           from inventory.stock_levels s
           join inventory.suppliers sup on sup.org_id = s.org_id and sup.supplier_id = s.supplier_id
           where s.org_id = $1 and (($2::bigint is not null and s.product_id = $2) or ($3::text is not null and s.sku = $3))`,
          [caller.orgId, product_id ?? null, sku ?? null],
        );
        const row = p.rows[0];
        if (!row) return null;
        const m = await client.query(
          `select quantity, reason, note, created_at from inventory.stock_movements
           where org_id = $1 and product_id = $2 order by created_at desc, movement_id desc limit 10`,
          [caller.orgId, row.product_id],
        );
        return { row, movements: m.rows };
      });
      if (!found) return failure("No product with that id or SKU in your company. Use list_products to find it.");
      const { row, movements } = found;
      const product = {
        product_id: num(row.product_id),
        sku: String(row.sku),
        name: String(row.name),
        unit: String(row.unit),
        unit_cost: num(row.unit_cost),
        on_hand: num(row.on_hand),
        reorder_point: num(row.reorder_point),
        reorder_qty: num(row.reorder_qty),
        low: isLow(num(row.on_hand), num(row.reorder_point)),
        supplier: String(row.supplier),
      };
      const recent_movements = movements.map((x) => ({
        quantity: num(x.quantity),
        reason: String(x.reason),
        note: x.note === null ? null : String(x.note),
        at: new Date(String(x.created_at)).toISOString(),
      }));
      const text = [
        `${product.sku} ${clean(product.name)}: ${product.on_hand} ${clean(product.unit, 20)} on hand${product.low ? " (LOW: at or below the reorder point)" : ""}. Reorder at ${product.reorder_point}, usual order ${product.reorder_qty}. Supplier ${clean(product.supplier)}, unit cost ${money(product.unit_cost)}.`,
        "Recent movements:",
        ...recent_movements.map((x) => `${x.at.slice(0, 10)} | ${x.quantity > 0 ? "+" : ""}${x.quantity} | ${x.reason}${x.note ? ` | ${clean(x.note, 100)}` : ""}`),
      ].join("\n");
      return { content: [{ type: "text", text }], structuredContent: { product, recent_movements } };
    },
  );

  server.registerTool(
    "list_low_stock",
    {
      title: "List products to reorder",
      description:
        "List the products at or below their reorder point, most urgent first, each with the supplier, its lead time, how many are already on an open purchase order, and a suggested quantity to order (nothing is suggested when what is on hand plus on order is already above the reorder point). Use it for 'what should we reorder', 'what is running low' and the start of a purchase order. It only reads: it orders nothing.",
      inputSchema: z.strictObject({ limit: z.number().int().min(1).max(50).default(25) }),
      outputSchema: z.object({
        items: z.array(
          z.object({
            product_id: z.number(),
            sku: z.string(),
            name: z.string(),
            on_hand: z.number(),
            reorder_point: z.number(),
            on_order: z.number(),
            suggested_quantity: z.number(),
            supplier: z.string(),
            lead_time_days: z.number(),
          }),
        ),
        summary: z.string(),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: UI.stockTable } },
    },
    async ({ limit }) => {
      const rows = await data.run(async (client) => {
        const r = await client.query(
          `select s.product_id, s.sku, s.name, s.on_hand::int as on_hand, s.reorder_point, s.reorder_qty, sup.name as supplier, sup.lead_time_days,
                  coalesce(o.on_order, 0)::int as on_order
           from inventory.stock_levels s
           join inventory.suppliers sup on sup.org_id = s.org_id and sup.supplier_id = s.supplier_id
           left join (
             select l.org_id, l.product_id, sum(l.quantity) as on_order
             from inventory.purchase_order_lines l
             join inventory.purchase_orders p on p.org_id = l.org_id and p.po_id = l.po_id
             where p.status in ('pending_approval', 'approved', 'sent')
             group by l.org_id, l.product_id
           ) o on o.org_id = s.org_id and o.product_id = s.product_id
           where s.org_id = $1 and s.active and s.on_hand <= s.reorder_point
           order by (s.on_hand - s.reorder_point), s.sku
           limit $2`,
          [caller.orgId, limit],
        );
        return r.rows;
      });
      const items = rows.map((r) => ({
        product_id: num(r.product_id),
        sku: String(r.sku),
        name: String(r.name),
        on_hand: num(r.on_hand),
        reorder_point: num(r.reorder_point),
        on_order: num(r.on_order),
        suggested_quantity: suggestedQuantity(num(r.on_hand), num(r.on_order), num(r.reorder_point), num(r.reorder_qty)),
        supplier: String(r.supplier),
        lead_time_days: num(r.lead_time_days),
      }));
      const summary = `${items.length} product(s) at or below the reorder point; ${items.filter((i) => i.suggested_quantity > 0).length} need an order.`;
      const lines = items.map(
        (i) => `${i.sku} | ${clean(i.name)} | on hand ${i.on_hand} (reorder at ${i.reorder_point}) | on order ${i.on_order} | suggest ${i.suggested_quantity} | ${clean(i.supplier)}, ${i.lead_time_days} days`,
      );
      return { content: [{ type: "text", text: [summary, ...lines].join("\n") }], structuredContent: { items, summary } };
    },
  );

  server.registerTool(
    "list_suppliers",
    {
      title: "List suppliers",
      description:
        "List the company's suppliers with their lead time in days, payment terms and how many products each supplies. Use it for 'who do we buy from' and to find a supplier_id for list_products.",
      inputSchema: z.strictObject({}),
      outputSchema: z.object({
        suppliers: z.array(z.object({ supplier_id: z.number(), name: z.string(), lead_time_days: z.number(), payment_terms: z.string(), products: z.number() })),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      const rows = await data.run(async (client) => {
        const r = await client.query(
          `select sup.supplier_id, sup.name, sup.lead_time_days, sup.payment_terms, count(p.product_id)::int as products
           from inventory.suppliers sup
           left join inventory.products p on p.org_id = sup.org_id and p.supplier_id = sup.supplier_id and p.active
           where sup.org_id = $1 group by sup.org_id, sup.supplier_id order by sup.name`,
          [caller.orgId],
        );
        return r.rows;
      });
      const suppliers = rows.map((r) => ({
        supplier_id: num(r.supplier_id),
        name: String(r.name),
        lead_time_days: num(r.lead_time_days),
        payment_terms: String(r.payment_terms),
        products: num(r.products),
      }));
      const text = suppliers.map((s) => `${s.supplier_id} | ${clean(s.name)} | ${s.lead_time_days} days | ${clean(s.payment_terms, 60)} | ${s.products} products`).join("\n");
      return { content: [{ type: "text", text: text || "(no suppliers)" }], structuredContent: { suppliers } };
    },
  );

  server.registerTool(
    "record_stock_movement",
    {
      title: "Record a stock movement",
      description:
        "Record one change to a product's stock: a receipt (goods arrived, positive quantity), a sale (goods left, negative quantity), an adjustment (damage, loss, found stock: either sign) or a count (after counting the shelf: give counted_total, the number on the shelf, and the server works out the difference, so there is no need to look up the stock first). The ledger only grows: a mistake is fixed by recording the opposite movement, never by editing. It refuses a movement that would take stock below zero. Use it when the person says goods arrived, sold, broke or were counted.",
      inputSchema: z.strictObject({
        product_id: z.number().int().positive(),
        quantity: z.number().int().min(-MAX_MOVEMENT).max(MAX_MOVEMENT).optional().describe("For receipt, sale and adjustment: positive adds stock, negative takes it away. Never zero. Leave out for a count."),
        counted_total: z.number().int().min(0).max(MAX_MOVEMENT).optional().describe("For a count only: how many units are on the shelf now."),
        reason: z.enum(MOVEMENT_REASONS),
        note: z.string().trim().max(200).optional().describe("Optional, for example 'cracked in transit' or 'shelf count 12 March'."),
      }),
      outputSchema: z.object({ product_id: z.number(), sku: z.string(), on_hand: z.number(), recorded: z.number() }),
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async ({ product_id, quantity, counted_total, reason, note }) => {
      // A count states what is on the shelf; every other reason states what changed. Mixing them up would silently double the stock.
      const counting = reason === "count";
      if (counting ? counted_total === undefined || quantity !== undefined : quantity === undefined || counted_total !== undefined) {
        return failure(counting ? "For a count, give counted_total (the number on the shelf) and no quantity. Nothing was changed." : "For a receipt, sale or adjustment, give quantity (the change) and no counted_total. Nothing was changed.");
      }
      const problem = counting ? null : checkMovement(reason, quantity!);
      if (problem) return failure(`${problem} Nothing was changed.`);
      const out = await data.run(async (client) => {
        // The same row lock the trigger takes, taken before reading, so the difference cannot be worked out from a stale total.
        if (counting) await client.query("select 1 from inventory.products where org_id = $1 and product_id = $2 for update", [caller.orgId, product_id]);
        const p = await client.query(
          "select product_id, sku, name, on_hand::int as on_hand from inventory.stock_levels where org_id = $1 and product_id = $2",
          [caller.orgId, product_id],
        );
        const row = p.rows[0];
        if (!row) return { missing: true as const };
        const change = counting ? counted_total! - num(row.on_hand) : quantity!;
        if (counting && change === 0) return { sku: String(row.sku), name: String(row.name), on_hand: num(row.on_hand), change };
        const tooBig = checkMovement(reason, change);
        if (tooBig) return { refused: `${tooBig} Nothing was changed.` };
        if (num(row.on_hand) + change < 0) return { refused: negativeStockMessage(String(row.name), num(row.on_hand), change) };
        try {
          await client.query(
            `insert into inventory.stock_movements (org_id, product_id, quantity, reason, note, created_by) values ($1, $2, $3, $4, $5, $6)`,
            [caller.orgId, product_id, change, reason, note ?? null, caller.userId],
          );
        } catch (error) {
          // Two movements at the same moment: the database's own check (a trigger) refused the second. Same answer, in plain words.
          if ((error as { code?: string }).code === "23514") return { refused: negativeStockMessage(String(row.name), num(row.on_hand), change) };
          throw error;
        }
        return { sku: String(row.sku), name: String(row.name), on_hand: num(row.on_hand) + change, change };
      });
      if ("missing" in out) return failure("No product with that id in your company. Use list_products to find it. Nothing was changed.");
      if ("refused" in out) return failure(out.refused as string);
      const text = out.change === 0
        ? `The count matches: ${out.sku} ${clean(out.name)} has ${out.on_hand} on hand. No movement was needed.`
        : `Recorded ${out.change > 0 ? "+" : ""}${out.change} (${reason}) for ${out.sku} ${clean(out.name)}. It now has ${out.on_hand} on hand.`;
      return { content: [{ type: "text", text }], structuredContent: { product_id, sku: out.sku, on_hand: out.on_hand, recorded: out.change } };
    },
  );

  server.registerTool(
    "get_inventory_kpis",
    {
      title: "Inventory summary",
      description:
        "A summary of the stockroom: the value of stock on hand, units on hand, how many products are at or below their reorder point, open purchase orders (waiting for approval, approved or sent) with their value, and units sold in the last 30 days. Use it for 'how are we doing', 'what is the stock worth' and 'give me an overview'. For the list of products to reorder use list_low_stock.",
      inputSchema: z.strictObject({}),
      outputSchema: z.object({
        stock_value: z.number(),
        units_on_hand: z.number(),
        products: z.number(),
        low_products: z.number(),
        open_orders: z.number(),
        open_orders_value: z.number(),
        sold_last_30_days: z.number(),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
      _meta: { ui: { resourceUri: UI.stockSummary } },
    },
    async () => {
      const k = await data.run(async (client) => {
        const stock = await client.query(
          `select coalesce(sum(on_hand * unit_cost), 0)::float8 as stock_value, coalesce(sum(on_hand), 0)::int as units, count(*)::int as products,
                  count(*) filter (where on_hand <= reorder_point)::int as low
           from inventory.stock_levels where org_id = $1 and active`,
          [caller.orgId],
        );
        const open = await client.query(
          `select count(*)::int as n, coalesce(sum(t.total), 0)::float8 as value
           from inventory.purchase_orders o join inventory.purchase_order_totals t on t.org_id = o.org_id and t.po_id = o.po_id
           where o.org_id = $1 and o.status in ('pending_approval', 'approved', 'sent')`,
          [caller.orgId],
        );
        const sold = await client.query(
          `select coalesce(-sum(quantity), 0)::int as sold from inventory.stock_movements
           where org_id = $1 and reason = 'sale' and created_at >= now() - interval '30 days'`,
          [caller.orgId],
        );
        return { stock: stock.rows[0]!, open: open.rows[0]!, sold: sold.rows[0]! };
      });
      const out = {
        stock_value: num(k.stock.stock_value),
        units_on_hand: num(k.stock.units),
        products: num(k.stock.products),
        low_products: num(k.stock.low),
        open_orders: num(k.open.n),
        open_orders_value: num(k.open.value),
        sold_last_30_days: num(k.sold.sold),
      };
      const text = `Stock is worth ${money(out.stock_value)} across ${out.products} products (${out.units_on_hand} units). ${out.low_products} product(s) are at or below their reorder point. ${out.open_orders} open purchase order(s) worth ${money(out.open_orders_value)}. ${out.sold_last_30_days} units sold in the last 30 days.`;
      return { content: [{ type: "text", text }], structuredContent: out };
    },
  );
}
