import type { TenantData } from "./router";

/** Same message whether the row is missing or belongs to another company. */
export const NOT_FOUND = "Not found.";

export type OrderInput = { customer_id: number; ordered_on: string; items: { product_id: number; quantity: number }[] };
export type CreatedOrder = { order_id: number; ordered_on: string; customer_id: number; lines: number; total: number };

/**
 * Creates one order for `orgId` in a single transaction. Used by create_order and by submit_draft,
 * so a draft order is saved by exactly the same code, with the same checks, as an order created in one call.
 * Throws Error(NOT_FOUND) when the customer or a product is not this company's.
 */
export async function placeOrder(data: TenantData, orgId: string, { customer_id, ordered_on, items }: OrderInput): Promise<CreatedOrder> {
  return data.run(async (client) => {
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

    await client.query("insert into orders (org_id, order_id, customer_id, ordered_on) values ($1, $2, $3, $4::date)", [
      orgId,
      orderId,
      customer_id,
      ordered_on,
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
    return { order_id: orderId, ordered_on, customer_id, lines: items.length, total: Math.round(total * 100) / 100 };
  });
}

/** The message a tool gives the model when placeOrder fails. */
export function orderFailureMessage(err: unknown): string {
  const message = err instanceof Error ? err.message : "";
  if (message === NOT_FOUND) return NOT_FOUND;
  if (/violates|invalid|check/i.test(message)) return "Invalid order. Check customer, products and quantities.";
  return "Could not create the order. Try again with valid customer_id and product_ids.";
}
