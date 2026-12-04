begin;

alter table private.class_response_records
    add column reading_is_complete boolean,
    add column reading_needs_teacher_review boolean;

-- Extract actual booleans only. JSON null, strings and missing keys have
-- different historical representations and must round-trip through the view.
create function private.split_class_reading_status_v1(document jsonb)
returns table(evaluation jsonb, is_complete boolean, needs_teacher_review boolean)
language sql immutable set search_path = '' as $split$
    with flags as (
        select case document -> 'isComplete' when 'true'::jsonb then true when 'false'::jsonb then false end as complete,
               case document -> 'needsTeacherReview' when 'true'::jsonb then true when 'false'::jsonb then false end as needs_review
    )
    select case when complete is null and needs_review is null then document
                else document - array_remove(array[
                    case when complete is not null then 'isComplete' end,
                    case when needs_review is not null then 'needsTeacherReview' end
                ], null) end,
           complete, needs_review
    from flags;
$split$;

create function private.expand_class_reading_status_v1(document jsonb, complete boolean, needs_review boolean)
returns jsonb
language sql immutable set search_path = '' as $expand$
    select case when complete is null and needs_review is null then document
                else document || jsonb_strip_nulls(jsonb_build_object('isComplete', complete, 'needsTeacherReview', needs_review))
           end;
$expand$;

revoke all on function private.split_class_reading_status_v1(jsonb) from public, anon, authenticated;
grant execute on function private.split_class_reading_status_v1(jsonb) to service_role;
revoke all on function private.expand_class_reading_status_v1(jsonb, boolean, boolean) from public, anon;
grant execute on function private.expand_class_reading_status_v1(jsonb, boolean, boolean) to authenticated, service_role;

-- The invoker view writer uses this existing reader to preserve scored answers
-- when a service-role update detaches an attempt reference. The reader matches
-- the attempt, student and assignment, and can read the linked private rows
-- without granting the service role access to the underlying evidence tables.
alter function private.class_scored_source_v1(uuid, uuid, uuid) security definer;
grant execute on function private.class_scored_source_v1(uuid, uuid, uuid) to service_role;

-- The ALTER TABLE lock isolates this rewrite. Keep the existing links and
-- revisions and do not re-run the scored-attempt compaction during backfill.
alter table private.class_response_records disable trigger compact_class_score;
with packed as (
    select r.assignment_id, r.student_id, s.*
    from private.class_response_records r
    cross join lateral private.split_class_reading_status_v1(r.evaluation) s
    where s.is_complete is not null or s.needs_teacher_review is not null
)
update private.class_response_records r
set evaluation = packed.evaluation,
    reading_is_complete = packed.is_complete,
    reading_needs_teacher_review = packed.needs_teacher_review
from packed
where r.assignment_id = packed.assignment_id and r.student_id = packed.student_id;
alter table private.class_response_records enable trigger compact_class_score;

alter table private.class_response_records add constraint class_reading_status_storage_shape check (
    jsonb_typeof(evaluation -> 'isComplete') is distinct from 'boolean'
    and jsonb_typeof(evaluation -> 'needsTeacherReview') is distinct from 'boolean'
    and (reading_is_complete is null or (jsonb_typeof(evaluation) is not distinct from 'object' and not evaluation ? 'isComplete'))
    and (reading_needs_teacher_review is null or (jsonb_typeof(evaluation) is not distinct from 'object' and not evaluation ? 'needsTeacherReview'))
);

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
    grade := private.expand_class_reading_status_v1(
        current_row.evaluation, current_row.reading_is_complete, current_row.reading_needs_teacher_review);
    if current_row.representation=0 then
        return query select current_row.response,current_row.answers,grade; return;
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
    choices:=current_row.answers;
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
$function$;

create or replace view public.class_assignment_responses with (security_invoker=true, security_barrier=true) as
    select r.assignment_id,r.student_id,
        case when r.representation=0 then r.response else d.display_text end as response,
        r.revision,r.submitted_at,
        case when r.representation=0 then r.answers else d.answer_map end as answers,
        case when r.scored_attempt_id is null then private.expand_class_reading_status_v1(
            r.evaluation, r.reading_is_complete, r.reading_needs_teacher_review)
        else d.grade end as evaluation
    from private.class_response_records r left join lateral
        private.class_response_fields_v3(case when r.representation<>0 then r.assignment_id end,r.student_id) d on true;

