-- A unit save carries the complete resume map. Only replace a child row when
-- its saved representation changes. The unit still records every accepted save.
do $migration$
declare
    original text := pg_get_functiondef('private.upsert_student_unit_work_v3(uuid,text,jsonb,jsonb)'::regprocedure);
    previous text := $body$state_version = excluded.state_version,
                    updated_at = now();$body$;
    replacement text := $body$state_version = excluded.state_version,
                    updated_at = now()
                where public.student_activity_state.state_data::text is distinct from excluded.state_data::text
                   or public.student_activity_state.state_version is distinct from excluded.state_version
                   or public.student_activity_state.assignment_id is distinct from excluded.assignment_id;$body$;
begin
    if cardinality(string_to_array(original, previous)) <> 2 then
        raise exception 'Expected one activity-state conflict update in upsert_student_unit_work_v3';
    end if;
    execute replace(original, previous, replacement);
end;
$migration$;
