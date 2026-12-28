-- Step 14. Additive only, so Steps 10 to 13, which share this branch, keep working unchanged.
--
-- A report can now cover up to three calendar years (report_years). A report over more than one year pauses and asks
-- its starter to confirm the size first (status awaiting_confirmation, with the number of orders in order_count), and
-- a report can be cancelled (status cancelled). Step 13's code only ever writes the older statuses, so widening the
-- check does not touch it.
alter table reports add column if not exists report_years int not null default 1 check (report_years between 1 and 3);
alter table reports add column if not exists order_count  int check (order_count >= 0);

alter table reports drop constraint if exists reports_status_check;
alter table reports add constraint reports_status_check
  check (status in ('running', 'awaiting_confirmation', 'awaiting_approval', 'published', 'refused', 'expired', 'failed', 'cancelled'));
