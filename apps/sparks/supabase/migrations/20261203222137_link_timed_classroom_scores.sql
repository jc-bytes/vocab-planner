begin;
set local lock_timeout='3s';
alter table private.class_response_records add column scored_attempt_id uuid
  references private.learning_result_results(attempt_id);
create index class_scored_attempt_link on private.class_response_records(scored_attempt_id) where scored_attempt_id is not null;

-- Only source facts recoverable from the frozen attempt, original choice event
-- and scored numbers. The teacher's decision and completion-at-submit stay local.
create function private.scored_reading_event_v1(value bytea) returns jsonb language plpgsql immutable strict set search_path='' as $event$
begin return convert_from(value,'UTF8')::jsonb;
exception when invalid_text_representation or character_not_in_repertoire or untranslatable_character then return null;
end;
$event$;
revoke all on function private.scored_reading_event_v1(bytea) from public,anon,authenticated;
create function private.class_scored_source_v1(attempt uuid,student uuid,assignment uuid)
returns table(choices jsonb, grade_fields jsonb)
language sql stable strict set search_path='' rows 1 as $source$
  with source as (
    select a.schedule,private.scored_reading_event_v1(e.canonical_bytes) event,r.*
    from private.learning_result_attempts a join private.learning_result_results r on r.attempt_id=a.id
    join private.learning_result_evidence e on e.attempt_id=a.id and e.event_type='reading-submission'
    where a.id=attempt and a.user_id=student and a.assignment_id=assignment and a.activity_type='reading-check'
  ), decoded as (
    select source.*,
      (select case when coalesce(bool_and(word is not null and sel is not null and sel ~ '^option:[0-9]{1,9}$'),true)
          then coalesce(jsonb_object_agg(word,case when sel ~ '^option:[0-9]{1,9}$' then substring(sel from 8)::integer end order by n)
              filter(where word is not null),'{}') end from (
        select o->>'wordId' word,source.event#>>array['responses',o->>'id','optionId'] sel,n
        from jsonb_array_elements(case when jsonb_typeof(source.schedule)='array' then source.schedule else '[]' end) with ordinality s(o,n)
      ) picked) choice_map
    from source
  )
  select choice_map,jsonb_build_object('learningAttemptId',attempt_id,'points',points,'weighted',
       jsonb_build_object('numerator',weighted_numerator::text,'denominator',weighted_denominator::text))
    from decoded where jsonb_typeof(schedule)='array' and jsonb_typeof(event->'responses')='object' and choice_map is not null and (select count(*) from source)=1;
$source$;
revoke all on function private.class_scored_source_v1(uuid,uuid,uuid) from public,anon,authenticated;
create function private.pack_class_scored_source_v1() returns trigger language plpgsql security definer set search_path='' as $pack$
declare src record; candidate uuid;
begin
    if new.representation<>3 then new.scored_attempt_id:=null;return new;end if;
    if tg_op='UPDATE' and old.scored_attempt_id is not null and new.scored_attempt_id is null then return new; end if;
    if new.evaluation?'learningAttemptId' and (new.evaluation->>'learningAttemptId') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' then
        candidate:=(new.evaluation->>'learningAttemptId')::uuid;
        -- Keep concurrent maintenance from retiring the source during a new link.
        perform from private.learning_result_attempts a where a.id=candidate and a.user_id=new.student_id
          and a.assignment_id=new.assignment_id for key share;
        if found then
            perform from private.learning_result_evidence e where e.attempt_id=candidate and e.event_type='reading-submission' for key share;
            select * into src from private.class_scored_source_v1(candidate,new.student_id,new.assignment_id);
            if found and jsonb_send(new.answers)=jsonb_send(src.choices)
                and jsonb_send(new.evaluation)=jsonb_send((new.evaluation-array['learningAttemptId','points','weighted'])||src.grade_fields) then
                new.scored_attempt_id:=candidate;
                new.evaluation:=new.evaluation-array['learningAttemptId','points','weighted'];new.answers:='{}';
                return new;
            end if;
        end if;
        new.scored_attempt_id:=null;
    elsif new.scored_attempt_id is not null then
        if not exists(select from private.learning_result_attempts a where a.id=new.scored_attempt_id
            and a.user_id=new.student_id and a.assignment_id=new.assignment_id and a.activity_type='reading-check') then
            raise exception 'Invalid class result reference'; end if;
    end if;
    return new;
end;
$pack$;
revoke all on function private.pack_class_scored_source_v1() from public,anon,authenticated;
create trigger compact_class_score before insert or update of student_id,assignment_id,representation,evaluation,answers,scored_attempt_id
    on private.class_response_records for each row execute function private.pack_class_scored_source_v1();
alter table private.class_response_records add constraint class_scored_reference_shape check(scored_attempt_id is null or
  (representation=3 and answers='{}' and evaluation is not null and not evaluation ?| array['points','weighted','learningAttemptId']));

