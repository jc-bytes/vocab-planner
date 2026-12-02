-- Optional one-batch operation after verifying a current backup and free disk space.
-- Ordinary expiry also replaces old full receipts over time without this backfill.
with matched as (
    select v3.user_id, v3.event_id, v2.event_id as original_event
    from private.student_progress_event_receipts v3
    join private.student_progress_event_receipts v2
      on v2.user_id = v3.user_id and v2.event_id = 'activity-v2:' || v3.request_hash
    where v3.operation = 'activity-progress-v3' and v3.response_event_id is null
      and v2.operation = 'activity-progress-v2' and v2.created_at = v3.created_at
      and pg_column_size(v3.response_data) > 256
      and v2.response_data::text = v3.response_data::text
    order by v3.created_at, v3.user_id, v3.event_id
    limit 500 for update of v3, v2 skip locked
), changed as (
    update private.student_progress_event_receipts r
    set response_data = '{}'::jsonb, response_event_id = m.original_event
    from matched m where r.user_id = m.user_id and r.event_id = m.event_id
    returning 1
)
select count(*) as compacted_receipts from changed;
