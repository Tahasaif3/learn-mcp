-- Step 20. Additive only (three new tables and two small functions), so Steps 10 to 19, which share earlier branches, keep working unchanged.
--
-- Plans and payment, in test mode. Neon is the source of truth for which plan a company is on; the company's Durable Object keeps a copy
-- and the usage counters. The Stripe webhook is the only thing that changes a plan, and it finds the company only through these tables.
--
--   company_plans     one row per company that has ever paid. No row means the Free plan.
--   billing_checkouts the company a Checkout session was made for, written WHEN THE SERVER MAKES THE SESSION. The webhook trusts this row,
--                     never the metadata on Stripe's event or anything a client sent.
--   stripe_events     every Stripe event we have acted on, so a repeat (Stripe delivers at least once) changes nothing.

create table if not exists company_plans (
  org_id                 text primary key,
  plan                   text        not null default 'free' check (plan in ('free', 'pro', 'team')),
  status                 text        not null default 'active' check (status in ('active', 'past_due', 'canceled')),
  stripe_customer_id     text        check (stripe_customer_id is null or char_length(stripe_customer_id) <= 200),
  stripe_subscription_id text        unique check (stripe_subscription_id is null or char_length(stripe_subscription_id) <= 200),
  -- When Stripe made the last event we applied. An event made before this is older news and is ignored.
  last_event_at          timestamptz,
  updated_at             timestamptz not null default now()
);

create table if not exists billing_checkouts (
  session_id text        primary key check (char_length(session_id) <= 200),
  org_id     text        not null,
  plan       text        not null check (plan in ('pro', 'team')),
  created_by text        not null,
  created_at timestamptz not null default now()
);

create table if not exists stripe_events (
  event_id          text        primary key check (char_length(event_id) <= 200),
  org_id            text        not null,
  type              text        not null check (char_length(type) <= 100),
  stripe_created_at timestamptz not null,
  applied           boolean     not null,
  received_at       timestamptz not null default now()
);

create index if not exists billing_checkouts_by_company on billing_checkouts (org_id, created_at desc);

grant select, insert, update on company_plans to stockroom_connector;
grant select, insert on billing_checkouts, stripe_events to stockroom_connector;
revoke delete, truncate on company_plans, billing_checkouts, stripe_events from stockroom_connector;
revoke truncate on company_plans, billing_checkouts, stripe_events from public;

-- Same guard as every business table: forced row-level security keyed on the transaction's company.
do $$
declare t text;
begin
  foreach t in array array['company_plans', 'billing_checkouts', 'stripe_events']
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

-- The webhook arrives with no signed-in person, so forced row-level security would hide every row from it. It finds the company through
-- these two functions and nothing else. Each takes one Stripe id and returns one company id (or nothing): no plan, no other company's row,
-- no list. They run as the table owner, who may read past the policy; the connector role may only call them.
create or replace function billing_company_for_session(p_session_id text) returns text
language sql stable security definer set search_path = public, pg_temp
as $$ select org_id from billing_checkouts where session_id = p_session_id $$;

create or replace function billing_company_for_subscription(p_subscription_id text) returns text
language sql stable security definer set search_path = public, pg_temp
as $$ select org_id from company_plans where stripe_subscription_id = p_subscription_id $$;

revoke all on function billing_company_for_session(text), billing_company_for_subscription(text) from public;
grant execute on function billing_company_for_session(text), billing_company_for_subscription(text) to stockroom_connector;
