-- Read-only capacity report. Apply to a term fixture or production using psql.
-- 100 MiB is the initial budget for this receipt family, including indexes.
with budget as (
    select 100 * 1024 * 1024::bigint as allocated_bytes
), totals as (
    select pg_total_relation_size('private.student_progress_event_receipts') as receipt_bytes,
           pg_total_relation_size('private.activity_confirmation_markers') as marker_bytes
), operations as (
    select operation, count(*) as receipt_count,
           count(*) filter (where created_at < now() - interval '90 days') as past_retention,
           count(*) filter (where created_at >= now() - interval '7 days') as new_this_week,
           sum(pg_column_size(response_data)) as stored_response_bytes
    from private.student_progress_event_receipts
    group by operation
)
select totals.*, budget.allocated_bytes as budget_bytes,
       totals.receipt_bytes + totals.marker_bytes <= budget.allocated_bytes as within_budget,
       (select coalesce(jsonb_agg(to_jsonb(operations) order by stored_response_bytes desc), '[]'::jsonb)
          from operations) as operations,
       (select count(*) from private.activity_confirmation_markers
          where created_at < now() - interval '90 days') as markers_past_retention
from totals cross join budget;
