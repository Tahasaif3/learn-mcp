-- Step 16. Additive only (one new table), so Steps 10 to 15, which share this branch, keep working unchanged.
--
-- audit_log: who called which tool, when, and what came of it. One row for every tool call.
--
-- What it holds, and what it never holds:
--   user_id    the person's id (never their email or name)
--   tool       the tool's name (our own word, never taken from the call)
--   result     ok | refused | error | rate_limited | needs_confirmation
--   reason     a word from a fixed list (scope, role, validation, limit, confirmation, failed) or empty. Never free text.
--   request_id ties the row to the call's other records
-- No arguments, no results, no names, no secrets: a log that held them would be one more place to leak them.
--
-- Append only: the connector can add rows and nothing else. It cannot read, change or delete the log, so a stolen
-- Worker token cannot cover its tracks. (Reading is for the owner, from a console, or for a later admin tool.)
create table if not exists audit_log (
  org_id     text        not null,
  seq        bigint      generated always as identity,
  at         timestamptz not null default now(),
  user_id    text        not null,
  tool       text        not null check (char_length(tool) <= 80),
  result     text        not null check (result in ('ok', 'refused', 'error', 'rate_limited', 'needs_confirmation')),
  reason     text        check (reason in ('scope', 'role', 'validation', 'limit', 'confirmation', 'failed')),
  request_id text        not null check (char_length(request_id) <= 80),
  primary key (org_id, seq)
);

create index if not exists audit_log_by_time on audit_log (org_id, at desc);

grant insert on audit_log to stockroom_connector;
revoke select, update, delete, truncate on audit_log from stockroom_connector;
revoke truncate on audit_log from public;

alter table audit_log enable row level security;
alter table audit_log force row level security;
drop policy if exists tenant_isolation on audit_log;
create policy tenant_isolation on audit_log for all
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));
