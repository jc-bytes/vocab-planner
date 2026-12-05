-- Run sections independently as a database operator. All results are aggregates.
-- Database bytes include indexes and TOAST. Storage file bytes count separately.
select now() as measured_at, pg_database_size(current_database()) as database_bytes;

-- Tables with the largest physical footprint, including Supabase service schemas.
select schemaname, relname,
       pg_table_size(relid) as table_and_toast_bytes,
       pg_indexes_size(relid) as index_bytes,
       pg_total_relation_size(relid) as total_bytes,
       n_live_tup as estimated_live_rows, n_dead_tup as estimated_dead_rows,
       last_vacuum, last_autovacuum
from pg_stat_user_tables
order by total_bytes desc, schemaname, relname;

-- Include empty buckets and flag files whose metadata cannot supply a byte count.
with files as (
    select id, bucket_id,
           case when metadata->>'size' ~ '^[0-9]+$'
                then (metadata->>'size')::numeric end as size_bytes
    from storage.objects
)
select b.id as bucket_id, count(f.id) as object_count,
       coalesce(sum(f.size_bytes), 0) as known_file_bytes,
       count(f.id) - count(f.size_bytes) as files_without_size
from storage.buckets b
left join files f on f.bucket_id = b.id
group by b.id
order by known_file_bytes desc, b.id;

-- Optional detail. These scans measure stored column values, excluding row and index overhead.
select 'learning' as receipt_family, kind as operation, count(*) as receipts,
       sum(pg_column_size(response)) as response_bytes
from private.learning_result_receipts group by kind
union all
select 'progress', operation, count(*), sum(pg_column_size(response_data))
from private.student_progress_event_receipts group by operation
order by response_bytes desc, receipt_family, operation;

-- Report inline and shared lessons separately. A reference in a receipt does not add a second lesson body.
select 'inline learning preparation packages' as item, count(*) as rows, coalesce(sum(pg_column_size(package)), 0) as column_bytes
from private.learning_result_preparations where package <> '{}'::jsonb
union all
select 'shared learning lesson bodies',count(*),coalesce(sum(pg_column_size(content)),0) from private.learning_lesson_snapshots
union all
select 'unit work', count(*), coalesce(sum(pg_column_size(work_data)), 0) from public.student_unit_progress
union all
select 'activity states', count(*), coalesce(sum(pg_column_size(state_data) + coalesce(pg_column_size(checkpoint_parts),0)
    + coalesce(pg_column_size(checkpoint_edition),0)),0) from private.student_activity_state
union all
select 'classroom submissions', count(*), coalesce(sum(pg_column_size(response_data)), 0) from public.classroom_activity_submissions
union all
select 'classroom assignments', count(*), coalesce(sum(pg_column_size(activity_data)), 0) from public.classroom_activity_assignments
order by column_bytes desc, item;

-- Rows containing legacy inline media. Counts and sizes apply to the containing document.
select 'classroom inline scenes' as item, count(*) as rows, coalesce(sum(pg_column_size(response_data)), 0) as column_bytes
from public.classroom_activity_submissions where response_data ? 'excalidrawScene'
union all
select 'unit work containing inline images', count(*), coalesce(sum(pg_column_size(work_data)), 0)
from public.student_unit_progress where work_data::text like '%data:image/%';

-- Optional student-work inventory. Each value is counted where it is stored.
-- A writing confirmation now keeps a link. The permanent answer owner below holds the student’s text.
select count(*) as attempts, count(*) filter (where state_snapshot is not null or checkpoint_owner is not null) as captured_states,
       count(checkpoint_owner) as shared_snapshots,
       coalesce(sum(pg_column_size(state_snapshot)),0) as frozen_state_bytes,
       coalesce(sum(pg_column_size(details)),0) as result_detail_bytes,
       coalesce(sum(pg_column_size(metrics)),0) as inline_metric_bytes
from private.student_activity_attempts;

select count(*) as submissions,
       coalesce(sum(pg_column_size(response)),0) as submitted_text_bytes,
       coalesce(sum(pg_column_size(answers)),0) as structured_answer_bytes,
       coalesce(sum(pg_column_size(evaluation)),0) as evaluation_bytes
from private.class_response_records;

select 'permanent timed answers' as location,count(*) as bodies,coalesce(sum(pg_column_size(answers)),0) as answer_field_bytes
from private.submitted_timed_answers
union all
select 'fallback retained answer archives',count(*),coalesce(sum(pg_column_size(answers)),0)
from private.prepared_answer_archives where answers is not null;

select count(scored_attempt_id) as timed_results_linked_to_original_attempt
from private.class_response_records;

select count(*) as revisions, coalesce(sum(pg_column_size(responses))
       filter (where responses <> '{}'::jsonb),0) as inline_answer_bytes
from private.learning_result_writing_revisions;

select (r.validation_status='validated' and r.full_task_finished_at is not null) is true as finished,
       count(*) as attempts, coalesce(sum(pg_column_size(a.state)),0) as resume_bytes,
       count(a.accepted_validation) as cached_attempts,
       coalesce(sum(pg_column_size(a.accepted_validation)),0) as scoring_cache_bytes
from private.learning_result_attempts a
left join private.learning_result_results r on r.attempt_id=a.id
group by 1 order by 1;

select count(*) as regular_draft_question_rows, coalesce(sum(pg_column_size(answer)),0) as answer_field_bytes
from private.class_draft_question_answers;

select count(*) as coin_actions, count(arcade_cost) as recorded_arcade_purchases,
       (select count(*) from private.coin_welcome_recipients) as welcome_recipients,
       pg_total_relation_size('private.processed_coin_actions') as coin_action_bytes,
       pg_total_relation_size('private.coin_welcome_recipients') as welcome_recipient_bytes
from private.processed_coin_actions;

select (select count(*) from private.class_material_editions) as published_editions,
       count(*) as distinct_lesson_bodies,
       coalesce(sum(pg_column_size(student_content)+pg_column_size(assessment_key)),0) as content_and_key_bytes
from private.class_material_bodies;

select count(*) as issued_marks,count(*) filter(where shares_publication_grading) as marks_sharing_issued_rules
from private.published_vocabulary_grades;

-- Optional comparisons scan both sides and compare the full JSON text. A match
-- describes today's overlap; a student can edit the resume state on their next run.
select 'remaining inline frozen attempts matching current resume state' as comparison,
       count(*) as matches, coalesce(sum(pg_column_size(a.state_snapshot)),0) as matching_column_bytes
from private.student_activity_attempts a
join public.student_activity_state s using (user_id,unit_key,activity_type)
where a.finished_at is not null and a.state_snapshot::text=s.state_data::text
union all
select 'summaries matching best attempt details', count(*), coalesce(sum(pg_column_size(p.details)),0)
from public.student_activity_progress p
join private.student_activity_attempts a
  on a.id=p.best_attempt_id and a.user_id=p.user_id and a.unit_key=p.unit_key and a.activity_type=p.activity_type
where p.details <> '{}'::jsonb and p.details::text=a.details::text;
