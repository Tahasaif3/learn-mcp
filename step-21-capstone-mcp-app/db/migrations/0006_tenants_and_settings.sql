-- 0006: which tier each company is on, and each company's own settings.
-- Applied to the shared database AND to every dedicated database (npm run migrate does both),
-- so the tables look the same everywhere. The routing facts live in the shared database;
-- a dedicated database holds only its own company's rows.

create table if not exists tenants (
  org_id            text primary key,
  tier              text not null default 'shared' check (tier in ('shared', 'dedicated')),
  -- Name of the Hyperdrive binding in wrangler.jsonc. The Worker only accepts names on its own allow-list.
  database_binding  text not null default 'HYPERDRIVE',
  created_at        timestamptz not null default now(),
  check (database_binding in ('HYPERDRIVE', 'HYPERDRIVE_ENTERPRISE')),
  check ((tier = 'shared') = (database_binding = 'HYPERDRIVE'))
);

create table if not exists company_settings (
  org_id             text primary key,
  currency           text not null default 'USD' check (currency ~ '^[A-Z]{3}$'),
  fiscal_year_start  integer not null default 1 check (fiscal_year_start between 1 and 12),
  sales_threshold    numeric(12, 2) not null default 0 check (sales_threshold >= 0),
  updated_by         text,
  updated_at         timestamptz not null default now()
);

grant select, insert, update, delete on tenants, company_settings to stockroom_connector;
revoke truncate on tenants, company_settings from public;
revoke truncate on tenants, company_settings from stockroom_connector;

-- Same guard as every business table: forced row-level security keyed on the transaction's company.
do $$
declare t text;
begin
  foreach t in array array['tenants', 'company_settings']
  loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('drop policy if exists tenant_isolation on %I', t);
    execute format(
      'create policy tenant_isolation on %I for all
         using (org_id = current_setting(''app.tenant_id'', true))
         with check (org_id = current_setting(''app.tenant_id'', true))',
      t
    );
  end loop;
end $$;