-- Preserve the established checks for student, class and teacher access by keeping
-- them inside one display reader. Deploy the transition view under its old API.
CREATE OR REPLACE FUNCTION private.class_response_fields_v3(assignment uuid, student uuid)
 RETURNS TABLE(display_text text, answer_map jsonb, grade jsonb)
 LANGUAGE plpgsql
 STABLE STRICT SECURITY DEFINER ROWS 1
 SET search_path TO ''
AS $function$
declare
    current_row private.class_response_records; frozen jsonb; questions jsonb; scored record; choices jsonb;
begin
    -- Also protect a direct call to this helper: accept only actual row keys,
    -- and never an arbitrary writing-revision or material identifier.
    if not coalesce(private.can_read_student_assignment(assignment,student),false)
        and not (current_setting('role') in ('postgres','supabase_admin','service_role') or (current_setting('role')='none'
          and session_user in ('postgres','supabase_admin','service_role'))) then return; end if;
    select * into current_row from private.class_response_records r where r.assignment_id=assignment and r.student_id=student;
    if not found then return; end if;
    if current_row.representation=0 then
        return query select current_row.response,current_row.answers,current_row.evaluation; return;
    end if;
    if current_row.writing_revision is not null then
        select private.learning_writing_answers_v1(w) into strict frozen from private.learning_result_writing_revisions w
            where w.id=current_row.writing_revision and w.user_id=student and w.assignment_id=assignment;
    elsif current_row.archive_id is not null then
        select coalesce(a.answers,receipt.answers) into strict frozen
        from private.prepared_answer_archives a left join private.submitted_timed_answers receipt
          on receipt.user_id=a.user_id and receipt.id=a.answer_id
        where a.writing_id=current_row.archive_id and a.user_id=student;
    end if;
    grade:=current_row.evaluation;choices:=current_row.answers;
    if current_row.scored_attempt_id is not null then
        select * into strict scored from private.class_scored_source_v1(current_row.scored_attempt_id,student,assignment);
        choices:=scored.choices;grade:=grade||scored.grade_fields;
    end if;
    answer_map:=coalesce(frozen,'{}'::jsonb)||coalesce(choices,'{}'::jsonb);
    case current_row.representation
        when 1 then
            select m.assessment_key->'questions' into strict questions from private.class_material_versions m where m.id=current_row.material_version;
            display_text:=private.format_class_question_answers_v1(questions,answer_map);
        when 2 then
            select coalesce(nullif(string_agg(frozen->>key,E'\n\n' order by pos),''),'Reading answers pending')
                into display_text from unnest(current_row.writing_order) with ordinality ordered(key,pos);
        when 3 then
            select left(string_agg('['||key||'] '||case when jsonb_typeof(value)='string' then value#>>'{}' else value::text end,
                E'\n\n' order by key collate "C"),10000) into display_text from jsonb_each(answer_map);
    end case;
    return next;
end;
$function$
;
create or replace function private.class_response_display_v1(assignment uuid,student uuid)
returns table(display_text text,answer_map jsonb) language sql stable strict security definer rows 1 set search_path='' as $f$
    select x.display_text,x.answer_map from private.class_response_fields_v3(assignment,student) x;
$f$;
revoke all on function private.class_response_fields_v3(uuid,uuid) from public,anon;
grant execute on function private.class_response_fields_v3(uuid,uuid) to authenticated,service_role;
create or replace view public.class_assignment_responses with(security_invoker=true,security_barrier=true) as
    select r.assignment_id,r.student_id,
        case when r.representation=0 then r.response else d.display_text end as response,
        r.revision,r.submitted_at,
        case when r.representation=0 then r.answers else d.answer_map end as answers,
        case when r.scored_attempt_id is null then r.evaluation else d.grade end as evaluation
    from private.class_response_records r left join lateral
        private.class_response_fields_v3(case when r.representation<>0 then r.assignment_id end,r.student_id) d on true;

do $writers$
declare f regprocedure:='private.learning_reading_projection_v1(private.learning_result_attempts,private.learning_result_tasks,jsonb,private.learning_result_writing_revisions)'::regprocedure;
    body text;needle text:='writing_revision=excluded.writing_revision,archive_id=null';
