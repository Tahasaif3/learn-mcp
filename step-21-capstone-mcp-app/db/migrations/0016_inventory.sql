-- Step 21 (capstone): Stockroom Inventory. Additive only: a NEW schema, so the sales tables in `public` (and Steps 10 to 20, which
-- share these databases) are not touched. Nothing here drops or alters anything that exists.
--
--   inventory.suppliers             who we buy from, with lead time and payment terms
--   inventory.products              what we stock, its supplier, and when and how much to reorder
--   inventory.stock_movements       APPEND-ONLY: every change to stock. Stock on hand is the SUM of a product's movements, so there is one
--                                   source of truth and a trail of who changed what. The connector can insert and read, never update or delete.
--   inventory.purchase_orders       an order to one supplier, from draft to received
--   inventory.purchase_order_lines  the products on an order, with the unit cost AT THE TIME (a price changes; the order must not)
--   inventory.company_settings      per company: the currency and the total above which a manager must approve an order
--
-- Third normal form: a product's supplier lives on the product, a line holds only what depends on (order, product), and the total of an
-- order is not stored (it would be a copy that can disagree with its lines): the view purchase_order_totals computes it.
-- Every row carries org_id. Foreign keys include org_id, so a row can never point at another company's supplier, product or order.

create schema if not exists inventory;

create table if not exists inventory.suppliers (
  org_id        text    not null,
  supplier_id   bigint  generated always as identity,
  name          text    not null check (char_length(name) between 1 and 120),
  contact_email text    check (contact_email is null or char_length(contact_email) <= 200),
  lead_time_days integer not null check (lead_time_days between 0 and 365),
  payment_terms text    not null default 'net 30' check (char_length(payment_terms) <= 60),
  primary key (org_id, supplier_id),
  unique (org_id, name)
);

create table if not exists inventory.products (
  org_id        text    not null,
  product_id    bigint  generated always as identity,
  sku           text    not null check (char_length(sku) between 1 and 40),
  name          text    not null check (char_length(name) between 1 and 160),
  unit          text    not null check (char_length(unit) between 1 and 20),
  unit_cost     numeric(12, 2) not null check (unit_cost >= 0),
  supplier_id   bigint  not null,
  reorder_point integer not null check (reorder_point >= 0),
  reorder_qty   integer not null check (reorder_qty > 0),
  active        boolean not null default true,
  primary key (org_id, product_id),
  unique (org_id, sku),
  foreign key (org_id, supplier_id) references inventory.suppliers (org_id, supplier_id)
);

create table if not exists inventory.purchase_orders (
  org_id         text    not null,
  po_id          bigint  generated always as identity,
  supplier_id    bigint  not null,
  status         text    not null check (status in ('pending_approval', 'approved', 'sent', 'received', 'rejected', 'cancelled')),
  note           text    check (note is null or char_length(note) <= 500),
  created_by     text    not null,
  approved_by    text,
  -- The approval Workflow's instance id, set when one is started (orders under the threshold have none).
  workflow_id    text    check (workflow_id is null or char_length(workflow_id) <= 100),
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  primary key (org_id, po_id),
  foreign key (org_id, supplier_id) references inventory.suppliers (org_id, supplier_id)
);

create table if not exists inventory.purchase_order_lines (
  org_id     text    not null,
  po_id      bigint  not null,
  line_no    integer not null check (line_no > 0),
  product_id bigint  not null,
  quantity   integer not null check (quantity > 0),
  unit_cost  numeric(12, 2) not null check (unit_cost >= 0),
  primary key (org_id, po_id, line_no),
  unique (org_id, po_id, product_id),
  foreign key (org_id, po_id) references inventory.purchase_orders (org_id, po_id),
  foreign key (org_id, product_id) references inventory.products (org_id, product_id)
);

create table if not exists inventory.stock_movements (
  org_id      text    not null,
  movement_id bigint  generated always as identity,
  product_id  bigint  not null,
  quantity    integer not null check (quantity <> 0),
  reason      text    not null check (reason in ('receipt', 'sale', 'adjustment', 'count')),
  note        text    check (note is null or char_length(note) <= 200),
  po_id       bigint,
  created_by  text    not null,
  created_at  timestamptz not null default now(),
  primary key (org_id, movement_id),
  foreign key (org_id, product_id) references inventory.products (org_id, product_id),
  foreign key (org_id, po_id) references inventory.purchase_orders (org_id, po_id)
);

