-- 0005: least-privilege connector role + forced row-level security.
-- The owner role runs migrations/seeds. The connector role is what the Worker uses.
-- A role created in the Neon console joins neon_superuser and gets BYPASSRLS — never do that.
-- Create the connector in SQL with NOBYPASSRLS so policies always apply.

do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'stockroom_connector') then
    create role stockroom_connector login password 'change-me-in-neon-before-prod' nobypassrls;
  end if;
end $$;

-- Connector may read/write business rows, never change the schema, never TRUNCATE.
grant usage on schema public to stockroom_connector;
grant select, insert, update, delete on
  categories, customers, products, orders, order_items
to stockroom_connector;
-- Staging is for teaching compare_designs; connector may read it under RLS once enabled.
grant usage on schema staging to stockroom_connector;
grant select on all tables in schema staging to stockroom_connector;

-- Neither role should TRUNCATE (RLS does not apply to TRUNCATE).
revoke truncate on categories, customers, products, orders, order_items from public;
revoke truncate on categories, customers, products, orders, order_items from stockroom_connector;

-- Force RLS on every business table for ALL roles (including the table owner).
do $$
declare t text;
begin
  foreach t in array array['categories','customers','products','orders','order_items']
  loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('drop policy if exists tenant_isolation on %I', t);
    -- USING and WITH CHECK both require the company from set_config in the transaction.
    -- current_setting(..., true) returns null when unset → no rows (fail closed).
    execute format(
      'create policy tenant_isolation on %I for all
         using (org_id = current_setting(''app.tenant_id'', true))
         with check (org_id = current_setting(''app.tenant_id'', true))',
      t
    );
  end loop;
end $$;

-- Staging flat_sales also carries org_id; protect it the same way for compare_designs.
alter table staging.flat_sales enable row level security;
alter table staging.flat_sales force row level security;
drop policy if exists tenant_isolation on staging.flat_sales;
create policy tenant_isolation on staging.flat_sales for all
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));
