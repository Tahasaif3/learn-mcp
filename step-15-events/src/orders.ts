import type pg from "pg";
import { kickRelay, recordOrderEvents } from "./events";
import type { TenantData } from "./router";
import { makeEnvelope, type TenantEnvelope } from "./tenant";

/** Same message whether the row is missing or belongs to another company. */
export const NOT_FOUND = "Not found.";

export type OrderInput = { customer_id: number; ordered_on: string; items: { product_id: number; quantity: number }[] };
export type CreatedOrder = { order_id: number; ordered_on: string; customer_id: number; lines: number; total: number };
export type PlacedOrder = CreatedOrder & {
  /** True when an order with this sourceRef already existed, so nothing new was written. */
  duplicate: boolean;
};

/**
 * Creates one order inside a transaction the caller already opened (see forTenant), so a batch of orders can
 * share one transaction and a failed one can be rolled back to a savepoint. Throws Error(NOT_FOUND) when the
 * customer or a product is not this company's.
 *
 * `sourceRef` says where the order came from ('draft:<id>', 'import:<id>:<row>'). Saving the same sourceRef again
 * returns the order that already exists and writes nothing: that is what makes a retried queue message or a retried
 * submit safe. Orders in one company are numbered one at a time, under a lock held until the transaction ends,
 * because the next number is "highest so far plus one" and two writers must not pick the same one.
 *
 * `by` is the tenant envelope of the call that causes the order. When it is given, the order's events (order.created,
 * and sales.threshold_reached if this order crosses the company's limit) are written to the outbox in this same
 * transaction: they commit with the order, or roll back with it (a savepoint rollback takes them away too).
 */
export async function placeOrderWith(
  client: pg.Client,
  orgId: string,
  { customer_id, ordered_on, items }: OrderInput,
  sourceRef?: string,
  by?: TenantEnvelope,
): Promise<PlacedOrder> {
  await client.query("select pg_advisory_xact_lock(hashtext($1))", [`orders:${orgId}`]);

  if (sourceRef) {
    const existing = await client.query(
      `select o.order_id, o.customer_id, o.ordered_on::text as ordered_on,
              (select count(*)::int from order_items i where i.org_id = o.org_id and i.order_id = o.order_id) as lines,
              (select coalesce(sum(i.quantity * i.unit_price), 0)::float8 from order_items i where i.org_id = o.org_id and i.order_id = o.order_id) as total
         from orders o where o.org_id = $1 and o.source_ref = $2`,
      [orgId, sourceRef],
    );
    const row = existing.rows[0];
    if (row) {
      return {
        order_id: Number(row.order_id),
        ordered_on: String(row.ordered_on),
        customer_id: Number(row.customer_id),
        lines: Number(row.lines),
        total: Math.round(Number(row.total) * 100) / 100,
        duplicate: true,
      };
    }
  }

  const customer = await client.query("select customer_id from customers where org_id = $1 and customer_id = $2", [orgId, customer_id]);
  if (customer.rows.length === 0) throw new Error(NOT_FOUND);

  const productIds = items.map((i) => i.product_id);
  const products = await client.query(
    "select product_id, list_price::float8 as list_price from products where org_id = $1 and product_id = any($2::int[])",
    [orgId, productIds],
  );
  if (products.rows.length !== new Set(productIds).size) throw new Error(NOT_FOUND);

  const priceById = new Map(products.rows.map((p) => [Number(p.product_id), Number(p.list_price)]));
  const next = await client.query("select coalesce(max(order_id), 0) + 1 as order_id from orders where org_id = $1", [orgId]);
  const orderId = Number(next.rows[0]!.order_id);

  await client.query("insert into orders (org_id, order_id, customer_id, ordered_on, source_ref) values ($1, $2, $3, $4::date, $5)", [
    orgId,
    orderId,
    customer_id,
    ordered_on,
    sourceRef ?? null,
  ]);

  let total = 0;
  for (const item of items) {
    const unit = priceById.get(item.product_id)!;
    total += unit * item.quantity;
    await client.query("insert into order_items (org_id, order_id, product_id, quantity, unit_price) values ($1, $2, $3, $4, $5)", [
      orgId,
      orderId,
      item.product_id,
      item.quantity,
      unit,
    ]);
  }
  const placed = { order_id: orderId, ordered_on, customer_id, lines: items.length, total: Math.round(total * 100) / 100, duplicate: false };
  if (by) await recordOrderEvents(client, placed, by);
  return placed;
}

/**
 * One order in a transaction of its own. Used by create_order and submit_draft. `by` is the verified caller: it names
 * the order's events' envelope. After the commit the relay is told there is something to publish; that message never
 * blocks or fails the call (a lost one is sent again by the next poll).
 */
export async function placeOrder(
  data: TenantData,
  orgId: string,
  input: OrderInput,
  sourceRef?: string,
  by?: { userId: string },
): Promise<PlacedOrder> {
  const envelope = by ? makeEnvelope({ orgId, userId: by.userId }) : undefined;
  const placed = await data.run((client) => placeOrderWith(client, orgId, input, sourceRef, envelope));
  if (envelope && !placed.duplicate) await kickRelay(envelope);
  return placed;
}

/** The message a tool gives the model when placeOrder fails. */
export function orderFailureMessage(err: unknown): string {
  const message = err instanceof Error ? err.message : "";
  if (message === NOT_FOUND) return NOT_FOUND;
  if (/violates|invalid|check/i.test(message)) return "Invalid order. Check customer, products and quantities.";
  return "Could not create the order. Try again with valid customer_id and product_ids.";
}
