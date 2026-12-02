begin;
set local lock_timeout = '2s';

-- Some activity clients send exactly the same counts or label that the server
-- already records on the finished attempt. NULL in this private column means
-- those typed fields reproduce the complete original metrics object.
alter table private.student_activity_attempts alter column metrics drop not null;

create function private.derived_activity_metrics_v1(correct integer, attempted integer, label text)
returns jsonb language sql immutable set search_path = '' as $$
    select case
        when correct is not null and attempted is not null then
            jsonb_build_object('correctActions', correct, 'attemptedActions', attempted)
        when correct is null and attempted is null and label is not null then
            jsonb_build_object('metricLabel', label)
    end;
$$;

create function private.store_activity_metrics_v1()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
    -- A later correction to a scoring column must preserve the JSON originally
    -- submitted with the attempt, just as an inline metrics object would.
    if tg_op = 'UPDATE' and new.metrics is null and old.metrics is null then
        new.metrics := private.derived_activity_metrics_v1(old.correct_actions, old.attempted_actions, old.metric_label);
    end if;
    if new.metrics is null and private.derived_activity_metrics_v1(new.correct_actions, new.attempted_actions, new.metric_label) is null then
        raise exception 'Stored metrics require reproducible action counts or a label';
    end if;
    if new.metrics <> '{}'::jsonb and new.metrics::text =
        private.derived_activity_metrics_v1(new.correct_actions, new.attempted_actions, new.metric_label)::text then
        new.metrics := null;
    end if;
    return new;
end;
$$;

create trigger store_activity_metrics before insert or update of metrics, correct_actions, attempted_actions, metric_label
    on private.student_activity_attempts for each row execute function private.store_activity_metrics_v1();

revoke all on function private.derived_activity_metrics_v1(integer,integer,text), private.store_activity_metrics_v1()
    from public, anon, authenticated;

-- This projection serves student progress, teacher attempt history and school exports.
do $migration$
declare
    original text := pg_get_functiondef('private.student_activity_attempt_json(private.student_activity_attempts)'::regprocedure);
    field text := $field$'metrics', p_attempt.metrics,$field$;
begin
    if cardinality(string_to_array(original, field)) <> 2 then
        raise exception 'Expected one activity attempt metrics projection';
    end if;
    execute replace(original, field,
        $field$'metrics', coalesce(p_attempt.metrics, private.derived_activity_metrics_v1(p_attempt.correct_actions, p_attempt.attempted_actions, p_attempt.metric_label)),$field$);
end;
$migration$;

commit;