CREATE OR REPLACE FUNCTION private.write_class_response_view_v1()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare status record;
begin
    if tg_op='DELETE' then
        delete from private.class_response_records
        where assignment_id=old.assignment_id and student_id=old.student_id;
        return old;
    end if;
    select * into status from private.split_class_reading_status_v1(new.evaluation);
    if tg_op='INSERT' then
        insert into private.class_response_records(assignment_id,student_id,response,revision,submitted_at,answers,evaluation,
            reading_is_complete,reading_needs_teacher_review)
        values(new.assignment_id,new.student_id,new.response,new.revision,new.submitted_at,new.answers,status.evaluation,
            status.is_complete,status.needs_teacher_review);
        return new;
    end if;
    if new.assignment_id=old.assignment_id and new.student_id=old.student_id and new.response=old.response
        and new.answers is not distinct from old.answers then
        update private.class_response_records set revision=new.revision,submitted_at=new.submitted_at,evaluation=status.evaluation,
            reading_is_complete=status.is_complete,reading_needs_teacher_review=status.needs_teacher_review,
            answers=case when scored_attempt_id is null then answers else (select q.choices from private.class_scored_source_v1(scored_attempt_id,old.student_id,old.assignment_id) q) end,scored_attempt_id=null
        where assignment_id=old.assignment_id and student_id=old.student_id;
    else
        if new.response is distinct from old.response then
            new.answers:=null;
            new.evaluation:=null;
            select * into status from private.split_class_reading_status_v1(null);
        end if;
        update private.class_response_records set assignment_id=new.assignment_id,student_id=new.student_id,
            response=new.response,answers=new.answers,evaluation=status.evaluation,revision=new.revision,submitted_at=new.submitted_at,
            reading_is_complete=status.is_complete,reading_needs_teacher_review=status.needs_teacher_review,
            representation=0,writing_revision=null,archive_id=null,material_version=null,writing_order=null
        where assignment_id=old.assignment_id and student_id=old.student_id;
    end if;
    return new;
end;
$function$;

