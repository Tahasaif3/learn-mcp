-- Step 12. Additive only (a new nullable column and two new tables), so Steps 10 and 11, which share this
-- branch, keep working unchanged.
--
-- 1. orders.source_ref: where an order came from, such as 'import:<importId>:<row>' or 'draft:<draftId>'.
--    A unique index on (org_id, source_ref) makes saving the same source twice impossible, so a retried queue
--    message or a retried submit_draft finds the order it already made instead of making a second one.
alter table orders add column if not exists source_ref text;
create unique index if not exists orders_source_ref_uq on orders (org_id, source_ref) where source_ref is not null;

-- 2. imports: one row per bulk import. rows_done and rows_failed are never stored: they are counted from import_rows,
--    so two consumers working at the same moment cannot make a counter wrong.
create table if not exists imports (
  org_id         text        not null,
  import_id      text        not null,
  created_by     text        not null,
  total_rows     int         not null check (total_rows >= 0),
  total_batches  int         not null check (total_batches >= 0),
  status         text        not null default 'running' check (status in ('running', 'refused')),
  refused_reason text        check (char_length(refused_reason) <= 300),
  created_at     timestamptz not null default now(),
  primary key (org_id, import_id)
);

-- 3. import_rows: the outcome of each CSV row, keyed by import and row number (the line number in the file).
--    Writing a row's outcome twice is a no-op, which is what makes a redelivered message safe.
create table if not exists import_rows (
  org_id     text        not null,
  import_id  text        not null,
  row_number int         not null,
  status     text        not null check (status in ('done', 'failed')),
  order_id   int,
  reason     text        check (char_length(reason) <= 300),
  created_at timestamptz not null default now(),
  primary key (org_id, import_id, row_number),
  foreign key (org_id, import_id) references imports (org_id, import_id) on delete cascade
);

grant select, insert, update on imports to stockroom_connector;
grant select, insert on import_rows to stockroom_connector;
revoke delete, truncate on imports, import_rows from stockroom_connector;
revoke truncate on imports, import_rows from public;

-- Same guard as every business table: forced row-level security keyed on the transaction's company.
do $$
declare t text;
begin
  foreach t in array array['imports', 'import_rows'] loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('drop policy if exists tenant_isolation on %I', t);
    execute format(
      'create policy tenant_isolation on %I for all
         using (org_id = current_setting(''app.tenant_id'', true))
         with check (org_id = current_setting(''app.tenant_id'', true))',
      t);
  end loop;
end $$;
