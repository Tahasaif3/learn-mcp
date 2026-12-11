// Copies the demo company's sales into another company, so a signed-in account sees
// data. Ids are numbered per company, so the same ids can exist in two companies and
// the copy only has to change org_id. Used by scripts/seed.ts and by the tests; the
// Worker itself never imports it.

type Queryable = { query: (sql: string, values?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }> };

export const DEMO_ORG = "demo";

// Parents before children, because the children's foreign keys point at them.
const COPY = [
  `insert into staging.flat_sales (org_id, order_id, order_date, customer_name, customer_email, customer_city, product_name, category, unit_price, quantity)
   select $1, order_id, order_date, customer_name, customer_email, customer_city, product_name, category, unit_price, quantity
   from staging.flat_sales where org_id = 'demo'`,
  `insert into categories (org_id, category_id, name) select $1, category_id, name from categories where org_id = 'demo'`,
  `insert into customers (org_id, customer_id, name, email, city) select $1, customer_id, name, email, city from customers where org_id = 'demo'`,
  `insert into products (org_id, product_id, category_id, name, list_price) select $1, product_id, category_id, name, list_price from products where org_id = 'demo'`,
  `insert into orders (org_id, order_id, customer_id, ordered_on) select $1, order_id, customer_id, ordered_on from orders where org_id = 'demo'`,
  `insert into order_items (org_id, order_id, product_id, quantity, unit_price) select $1, order_id, product_id, quantity, unit_price from order_items where org_id = 'demo'`,
];

// Children before parents.
const REMOVE = ["order_items", "orders", "products", "customers", "categories", "staging.flat_sales"];

/** Copies the demo data into `orgId`. Returns false, changing nothing, if the company already has data. */
export async function seedCompany(db: Queryable, orgId: string): Promise<boolean> {
  if (orgId === DEMO_ORG) throw new Error("Refusing to copy the demo company onto itself.");
  await db.query("begin");
  try {
    const existing = await db.query("select 1 from customers where org_id = $1 limit 1", [orgId]);
    if (existing.rows.length > 0) {
      await db.query("rollback");
      return false;
    }
    for (const sql of COPY) await db.query(sql, [orgId]);
    await db.query("commit");
    return true;
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
}

/** Removes everything a company has in the sales tables. Used to clean up after tests. */
export async function removeCompanies(db: Queryable, orgIds: string[]): Promise<void> {
  if (orgIds.includes(DEMO_ORG)) throw new Error("Refusing to remove the demo company.");
  for (const table of REMOVE) await db.query(`delete from ${table} where org_id = any($1::text[])`, [orgIds]);
}
