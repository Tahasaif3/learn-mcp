-- Step 10: one playbook per company (its sales targets, product terms and sign-off steps).
-- It is plain data: the server quotes it inside a skill and never lets it act as instructions.
-- Same guard as every business table: forced row-level security keyed on the transaction's company.
create table if not exists company_playbook (
  org_id        text primary key,
  sales_targets text not null default '' check (char_length(sales_targets) <= 600),
  product_terms text not null default '' check (char_length(product_terms) <= 600),
  signoff_steps text not null default '' check (char_length(signoff_steps) <= 600),
  updated_by    text,
  updated_at    timestamptz not null default now()
);

grant select, insert, update on company_playbook to stockroom_connector;
revoke delete, truncate on company_playbook from stockroom_connector;
revoke truncate on company_playbook from public;

alter table company_playbook enable row level security;
alter table company_playbook force row level security;
drop policy if exists tenant_isolation on company_playbook;
create policy tenant_isolation on company_playbook for all
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));
