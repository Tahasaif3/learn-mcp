// Copies the demo company's sales into another company, so a signed-in account sees
// data. Ids are numbered per company, so the same ids can exist in two companies and
// the copy only has to change org_id. Used by scripts/seed.ts and by the tests; the
// Worker itself never imports it.
//
// With FORCE ROW LEVEL SECURITY, every transaction must set app.tenant_id. Demo rows
// are read under tenant 'demo' into temp tables, then written under the target org.

type Queryable = { query: (sql: string, values?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }> };

export const DEMO_ORG = "demo";

const REMOVE = ["audit_log", "event_outbox", "reports", "import_rows", "imports", "order_items", "orders", "products", "customers", "categories", "staging.flat_sales", "policy_passages", "policy_documents", "company_playbook", "stripe_events", "billing_checkouts", "company_plans"];

/** Copies the demo data into `orgId`. Returns false, changing nothing, if the company already has data. */
export async function seedCompany(db: Queryable, orgId: string): Promise<boolean> {
  if (orgId === DEMO_ORG) throw new Error("Refusing to copy the demo company onto itself.");
  await db.query("begin");
  try {
    await db.query("select set_config('app.tenant_id', $1, true)", [orgId]);
    const already = await db.query("select 1 from customers where org_id = $1 limit 1", [orgId]);
    if (already.rows.length > 0) {
      await db.query("rollback");
      return false;
    }

    await db.query("select set_config('app.tenant_id', 'demo', true)");
    await db.query(
      "create temporary table tmp_flat on commit drop as select * from staging.flat_sales where org_id = 'demo'",
    );
    await db.query(
      "create temporary table tmp_categories on commit drop as select * from categories where org_id = 'demo'",
    );
    await db.query(
      "create temporary table tmp_customers on commit drop as select * from customers where org_id = 'demo'",
    );
    await db.query(
      "create temporary table tmp_products on commit drop as select * from products where org_id = 'demo'",
    );
    await db.query("create temporary table tmp_orders on commit drop as select * from orders where org_id = 'demo'");
    await db.query(
      "create temporary table tmp_order_items on commit drop as select * from order_items where org_id = 'demo'",
    );

    await db.query("select set_config('app.tenant_id', $1, true)", [orgId]);
    await db.query(
      `insert into staging.flat_sales (org_id, order_id, order_date, customer_name, customer_email, customer_city, product_name, category, unit_price, quantity)
       select $1, order_id, order_date, customer_name, customer_email, customer_city, product_name, category, unit_price, quantity from tmp_flat`,
      [orgId],
    );
    await db.query(
      `insert into categories (org_id, category_id, name) select $1, category_id, name from tmp_categories`,
      [orgId],
    );
    await db.query(
      `insert into customers (org_id, customer_id, name, email, city) select $1, customer_id, name, email, city from tmp_customers`,
      [orgId],
    );
    await db.query(
      // The description is copied; its embedding is not, because an embedding belongs to the
      // model that made it. `npm run embed` makes each company's own.
      `insert into products (org_id, product_id, category_id, name, list_price, description) select $1, product_id, category_id, name, list_price, description from tmp_products`,
      [orgId],
    );
    await db.query(
      `insert into orders (org_id, order_id, customer_id, ordered_on) select $1, order_id, customer_id, ordered_on from tmp_orders`,
      [orgId],
    );
    await db.query(
      `insert into order_items (org_id, order_id, product_id, quantity, unit_price) select $1, order_id, product_id, quantity, unit_price from tmp_order_items`,
      [orgId],
    );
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
  for (const orgId of orgIds) {
    await db.query("begin");
    try {
      await db.query("select set_config('app.tenant_id', $1, true)", [orgId]);
      for (const table of REMOVE) await db.query(`delete from ${table} where org_id = $1`, [orgId]);
      await db.query("commit");
    } catch (error) {
      await db.query("rollback");
      throw error;
    }
  }
}
