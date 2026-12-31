-- Step 21. Additive. Two small columns on purchase_orders, for the purchase-order tools:
--   draft_id   the id of the draft this order was made from. Unique per company, so submitting the same draft twice (a retry after a crash,
--              two clicks) saves ONE order, not two.
--   reminders  how many "this delivery is late" reminders the approval Workflow has recorded. Shown by get_purchase_order_status.
alter table inventory.purchase_orders add column if not exists draft_id text check (draft_id is null or char_length(draft_id) <= 100);
alter table inventory.purchase_orders add column if not exists reminders integer not null default 0 check (reminders between 0 and 10);
alter table inventory.purchase_orders add column if not exists decided_note text check (decided_note is null or char_length(decided_note) <= 300);
create unique index if not exists purchase_orders_one_per_draft on inventory.purchase_orders (org_id, draft_id) where draft_id is not null;