CREATE OR REPLACE FUNCTION private.store_class_response_v2(p_assignment_id uuid, p_response text, p_expected_revision integer, normalized jsonb, grade jsonb, material uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare a public.class_assignments; prior public.class_assignment_responses; class_key uuid; same boolean;
begin
    select class_id into class_key from public.class_assignments where id=p_assignment_id;
    perform 1 from public.schools where id=(select school_id from public.class_assignments where id=p_assignment_id) for share;
    perform 1 from public.teaching_classes where id=class_key and not archived for share;
    if not found then raise exception 'Class is unavailable.' using errcode='42501'; end if;
    select * into a from public.class_assignments where id=p_assignment_id for share;
    if not private.is_class_member(a.class_id) or a.withdrawn or a.release_at>now()
       or (a.close_at is not null and a.close_at<=now()) or a.kind<>'spark' then
        raise exception 'Assignment is not accepting responses.' using errcode='42501';
    end if;
    if p_expected_revision is null or p_expected_revision<0 or p_response is null or length(trim(p_response)) not between 1 and 10000 then
        raise exception 'Enter a response and its revision.'; end if;
    perform pg_advisory_xact_lock(hashtextextended(p_assignment_id::text||auth.uid()::text,0));
    perform from private.class_response_records r where r.assignment_id=p_assignment_id and r.student_id=auth.uid() for update;
    select * into prior from public.class_assignment_responses where assignment_id=p_assignment_id and student_id=auth.uid();
    same:=coalesce(prior.response=trim(p_response),false);
    if same and (material is null or (prior.answers is not distinct from normalized and prior.evaluation is not distinct from grade)) then return to_jsonb(prior); end if;
    if not same and coalesce(prior.revision,0)<>p_expected_revision then raise exception 'This response changed. Reopen the assignment before saving.'; end if;
    insert into private.class_response_records as r(assignment_id,student_id,response,answers,evaluation,representation,material_version,
        reading_is_complete,reading_needs_teacher_review)
    select p_assignment_id,auth.uid(),case when material is null then trim(p_response) end,normalized,s.evaluation,
        case when material is null then 0 else 1 end,material,s.is_complete,s.needs_teacher_review
    from private.split_class_reading_status_v1(grade) s
    on conflict(assignment_id,student_id) do update set response=excluded.response,answers=excluded.answers,evaluation=excluded.evaluation,
        reading_is_complete=excluded.reading_is_complete,reading_needs_teacher_review=excluded.reading_needs_teacher_review,
        representation=excluded.representation,material_version=excluded.material_version,writing_revision=null,archive_id=null,writing_order=null,
        revision=r.revision+case when same then 0 else 1 end,submitted_at=case when same then r.submitted_at else now() end;
    select * into strict prior from public.class_assignment_responses where assignment_id=p_assignment_id and student_id=auth.uid();
    return to_jsonb(prior);
end;
$function$;

CREATE OR REPLACE FUNCTION private.learning_reading_projection_v1(attempt private.learning_result_attempts, task private.learning_result_tasks, result jsonb, writing private.learning_result_writing_revisions)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
<<projection>>
declare head private.learning_result_writing_heads;legacy public.class_assignment_responses;event jsonb;opportunity jsonb;word jsonb;outcome jsonb;
 answers jsonb:='{}'::jsonb;checks jsonb:='[]'::jsonb;evaluation jsonb;correct_count integer:=0;automatic_count integer:=jsonb_array_length(task.task->'words');
 total integer:=jsonb_array_length(task.task->'words')+jsonb_array_length(coalesce(task.task->'writingQuestions','[]'));completed boolean;question jsonb;selected text;
begin
 if task.activity_type<>'reading-check' then return;end if;
 perform pg_advisory_xact_lock(hashtextextended(coalesce(attempt.assignment_id::text,attempt.context_key)||attempt.user_id::text,0));
 if writing.id is not null then
  select * into head from private.learning_result_writing_heads h where h.user_id=attempt.user_id and h.context_key=attempt.context_key and h.content_version=task.canonical_digest for update;
  if head.writing_revision_id is distinct from writing.id then raise exception 'WRITING_CONFLICT';end if;
 end if;
 if attempt.assignment_id is not null then
  select revision into legacy.revision from private.class_response_records where assignment_id=attempt.assignment_id and student_id=attempt.user_id for update;
  if writing.id is not null and head.legacy_revision is distinct from legacy.revision then raise exception 'WRITING_CONFLICT';end if;
 end if;
 select convert_from(e.canonical_bytes,'UTF8')::jsonb into event from private.learning_result_evidence e where e.attempt_id=attempt.id and e.event_type='reading-submission';
 for opportunity in select jsonb_array_elements(attempt.schedule) loop
  select w into word from jsonb_array_elements(task.task->'words') w where w->>'id'=opportunity->>'wordId';
  selected:=event->'responses'->(opportunity->>'id')->>'optionId';
  outcome:=private.learning_response_credit_v1(task.task,opportunity,jsonb_build_object('optionId',selected),false);
  -- Source options use stable option:<original index> IDs for legacy response readers.
  if selected !~ '^option:[0-9]+$' then raise exception 'INVALID_SOURCE';end if;
  answers:=answers||jsonb_build_object(word->>'id',substring(selected from 8)::integer);
  correct_count:=correct_count+case when (outcome->>'correct')::boolean then 1 else 0 end;
  checks:=checks||jsonb_build_array(jsonb_build_object('id',word->>'id','answered',true,'correct',outcome->'correct'));
 end loop;
 for question in select jsonb_array_elements(coalesce(task.task->'writingQuestions','[]')) loop
  checks:=checks||jsonb_build_array(jsonb_build_object('id',question->>'id','answered',true,'correct',null));end loop;
 completed:=coalesce((result->>'passed')::boolean,false) or exists(select 1 from private.learning_result_support s where s.user_id=attempt.user_id and s.context_key=attempt.context_key and s.activity_type=attempt.activity_type and s.earned_completion);
 evaluation:=jsonb_build_object('answered',total,'total',total,'correct',correct_count,'automaticTotal',automatic_count,'needsTeacherReview',total>automatic_count,
 'isComplete',completed,'results',checks,'weighted',result->'weighted','points',result->'points','learningAttemptId',attempt.id);
 if attempt.assignment_id is not null then
  insert into private.class_response_records as r(assignment_id,student_id,response,answers,evaluation,representation,writing_revision,
        reading_is_complete,reading_needs_teacher_review)
        select attempt.assignment_id,attempt.user_id,null,projection.answers,s.evaluation,3,writing.id,s.is_complete,s.needs_teacher_review
        from private.split_class_reading_status_v1(projection.evaluation) s
        on conflict(assignment_id,student_id) do update set response=null,answers=excluded.answers,evaluation=excluded.evaluation,representation=3,
            reading_is_complete=excluded.reading_is_complete,reading_needs_teacher_review=excluded.reading_needs_teacher_review,
            scored_attempt_id=excluded.scored_attempt_id,writing_revision=excluded.writing_revision,archive_id=null,writing_order=null,material_version=null,revision=r.revision+1,submitted_at=now()
        returning revision into legacy.revision;
  if writing.id is not null then update private.learning_result_writing_heads set legacy_revision=legacy.revision where user_id=attempt.user_id and context_key=attempt.context_key and content_version=task.canonical_digest;end if;
 else
  insert into public.student_spark_responses(user_id,spark_id,answers,evaluation,is_complete,completed_at)
  values(attempt.user_id,attempt.spark_id,coalesce(writing.responses,'{}')||answers,evaluation,completed,case when completed then now() else null end)
  on conflict(user_id,spark_id) do update set answers=excluded.answers,evaluation=excluded.evaluation,
   is_complete=student_spark_responses.is_complete or excluded.is_complete,completed_at=coalesce(student_spark_responses.completed_at,excluded.completed_at);
 end if;
end $function$;

CREATE OR REPLACE FUNCTION private.learning_writing_v1(p_expected_user_id uuid, p_operation_id uuid, p_payload text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare request jsonb:=private.learning_request_v1(p_expected_user_id,p_operation_id,p_payload,'writing');p jsonb:=request->'payload';receipt jsonb;
 prepared private.learning_result_preparations;task private.learning_result_tasks;head private.learning_result_writing_heads;writing_id uuid;
 question jsonb;responses jsonb:='{}'::jsonb;answer text;response_text text:='';legacy public.class_assignment_responses;merged_answers jsonb;response jsonb;expected uuid;
begin
 perform private.learning_keys_v1(p,array['contractVersion','preparationId','writingRevisionId','expectedWritingRevisionId','expectedLegacyRevision','responses']);
 perform pg_advisory_xact_lock(hashtextextended(p_expected_user_id::text||':'||p_operation_id::text,0));
 receipt:=private.learning_receipt_v1(p_expected_user_id,p_operation_id,'writing',request->>'requestHash');if receipt is not null then return receipt;end if;
 select * into prepared from private.learning_result_preparations where id=(p->>'preparationId')::uuid and user_id=p_expected_user_id;
 if prepared.id is null then raise exception 'PREPARATION_REQUIRED' using errcode='42501';end if;
 select * into task from private.learning_result_tasks where id=prepared.task_id;
 if task.activity_type<>'reading-check' or not private.has_school_role(task.school_id,'student')
 or (prepared.assignment_id is not null and not private.can_read_student_assignment(prepared.assignment_id,p_expected_user_id)) then raise exception 'ACTIVITY_UNAVAILABLE' using errcode='42501';end if;
 if jsonb_typeof(p->'responses') is distinct from 'object' or octet_length(private.learning_json_canonical_v1((p->'responses')::json))>10000 then raise exception 'INVALID_WRITING';end if;
 for question in select jsonb_array_elements(coalesce(task.task->'writingQuestions','[]')) loop
  if jsonb_typeof(p->'responses'->(question->>'id')) is distinct from 'string' then raise exception 'WRITING_INCOMPLETE';end if;
  answer:=trim(p->'responses'->>(question->>'id'));
  if length(answer) not between 12 and 3000 then raise exception 'WRITING_INCOMPLETE';end if;
  responses:=responses||jsonb_build_object(question->>'id',answer);
  response_text:=response_text||case when response_text='' then '' else E'\n\n' end||answer;
 end loop;
 if (select count(*) from jsonb_object_keys(responses))<>(select count(*) from jsonb_object_keys(p->'responses')) then raise exception 'INVALID_WRITING';end if;
 -- The same context lock also serializes existing classroom response writes.
 perform pg_advisory_xact_lock(hashtextextended(coalesce(prepared.assignment_id::text,prepared.context_key)||p_expected_user_id::text,0));
 select * into head from private.learning_result_writing_heads h where h.user_id=p_expected_user_id and h.context_key=prepared.context_key and h.content_version=task.canonical_digest for update;
 expected:=(p->>'expectedWritingRevisionId')::uuid;
 if head.writing_revision_id is distinct from expected then raise exception 'WRITING_CONFLICT' using detail=jsonb_build_object('writingRevisionId',head.writing_revision_id)::text;end if;
 if prepared.assignment_id is not null then
  perform from private.class_response_records where assignment_id=prepared.assignment_id and student_id=p_expected_user_id for update;
  select * into legacy from public.class_assignment_responses where assignment_id=prepared.assignment_id and student_id=p_expected_user_id;
  if jsonb_typeof(p->'expectedLegacyRevision') is distinct from 'number' or coalesce(legacy.revision,0) is distinct from (p->>'expectedLegacyRevision')::integer then raise exception 'WRITING_CONFLICT';end if;
 end if;
 if exists(select 1 from private.learning_result_writing_revisions where id=(p->>'writingRevisionId')::uuid) then raise exception 'WRITING_CONFLICT';end if;
 writing_id:=(p->>'writingRevisionId')::uuid;
 -- A writing save cannot mark a check passed or invent an automatic score.
 if prepared.assignment_id is not null then
  merged_answers:=case when legacy.response=coalesce(nullif(response_text,''),'Reading answers pending') then
        coalesce(legacy.answers,'{}')-array(select jsonb_object_keys(responses)) else '{}'::jsonb end;
      insert into private.class_response_records as r(assignment_id,student_id,response,answers,evaluation,representation,writing_revision,writing_order)
      values(prepared.assignment_id,p_expected_user_id,null,merged_answers,null,2,writing_id,
          array(select q->>'id' from jsonb_array_elements(coalesce(task.task->'writingQuestions','[]')) with ordinality vals(q,ord) order by ord))
      on conflict(assignment_id,student_id) do update set response=null,answers=excluded.answers,evaluation=null,representation=2,
            reading_is_complete=null,reading_needs_teacher_review=null,
          writing_revision=excluded.writing_revision,archive_id=null,writing_order=excluded.writing_order,material_version=null,
          revision=r.revision+1,submitted_at=now() returning revision into legacy.revision;
     else
  insert into public.student_spark_responses(user_id,spark_id,answers,question_snapshot) values(p_expected_user_id,prepared.spark_id,responses,coalesce(private.learning_preparation_content_v1(prepared)->'source'->'questions','[]'))
  on conflict(user_id,spark_id) do update set answers=student_spark_responses.answers||excluded.answers,evaluation='{}';
 end if;
 response:=jsonb_build_object('status','saved','writingRevisionId',writing_id,'responses',responses,'legacyRevision',legacy.revision);
 insert into private.submitted_timed_answers(user_id,id,answers) values(p_expected_user_id,p_operation_id,responses);
 insert into private.learning_result_writing_revisions(id,user_id,assignment_id,context_key,spark_id,content_version,predecessor_id,responses,answer_id)
 values(writing_id,p_expected_user_id,prepared.assignment_id,prepared.context_key,prepared.spark_id,task.canonical_digest,expected,'{}',p_operation_id);
 insert into private.learning_result_receipts(user_id,operation_id,kind,request_hash,accepted_revision,response,writing_answer_id)
 values(p_expected_user_id,p_operation_id,'writing',request->>'requestHash',coalesce(legacy.revision,0),private.pack_timed_writing_reply_v1(response,coalesce(legacy.revision,0)),p_operation_id);
 insert into private.learning_result_writing_heads(user_id,context_key,content_version,writing_revision_id,legacy_revision)
 values(p_expected_user_id,prepared.context_key,task.canonical_digest,writing_id,legacy.revision)
 on conflict(user_id,context_key,content_version) do update set writing_revision_id=excluded.writing_revision_id,legacy_revision=excluded.legacy_revision;
 return response;
end $function$;

CREATE OR REPLACE FUNCTION private.teacher_class_progress_v2(p_school_id uuid, p_class_id uuid, p_from date, p_to date, p_activity_type text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare result jsonb; zone text;
begin
    if auth.uid() is null or not exists (
        select 1 from public.teaching_classes c where c.id=p_class_id and c.school_id=p_school_id
          and private.owns_teaching_class(c.id)
    ) then raise exception 'Class progress unavailable.' using errcode='42501'; end if;
    if p_from is null or p_to is null or p_from > p_to then raise exception 'Invalid progress date range.' using errcode='22023'; end if;
    select timezone into zone from public.schools where id=p_school_id;

    with assignments as materialized (
        select a.id, a.kind, v.student_content as content
        from public.class_assignments a
        join public.teaching_classes c on c.id=a.class_id
        join private.class_material_versions v on v.id=a.version_id
        where a.class_id=p_class_id and a.school_id=p_school_id and not c.archived and not a.withdrawn
          and a.release_at <= now()
          and a.release_at >= (p_from::timestamp at time zone zone)
          and a.release_at < ((p_to + 1)::timestamp at time zone zone)
          and coalesce(v.student_content#>>'{activitySettings,retiredWeeklySet}','false') <> 'true'
    ), roster as materialized (
        select m.student_id from public.class_memberships m where m.class_id=p_class_id and m.active
    ), tasks as materialized (
        select a.id, a.kind, required.activity_type
        from assignments a cross join lateral (
            select distinct value as activity_type from jsonb_array_elements_text(
                case when a.kind='vocabulary' and jsonb_typeof(a.content#>'{activitySettings,requiredActivities}')='array'
                     then a.content#>'{activitySettings,requiredActivities}' else '[]'::jsonb end)
            union all select '' where a.kind='spark' and coalesce(a.content->>'checkMode',a.content->>'check_mode')='required'
        ) required
        where p_activity_type is null or required.activity_type = p_activity_type
    ), credits as materialized (
        select * from private.assignment_replacement_credits(array(select id from assignments))
    ), statuses as (
        select m.student_id, t.id, case when t.kind='vocabulary' then
            case when p.verified and (p.is_complete or (p.completion_semantics='legacy' and p.score>=100)) then 'Completed'
                 when credit.student_id is not null then 'Replacement credit'
                 when p.user_id is not null then 'In progress' else 'Not started' end
        else
            -- Matches readingReviewStatus, including feedback on an older revision.
            case when r.student_id is null then 'Not started'
                 when f.review_status is not null and f.review_status <> 'unreviewed' then
                    case when not coalesce(f.response_revision > 0 and f.response_revision=r.revision,false) then 'Needs review'
                         when f.review_status='needs_revision' then 'Needs revision'
                         when f.review_status='reviewed' then
                            case when r.reading_is_complete is true then 'Completed' else 'In progress' end
                         else 'Needs review' end
                 when r.reading_needs_teacher_review is false then
                    case when r.reading_is_complete is true then 'Completed' else 'In progress' end
                 else 'Needs review' end
        end as status
        from roster m cross join tasks t
        left join public.student_activity_progress p on t.kind='vocabulary' and p.assignment_id=t.id and p.user_id=m.student_id and p.activity_type=t.activity_type
        left join credits credit on credit.assignment_id=t.id and credit.student_id=m.student_id and credit.activity_type=t.activity_type
        left join private.class_response_records r on t.kind='spark' and r.assignment_id=t.id and r.student_id=m.student_id
        left join private.student_assignment_feedback f on t.kind='spark' and f.assignment_id=t.id and f.student_id=m.student_id and f.activity_type='' and f.school_id=p_school_id
    ), counts as (
        select student_id, count(*) as required, count(*) filter(where status in ('Completed', 'Replacement credit')) as completed,
            count(*) filter(where status='Replacement credit') as credited,
            count(*) filter(where status='Needs review') as review
        from statuses group by student_id
    ), unknown as (
        select count(*) as total from assignments where
            (p_activity_type is distinct from '' and kind='vocabulary'
                and coalesce(jsonb_typeof(content#>'{activitySettings,requiredActivities}'),'null') <> 'array')
            or ((p_activity_type is null or p_activity_type = '') and kind='spark'
                and coalesce(content->>'checkMode',content->>'check_mode','') not in ('required','optional','reading_only'))
    )
    select coalesce(jsonb_agg(jsonb_build_object('studentId',m.student_id,
        'required',coalesce(c.required,0),'completed',coalesce(c.completed,0),
        'credited',coalesce(c.credited,0),'review',coalesce(c.review,0),'unknown',u.total) order by m.student_id),'[]'::jsonb)
    into result from roster m left join counts c using(student_id) cross join unknown u;
    return result;
end;
$function$;

commit;