create table if not exists inventory.company_settings (
  org_id             text primary key,
  currency           char(3) not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  -- A purchase order whose total is ABOVE this needs a manager to approve it. 0 means every order does.
  approval_threshold numeric(12, 2) not null default 500 check (approval_threshold >= 0),
  updated_by         text,
  updated_at         timestamptz not null default now()
);

create index if not exists products_by_supplier on inventory.products (org_id, supplier_id);
create index if not exists movements_by_product on inventory.stock_movements (org_id, product_id, created_at desc);
create index if not exists orders_by_status on inventory.purchase_orders (org_id, status, created_at desc);

-- A sale or a count can never take stock below zero, not even by two calls at the same moment: the trigger takes the product's row lock
-- first, so a second movement for the same product waits for the first to commit, and then sees the new total. (The tool checks first
-- and says why in plain words; this is the guarantee behind it.)
create or replace function inventory.reject_negative_stock() returns trigger
language plpgsql as $$
declare on_hand bigint;
begin
  perform 1 from inventory.products where org_id = new.org_id and product_id = new.product_id for update;
  select coalesce(sum(quantity), 0) into on_hand from inventory.stock_movements where org_id = new.org_id and product_id = new.product_id;
  if on_hand + new.quantity < 0 then
    raise exception 'stock for product % would be negative (% on hand, % asked)', new.product_id, on_hand, new.quantity using errcode = '23514';
  end if;
  return new;
end $$;

drop trigger if exists stock_never_negative on inventory.stock_movements;
create trigger stock_never_negative before insert on inventory.stock_movements
  for each row execute function inventory.reject_negative_stock();

-- security_invoker: a view runs with the caller's rights, so forced row-level security on the tables below still decides what a company sees.
create or replace view inventory.stock_levels with (security_invoker = true) as
  select p.org_id, p.product_id, p.sku, p.name, p.unit, p.unit_cost, p.supplier_id, p.reorder_point, p.reorder_qty, p.active,
         coalesce(sum(m.quantity), 0)::bigint as on_hand
  from inventory.products p
  left join inventory.stock_movements m on m.org_id = p.org_id and m.product_id = p.product_id
  group by p.org_id, p.product_id;

create or replace view inventory.purchase_order_totals with (security_invoker = true) as
  select o.org_id, o.po_id, coalesce(sum(l.quantity * l.unit_cost), 0)::numeric(14, 2) as total, coalesce(count(l.line_no), 0)::int as lines
  from inventory.purchase_orders o
  left join inventory.purchase_order_lines l on l.org_id = o.org_id and l.po_id = o.po_id
  group by o.org_id, o.po_id;

-- The connector role (what the Worker uses): the least it needs. Movements and lines are append-only for it. Nothing can truncate.
grant usage on schema inventory to stockroom_connector;
grant select, insert, update on inventory.suppliers, inventory.products, inventory.purchase_orders, inventory.company_settings to stockroom_connector;
grant select, insert on inventory.stock_movements, inventory.purchase_order_lines to stockroom_connector;
grant select on inventory.stock_levels, inventory.purchase_order_totals to stockroom_connector;
grant usage on all sequences in schema inventory to stockroom_connector;
revoke truncate on all tables in schema inventory from public;
revoke truncate on all tables in schema inventory from stockroom_connector;

-- The same guard as every business table: forced row-level security keyed on the transaction's company, USING and WITH CHECK.
do $$
declare t text;
begin
  foreach t in array array['suppliers', 'products', 'purchase_orders', 'purchase_order_lines', 'stock_movements', 'company_settings']
  loop
    execute format('alter table inventory.%I enable row level security', t);
    execute format('alter table inventory.%I force row level security', t);
    execute format('drop policy if exists tenant_isolation on inventory.%I', t);
    execute format(
      'create policy tenant_isolation on inventory.%I for all
         using (org_id = current_setting(''app.tenant_id'', true))
         with check (org_id = current_setting(''app.tenant_id'', true))',
      t
    );
  end loop;
end $$;
