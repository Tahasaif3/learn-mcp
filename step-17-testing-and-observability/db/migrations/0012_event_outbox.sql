-- Step 15. Additive only (one new table), so Steps 10 to 14, which share this branch, keep working unchanged.
--
-- event_outbox: the transactional outbox for MCP Events. A row is written in the SAME transaction as the change that
-- caused it (an order, or the order that carried a month over the sales threshold), so a rolled-back order leaves no
-- event and a committed one can never lose its event, whatever happens to the queue afterwards.
--
--   seq          the company's own event number, 1, 2, 3 ... It is the poll cursor. Orders are written one at a time per
--                company (an advisory lock held until commit), so seq is assigned and committed in order and a poller
--                never sees seq 7 before seq 6 exists: there are no holes to fall through.
--   dedupe_key   what makes an event happen once: 'order:<id>' or 'threshold:<month>:<limit>'. A retried queue message,
--                a repeated import row or a second order past the limit finds the key taken and adds nothing.
--   envelope     the tenant envelope (company, user, request) of the call that caused the event.
--   published_at set by the relay (the queue consumer). A poll reads only up to the oldest row that is not published yet.
create table if not exists event_outbox (
  org_id       text        not null,
  seq          bigint      not null check (seq > 0),
  event_id     uuid        not null default gen_random_uuid(),
  name         text        not null check (name in ('order.created', 'sales.threshold_reached')),
  dedupe_key   text        not null check (char_length(dedupe_key) <= 100),
  data         jsonb       not null,
  envelope     jsonb       not null,
  occurred_at  timestamptz not null default now(),
  published_at timestamptz,
  primary key (org_id, seq),
  unique (org_id, dedupe_key),
  unique (event_id)
);

create index if not exists event_outbox_unpublished on event_outbox (org_id, seq) where published_at is null;

-- Least privilege: the connector may add events and mark them published, and nothing else. It cannot edit what an
-- event says, and it cannot delete one.
grant select, insert on event_outbox to stockroom_connector;
grant update (published_at) on event_outbox to stockroom_connector;
revoke delete, truncate on event_outbox from stockroom_connector;
revoke truncate on event_outbox from public;

alter table event_outbox enable row level security;
alter table event_outbox force row level security;
drop policy if exists tenant_isolation on event_outbox;
create policy tenant_isolation on event_outbox for all
  using (org_id = current_setting('app.tenant_id', true))
  with check (org_id = current_setting('app.tenant_id', true));