begin
    body:=pg_get_functiondef(f);
    if cardinality(string_to_array(body,needle))<>2 then raise exception 'Unexpected projection source'; end if;
    execute replace(body,needle,'scored_attempt_id=excluded.scored_attempt_id,'||needle);
    f:='private.clear_submitted_class_writing_v1()'::regprocedure;
    body:=pg_get_functiondef(f);
    needle:='begin'||chr(10)||'    if not exists(select from private.class_spark_writing_drafts';
    if cardinality(string_to_array(body,needle))<>2 then raise exception 'Unexpected draft cleanup source'; end if;
    execute replace(body,needle,'begin'||chr(10)||$guard$    -- Losing a source link is maintenance, even if another device has since
    -- written a matching draft. A real submission can still clear its own draft.
    if tg_op='UPDATE' and old.scored_attempt_id is not null and new.scored_attempt_id is null
        and (new.assignment_id,new.student_id,new.revision,new.submitted_at,new.response,new.writing_revision,new.archive_id,new.representation)
        is not distinct from (old.assignment_id,old.student_id,old.revision,old.submitted_at,old.response,old.writing_revision,old.archive_id,old.representation)
        and exists(select from private.class_scored_source_v1(old.scored_attempt_id,old.student_id,old.assignment_id) src
          where jsonb_send(src.choices)=jsonb_send(new.answers)) then return new; end if;
    if not exists(select from private.class_spark_writing_drafts$guard$);
    f:='private.write_class_response_view_v1()'::regprocedure;
    body:=pg_get_functiondef(f);
    needle:='set revision=new.revision,submitted_at=new.submitted_at,evaluation=new.evaluation';
    if cardinality(string_to_array(body,needle))<>2 then raise exception 'Unexpected administrative class writer'; end if;
    execute replace(body,needle,needle||', answers=case when scored_attempt_id is null then answers else (select q.choices from private.class_scored_source_v1(scored_attempt_id,old.student_id,old.assignment_id) q) end,scored_attempt_id=null');
end;
$writers$;

create function private.keep_class_scored_source_v1() returns trigger language plpgsql security definer set search_path='' as $preserve$
declare target uuid; original record; src record;
begin
    if tg_op='TRUNCATE' then
        if exists(select from private.class_response_records r where tg_table_name<>'learning_result_evidence' or r.scored_attempt_id is not null)
        then raise exception 'Use scoped deletes while classroom grades exist'; end if;
        return null;
    end if;
    if tg_table_name='learning_result_attempts' then target:=old.id; else target:=old.attempt_id; end if;
    for original in select r.student_id,r.assignment_id from private.class_response_records r
      where r.scored_attempt_id=target for update loop
      select * into strict src from private.class_scored_source_v1(target,original.student_id,original.assignment_id);
      update private.class_response_records r set answers=src.choices,evaluation=r.evaluation||src.grade_fields,scored_attempt_id=null
        where r.scored_attempt_id=target and r.assignment_id=original.assignment_id and r.student_id=original.student_id;
    end loop;
    return old;
end;
$preserve$;
revoke all on function private.keep_class_scored_source_v1() from public,anon,authenticated;
create trigger keep_class_scored_source before delete on private.learning_result_evidence for each row
    when(old.event_type='reading-submission') execute function private.keep_class_scored_source_v1();
create trigger keep_class_scored_source before delete on private.learning_result_attempts for each row execute function private.keep_class_scored_source_v1();
create trigger keep_class_scored_source before delete on private.learning_result_results for each row execute function private.keep_class_scored_source_v1();
create trigger keep_class_scored_truncate before truncate on private.learning_result_evidence for each statement execute function private.keep_class_scored_source_v1();
create trigger keep_class_scored_truncate before truncate on private.learning_result_attempts for each statement execute function private.keep_class_scored_source_v1();
create trigger keep_class_scored_truncate before truncate on private.learning_result_results for each statement execute function private.keep_class_scored_source_v1();

-- If a retained classroom grade or retake still owns the submitted words
-- after revision retirement, the student's finished check can use them too.
create or replace function private.reading_locked_draft_v1(target_attempt uuid)
returns jsonb language sql stable set search_path='' as $locked$
    with source as (
        select a.user_id,convert_from(e.canonical_bytes,'UTF8')::jsonb event
        from private.learning_result_attempts a join private.learning_result_evidence e on e.attempt_id=a.id
        where a.id=target_attempt and e.event_type='reading-submission'
    )
    select jsonb_build_object('multipleChoice',s.event->'responses','writing',coalesce(
        private.learning_writing_answers_v1(w),archive.answers,body.answers,'{}'))
    from source s left join private.learning_result_writing_revisions w
        on w.user_id=s.user_id and w.id=(s.event->>'writingRevisionId')::uuid
    left join private.prepared_answer_archives archive
        on archive.user_id=s.user_id and archive.writing_id=(s.event->>'writingRevisionId')::uuid
    left join private.submitted_timed_answers body on body.user_id=archive.user_id and body.id=archive.answer_id;
$locked$;

-- Backfill only grade representations proven to expand exactly. Do not change
-- student's text, submission revision/time or clear newly edited drafts.
alter table private.class_response_records disable trigger clear_submitted_class_writing;
update private.class_response_records set evaluation=evaluation where representation=3 and evaluation?'learningAttemptId';
alter table private.class_response_records enable trigger clear_submitted_class_writing;
-- Already scheduled daily maintenance should also visit the new physical answer table.
-- Keep all previously registered targets and the same daily run time.
do $maintenance$
declare j record;
begin
    select jobname,schedule,command into strict j from cron.job where jobname='sparks-daily-class-writing-cleanup';
    if cardinality(string_to_array(j.command,'private.prepared_answer_archives'))<>2 then raise exception 'Unexpected daily storage targets';end if;
    perform cron.schedule(j.jobname,j.schedule,replace(j.command,'private.prepared_answer_archives','private.prepared_answer_archives, private.submitted_timed_answers'));
end;
$maintenance$;

commit;
