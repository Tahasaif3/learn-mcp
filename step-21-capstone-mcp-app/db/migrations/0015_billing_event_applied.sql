-- Step 20, a small follow-up to 0014. When an event arrives that is older than the plan already stored, the webhook has claimed its id
-- (so a repeat is a no-op) and then finds there is nothing to apply, so it marks the row applied = false. That is the only column the
-- connector role may change on stripe_events: the id, company, type and times stay write-once.
grant update (applied) on stripe_events to stockroom_connector;
