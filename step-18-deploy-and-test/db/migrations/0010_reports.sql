-- Step 13. Additive only (one new table), so Steps 10, 11 and 12, which share this branch, keep working unchanged.
--
-- reports: one row per sales-report run. report_id is also the Workflow instance id, so a tool that is given a run id
-- can always find its row first (under row-level security, so only this company's) before it asks the Workflow anything.
-- The row is the tenant-scoped record of the run; the Workflow engine holds the durable step state.
create table if not exists reports (
  org_id         text        not null,
  report_id      text        not null,
  created_by     text        not null,
  report_year    int         check (report_year between 2000 and 2100),
  status         text        not null default 'running'
                 check (status in ('running', 'awaiting_approval', 'published', 'refused', 'expired', 'failed')),
  current_step   text        not null default 'queued' check (char_length(current_step) <= 100),
  approved_by    text,
  refused_reason text        check (char_length(refused_reason) <= 300),
  error          text        check (char_length(error) <= 300),
  summary        jsonb,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  published_at   timestamptz,
  primary key (org_id, report_id)
);

grant select, insert, update on reports to stockroom_connector;
revoke delete, truncate on reports from stockroom_connector;
revoke truncate on reports from public;

alter table reports enable row level security;
alter table reports force row level security;
drop policy if exists tenant_isolation on reports;
create policy tenant_isolation on reports for all
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));
