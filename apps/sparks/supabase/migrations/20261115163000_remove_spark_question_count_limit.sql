begin;

alter table public.weekly_sparks
    drop constraint if exists weekly_sparks_questions_array_check;

alter table public.weekly_sparks
    add constraint weekly_sparks_questions_array_check
    check (jsonb_typeof(questions) = 'array');

do $$
declare
    function_definition text := pg_get_functiondef('private.submit_student_spark_response(text,jsonb)'::regprocedure);
    limited_query text := E'order by entry.position\n            limit 3';
begin
    if strpos(function_definition, limited_query) = 0 then
        raise exception 'Unexpected Spark submission function definition. Question limit was not changed.';
    end if;
    execute replace(function_definition, limited_query, 'order by entry.position');
end;
$$;

notify pgrst, 'reload schema';

commit;
