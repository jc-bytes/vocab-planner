-- Share the submitted answer between classroom grading, retry and frozen reading records.
begin;
set local lock_timeout='2s';

create table private.prepared_answer_archives (
    writing_id uuid primary key,
    user_id uuid not null references auth.users on delete cascade,
    receipt_operation_id uuid,
    answers jsonb,
    foreign key(user_id,receipt_operation_id) references private.learning_result_receipts(user_id,operation_id),
    check (num_nonnulls(receipt_operation_id,answers)=1)
);
create index prepared_answer_archived_receipt on private.prepared_answer_archives(user_id,receipt_operation_id) where receipt_operation_id is not null;
create table private.prepare_writing_references (
    user_id uuid not null,
    operation_id uuid not null,
    writing_id uuid references private.learning_result_writing_revisions(id) deferrable initially deferred,
    archive_id uuid references private.prepared_answer_archives(writing_id),
    primary key(user_id,operation_id),
    foreign key(user_id,operation_id) references private.learning_result_receipts(user_id,operation_id) on delete cascade,
    check (num_nonnulls(writing_id,archive_id)=1)
);
create index prepare_writing_reference_revision on private.prepare_writing_references(writing_id) where writing_id is not null;
create index prepare_writing_reference_archive on private.prepare_writing_references(archive_id) where archive_id is not null;
alter table private.prepare_writing_references enable row level security;
alter table private.prepared_answer_archives enable row level security;
revoke all on private.prepare_writing_references,private.prepared_answer_archives from public,anon,authenticated;
alter table public.class_assignment_responses set schema private;
alter table private.class_assignment_responses rename to class_response_records;
alter table private.class_response_records alter column response drop not null;
alter table private.class_response_records add column representation smallint not null default 0,
    add column writing_revision uuid references private.learning_result_writing_revisions(id) deferrable initially deferred,
    add column archive_id uuid references private.prepared_answer_archives(writing_id),
    add column material_version uuid references private.class_material_versions(id),
    add column writing_order text[];
-- 0 = historical/raw including plain free text, 1 = question form, 2 = writing staged, 3 = timed final.
alter table private.class_response_records add check (
    (representation=0 and response is not null and archive_id is null and writing_revision is null and material_version is null and writing_order is null)
    or (representation=1 and response is null and archive_id is null and writing_revision is null and material_version is not null and writing_order is null)
    or (representation=2 and response is null and num_nonnulls(writing_revision,archive_id)=1 and material_version is null and writing_order is not null)
    or (representation=3 and response is null and num_nonnulls(writing_revision,archive_id)<=1 and material_version is null and writing_order is null));
create index class_response_writing_reference on private.class_response_records(writing_revision) where writing_revision is not null;
create index class_response_material_reference on private.class_response_records(material_version) where material_version is not null;

create index class_response_archive_reference on private.class_response_records(archive_id) where archive_id is not null;

-- The same formatter builds the original response for a save, retry or read.
create function private.format_class_question_answers_v1(questions jsonb, answers jsonb) returns text
language sql immutable strict set search_path='' as $format$
    select btrim(string_agg('['||(q->>'id')||'] '||(q->>'prompt')||E'\n'||
        case when q->>'type'='multiple_choice' then
            ((answers->>(q->>'id'))::integer+1)::text||'. '||(q->'options'->>((answers->>(q->>'id'))::integer))
        else answers->>(q->>'id') end,E'\n\n' order by position))
    from jsonb_array_elements(questions) with ordinality items(q,position);
$format$;
revoke all on function private.format_class_question_answers_v1(jsonb,jsonb) from public,anon,authenticated;

create function private.class_response_display_v1(assignment uuid,student uuid) returns table(display_text text,answer_map jsonb)
language plpgsql stable strict security definer rows 1 set search_path='' as $$
declare
    current_row private.class_response_records; frozen jsonb; questions jsonb;
begin
    -- Also protect a direct call to this helper: accept only actual row keys,
    -- and never an arbitrary writing-revision or material identifier.
    if not coalesce(private.can_read_student_assignment(assignment,student),false)
        and not (current_setting('role') in ('postgres','supabase_admin','service_role') or (current_setting('role')='none'
          and session_user in ('postgres','supabase_admin','service_role'))) then return; end if;
    select * into current_row from private.class_response_records r where r.assignment_id=assignment and r.student_id=student;
    if not found then return; end if;
    if current_row.representation=0 then
        return query select current_row.response,current_row.answers; return;
    end if;
    if current_row.writing_revision is not null then
        select private.learning_writing_answers_v1(w) into strict frozen from private.learning_result_writing_revisions w
            where w.id=current_row.writing_revision and w.user_id=student and w.assignment_id=assignment;
    elsif current_row.archive_id is not null then
        select coalesce(a.answers,receipt.response->'responses') into strict frozen
        from private.prepared_answer_archives a left join private.learning_result_receipts receipt
          on receipt.user_id=a.user_id and receipt.operation_id=a.receipt_operation_id
        where a.writing_id=current_row.archive_id and a.user_id=student;
    end if;
    answer_map:=coalesce(frozen,'{}'::jsonb)||coalesce(current_row.answers,'{}'::jsonb);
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
$$;
revoke all on function private.class_response_display_v1(uuid,uuid) from public,anon;
grant execute on function private.class_response_display_v1(uuid,uuid) to authenticated,service_role;
create view public.class_assignment_responses with(security_invoker=true,security_barrier=true) as
    select r.assignment_id,r.student_id,
        case when r.representation=0 then r.response else d.display_text end as response,
        r.revision,r.submitted_at,
        case when r.representation=0 then r.answers else d.answer_map end as answers,r.evaluation
    from private.class_response_records r
    left join lateral private.class_response_display_v1(case when r.representation<>0 then r.assignment_id end,r.student_id) d on true;
revoke all on public.class_assignment_responses from public,anon,authenticated;
grant select on public.class_assignment_responses to authenticated,service_role;

-- Maintenance tools can still insert, correct, or remove a full grading row.
-- Student and teacher writes go through the existing revision-checked RPCs.
alter view public.class_assignment_responses alter revision set default 1;
alter view public.class_assignment_responses alter submitted_at set default now();
grant select, insert, update, delete on private.class_response_records, public.class_assignment_responses to service_role;

create function private.write_class_response_view_v1() returns trigger
language plpgsql set search_path='' as $write$
begin
    if tg_op='DELETE' then
        delete from private.class_response_records
        where assignment_id=old.assignment_id and student_id=old.student_id;
        return old;
    end if;
    if tg_op='INSERT' then
        insert into private.class_response_records(assignment_id,student_id,response,revision,submitted_at,answers,evaluation)
        values(new.assignment_id,new.student_id,new.response,new.revision,new.submitted_at,new.answers,new.evaluation);
        return new;
    end if;
    if new.assignment_id=old.assignment_id and new.student_id=old.student_id and new.response=old.response
        and new.answers is not distinct from old.answers then
        update private.class_response_records set revision=new.revision,submitted_at=new.submitted_at,evaluation=new.evaluation
        where assignment_id=old.assignment_id and student_id=old.student_id;
    else
        if new.response is distinct from old.response then
            new.answers:=null;
            new.evaluation:=null;
        end if;
        update private.class_response_records set assignment_id=new.assignment_id,student_id=new.student_id,
            response=new.response,answers=new.answers,evaluation=new.evaluation,revision=new.revision,submitted_at=new.submitted_at,
            representation=0,writing_revision=null,archive_id=null,material_version=null,writing_order=null
        where assignment_id=old.assignment_id and student_id=old.student_id;
    end if;
    return new;
end;
$write$;
revoke all on function private.write_class_response_view_v1() from public,anon,authenticated;
create trigger write_class_response_view instead of insert or update or delete on public.class_assignment_responses
    for each row execute function private.write_class_response_view_v1();

-- Preserve v1's normal revision and permission checks for plain and structured
-- forms. Their response is reconstructed before exact retry comparison.
create function private.store_class_response_v2(p_assignment_id uuid,p_response text,p_expected_revision integer,
    normalized jsonb,grade jsonb,material uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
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
    insert into private.class_response_records as r(assignment_id,student_id,response,answers,evaluation,representation,material_version)
        values(p_assignment_id,auth.uid(),case when material is null then trim(p_response) end,normalized,grade,case when material is null then 0 else 1 end,material)
    on conflict(assignment_id,student_id) do update set response=excluded.response,answers=excluded.answers,evaluation=excluded.evaluation,
        representation=excluded.representation,material_version=excluded.material_version,writing_revision=null,archive_id=null,writing_order=null,
        revision=r.revision+case when same then 0 else 1 end,submitted_at=case when same then r.submitted_at else now() end;
    select * into strict prior from public.class_assignment_responses where assignment_id=p_assignment_id and student_id=auth.uid();
    return to_jsonb(prior);
end;
$$;
revoke all on function private.store_class_response_v2(uuid,text,integer,jsonb,jsonb,uuid) from public,anon,authenticated;
create or replace function private.save_class_response_v1(p_assignment_id uuid,p_response text,p_expected_revision integer)
returns jsonb language sql security definer set search_path=''
as $$select private.store_class_response_v2(p_assignment_id,p_response,p_expected_revision,null,null,null);$$;

-- The writers below replace the response and evaluation in one row operation.
drop trigger clear_class_response_check on private.class_response_records;
drop function private.clear_class_response_check();


CREATE OR REPLACE FUNCTION private.check_class_spark_v1(p_assignment_id uuid, p_answers jsonb, p_expected_revision integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare a public.class_assignments; v private.class_material_versions; q jsonb; value jsonb; selected integer;
 normalized jsonb:='{}'::jsonb; checks jsonb:='[]'::jsonb; question_id text; answer_text text;
 correct_count integer:=0; auto_count integer:=0; answered_count integer:=0; total integer:=0;
 answered boolean; correct boolean;
begin
 perform private.assert_assignment_work_access('assignment:'||p_assignment_id::text);
 select * into a from public.class_assignments where id=p_assignment_id;
 if a.kind<>'spark' then raise exception 'This assignment is not a Spark.'; end if;
 select * into v from private.class_material_versions where id=a.version_id;
 if v.student_content->>'checkMode'='reading_only' then raise exception 'This Spark is reading only.'; end if;
 if p_answers is null or jsonb_typeof(p_answers)<>'object' or octet_length(p_answers::text)>10000 then
 raise exception 'Enter valid Spark answers.'; end if;
 for q in select item from jsonb_array_elements(v.assessment_key->'questions') as questions(item) loop
   total:=total+1; question_id:=q->>'id'; value:=p_answers->question_id;
   if question_id is null or question_id='' then raise exception 'The published question needs a valid ID.'; end if;
   correct:=false; answered:=false;
   if q->>'type'='multiple_choice' then
     auto_count:=auto_count+1;
     if value is null or jsonb_typeof(value)<>'number' or (value::text)!~'^[0-9]+$' then raise exception 'Choose an answer for each question.'; end if;
     selected:=(value::text)::integer;
     if selected<0 or selected>=jsonb_array_length(q->'options') then raise exception 'Choose an available answer.'; end if;
     answered:=true; correct:=selected=(q->>'correctOption')::integer;
   else
     if value is null or jsonb_typeof(value)<>'string' then raise exception 'Write an answer for each question.'; end if;
     answer_text:=trim(value #>> '{}');
     if length(answer_text) not between 12 and 3000 then raise exception 'Written answers must contain between 12 and 3000 characters.'; end if;
     value:=to_jsonb(answer_text); answered:=true;
   end if;
   normalized:=normalized||jsonb_build_object(question_id,value);
   checks:=checks||jsonb_build_array(jsonb_build_object('id',question_id,'answered',answered,
       'correct',case when q->>'type'='multiple_choice' then correct else null end));
   answered_count:=answered_count+case when answered then 1 else 0 end;
   correct_count:=correct_count+case when correct then 1 else 0 end;
 end loop;
 if total=0 then raise exception 'This Spark accepts a written response instead.'; end if;
 if (select count(*) from jsonb_object_keys(p_answers))<>total then raise exception 'Answers do not match the published questions.'; end if;
 return private.store_class_response_v2(p_assignment_id,private.format_class_question_answers_v1(v.assessment_key->'questions',normalized),p_expected_revision,normalized,
        jsonb_build_object('answered',answered_count,'total',total,'correct',correct_count,'automaticTotal',auto_count,
        'needsTeacherReview',auto_count<total,'isComplete',answered_count=total and correct_count=auto_count,'results',checks),a.version_id);
end; $function$;

CREATE OR REPLACE FUNCTION private.learning_writing_v1(p_expected_user_id uuid, p_operation_id uuid, p_payload text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare request jsonb:=private.learning_request_v1(p_expected_user_id,p_operation_id,p_payload,'writing');p jsonb:=request->'payload';receipt jsonb;
 prepared private.learning_result_preparations;task private.learning_result_tasks;head private.learning_result_writing_heads;writing_id uuid; shared_operation uuid;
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
          writing_revision=excluded.writing_revision,archive_id=null,writing_order=excluded.writing_order,material_version=null,
          revision=r.revision+1,submitted_at=now() returning revision into legacy.revision;
     else
  insert into public.student_spark_responses(user_id,spark_id,answers,question_snapshot) values(p_expected_user_id,prepared.spark_id,responses,coalesce(private.learning_preparation_content_v1(prepared)->'source'->'questions','[]'))
  on conflict(user_id,spark_id) do update set answers=student_spark_responses.answers||excluded.answers,evaluation='{}';
 end if;
 response:=jsonb_build_object('status','saved','writingRevisionId',writing_id,'responses',responses,'legacyRevision',legacy.revision);
 insert into private.learning_result_receipts(user_id,operation_id,kind,request_hash,accepted_revision,response) values(p_expected_user_id,p_operation_id,'writing',request->>'requestHash',coalesce(legacy.revision,0),response);
 -- Assigned work shares its frozen body with the classroom grading view.
 if prepared.assignment_id is not null or pg_column_size(responses)>128 then shared_operation:=p_operation_id;end if;
 insert into private.learning_result_writing_revisions(id,user_id,assignment_id,context_key,spark_id,content_version,predecessor_id,responses,receipt_operation_id)
 values(writing_id,p_expected_user_id,prepared.assignment_id,prepared.context_key,prepared.spark_id,task.canonical_digest,expected,
    case when shared_operation is null then responses else '{}'::jsonb end,shared_operation);
 insert into private.learning_result_writing_heads(user_id,context_key,content_version,writing_revision_id,legacy_revision)
 values(p_expected_user_id,prepared.context_key,task.canonical_digest,writing_id,legacy.revision)
 on conflict(user_id,context_key,content_version) do update set writing_revision_id=excluded.writing_revision_id,legacy_revision=excluded.legacy_revision;
 return response;
end $function$;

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
  insert into private.class_response_records as r(assignment_id,student_id,response,answers,evaluation,representation,writing_revision)
        values(attempt.assignment_id,attempt.user_id,null,answers,evaluation,3,writing.id)
        on conflict(assignment_id,student_id) do update set response=null,answers=excluded.answers,evaluation=excluded.evaluation,representation=3,
            writing_revision=excluded.writing_revision,archive_id=null,writing_order=null,material_version=null,revision=r.revision+1,submitted_at=now()
        returning revision into legacy.revision;
  if writing.id is not null then update private.learning_result_writing_heads set legacy_revision=legacy.revision where user_id=attempt.user_id and context_key=attempt.context_key and content_version=task.canonical_digest;end if;
 else
  insert into public.student_spark_responses(user_id,spark_id,answers,evaluation,is_complete,completed_at)
  values(attempt.user_id,attempt.spark_id,coalesce(writing.responses,'{}')||answers,evaluation,completed,case when completed then now() else null end)
  on conflict(user_id,spark_id) do update set answers=excluded.answers,evaluation=excluded.evaluation,
   is_complete=student_spark_responses.is_complete or excluded.is_complete,completed_at=coalesce(student_spark_responses.completed_at,excluded.completed_at);
 end if;
end $function$;

CREATE OR REPLACE FUNCTION private.save_student_assignment_feedback_v1(p_school_id uuid, p_assignment_id uuid, p_student_id uuid, p_activity_type text, p_note text, p_review_status text, p_response_revision integer, p_expected_revision integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare existing private.student_assignment_feedback; saved private.student_assignment_feedback;
        assignment public.class_assignments; response_revision_number integer; content jsonb;
begin
 if not private.teacher_student_assignment_access(p_school_id,p_student_id,p_assignment_id) then
    raise exception 'Teacher feedback is not available for this student and assignment.' using errcode='42501';
 end if;
 if p_activity_type is null or length(p_activity_type)>80 or p_note is null or length(p_note)>4000
    or p_review_status is null or p_review_status not in ('unreviewed','reviewed','needs_revision')
    or p_expected_revision is null or p_expected_revision<0 then raise exception 'Invalid teacher feedback.'; end if;
 -- Serialize same-assignment review writes, including the first insert.
 select * into assignment from public.class_assignments where id=p_assignment_id for update;
 -- Recheck after waiting for a lock in case authority or membership changed.
 if not private.teacher_student_assignment_access(p_school_id,p_student_id,p_assignment_id) then
    raise exception 'Teacher feedback is not available for this student and assignment.' using errcode='42501';
 end if;
 select * into existing from private.student_assignment_feedback
 where assignment_id=p_assignment_id and student_id=p_student_id and activity_type=p_activity_type;
 if coalesce(existing.revision,0)<>p_expected_revision then
    raise exception 'This review changed. Load the saved note before saving again.' using errcode='40001';
 end if;
 if p_activity_type<>'' then
    select v.student_content into content from private.class_material_versions v where v.id=assignment.version_id;
    if assignment.kind<>'vocabulary' or not (
      coalesce(content#>'{activitySettings,requiredActivities}','[]'::jsonb) ? p_activity_type
      or exists(select 1 from public.student_activity_progress p where p.assignment_id=p_assignment_id and p.user_id=p_student_id and p.activity_type=p_activity_type)
      or exists(select 1 from private.student_activity_attempts t where t.assignment_id=p_assignment_id and t.user_id=p_student_id and t.activity_type=p_activity_type)
    ) then raise exception 'Activity is not part of this student assignment.'; end if;
 end if;
 if assignment.kind='spark' and p_activity_type='' then
    select revision into response_revision_number from private.class_response_records
        where assignment_id=p_assignment_id and student_id=p_student_id for update;
    if p_review_status<>'unreviewed' and response_revision_number is null then raise exception 'A submission is required before review.'; end if;
    if p_review_status<>'unreviewed' and (p_response_revision is null or p_response_revision<>response_revision_number) then
       raise exception 'The student submission changed. Reload its answers before reviewing.' using errcode='40001';
    end if;
 elsif p_review_status<>'unreviewed' then raise exception 'Reading review status is only available for reading submissions.';
 end if;
 insert into private.student_assignment_feedback(school_id,assignment_id,student_id,activity_type,note,review_status,response_revision,revision,updated_by)
 values(p_school_id,p_assignment_id,p_student_id,p_activity_type,p_note,p_review_status,
        case when p_review_status<>'unreviewed' then response_revision_number else null end,p_expected_revision+1,auth.uid())
 on conflict(assignment_id,student_id,activity_type) do update set note=excluded.note,review_status=excluded.review_status,
 response_revision=excluded.response_revision,revision=excluded.revision,updated_by=excluded.updated_by,updated_at=now()
 returning * into saved;
 insert into private.student_assignment_feedback_history(school_id,assignment_id,student_id,activity_type,revision,record)
 values(saved.school_id,saved.assignment_id,saved.student_id,saved.activity_type,saved.revision,private.student_feedback_json_v1(saved));
 return private.student_feedback_json_v1(saved);
end;
$function$;

alter function private.learning_store_prepare_receipt_v2(uuid,uuid,text,jsonb,uuid,text) rename to learning_store_lesson_receipt_v2;
create function private.learning_store_prepare_receipt_v2(owner_id uuid,operation_id uuid,request_hash text,receipt jsonb,task_id uuid,source_digest text)
returns void language plpgsql set search_path='' as $$
declare writing uuid; frozen jsonb;
begin
    writing:=(receipt#>>'{content,writing,writingRevisionId}')::uuid;
    if writing is not null then
        select private.learning_writing_answers_v1(w) into frozen from private.learning_result_writing_revisions w
         where w.id=writing and w.user_id=owner_id and w.assignment_id is not null for key share;
        if frozen is not null and jsonb_send(frozen)=jsonb_send(receipt#>'{content,writing,responses}') then
            receipt:=(receipt#-'{content,writing,responses}')||jsonb_build_object('_writingSource',operation_id);
        else writing:=null; end if;
    end if;
    perform private.learning_store_lesson_receipt_v2(owner_id,operation_id,request_hash,receipt,task_id,source_digest);
    if writing is not null then insert into private.prepare_writing_references(user_id,operation_id,writing_id) values(owner_id,operation_id,writing);end if;
end;
$$;
create function private.expand_referenced_preparation_v1(receipt jsonb) returns jsonb language plpgsql stable set search_path='' as $$
declare body jsonb;
begin
    if not receipt?'_writingSource' then return receipt;end if;
    select coalesce(archive.answers,original.response->'responses',private.learning_writing_answers_v1(w)) into strict body
    from private.prepare_writing_references p left join private.learning_result_writing_revisions w on w.id=p.writing_id
    left join private.prepared_answer_archives archive on archive.writing_id=p.archive_id and archive.user_id=p.user_id
    left join private.learning_result_receipts original on original.user_id=archive.user_id and original.operation_id=archive.receipt_operation_id
    where p.user_id=(receipt->>'ownerUserId')::uuid and p.operation_id=(receipt->>'_writingSource')::uuid;
    if body is null then raise exception 'Missing frozen writing source';end if;
    return jsonb_set(receipt-'_writingSource','{content,writing,responses}',body);
end;
$$;
create function private.detach_referenced_preparation_v1() returns trigger language plpgsql security definer set search_path='' as $$
begin
    if exists(select from auth.users where id=old.user_id)
      and (exists(select from private.prepare_writing_references where writing_id=old.id)
          or exists(select from private.class_response_records r join public.class_assignments a on a.id=r.assignment_id
                    where r.writing_revision=old.id)) then
        insert into private.prepared_answer_archives(writing_id,user_id,receipt_operation_id,answers)
            values(old.id,old.user_id,old.receipt_operation_id,case when old.receipt_operation_id is null then old.responses end);
        update private.class_response_records set archive_id=old.id,writing_revision=null where writing_revision=old.id;
        update private.prepare_writing_references set archive_id=old.id,writing_id=null where writing_id=old.id;
    end if;
    return old;
end;
$$;
create trigger preserve_retake_snapshot before delete on private.learning_result_writing_revisions
    for each row execute function private.detach_referenced_preparation_v1();

create function private.detach_archived_writing_receipt_v1() returns trigger language plpgsql security definer set search_path='' as $$
begin
    if exists(select from auth.users where id=old.user_id) then
        update private.prepared_answer_archives set answers=old.response->'responses',receipt_operation_id=null
        where user_id=old.user_id and receipt_operation_id=old.operation_id;
    end if;
    if tg_op='DELETE' then return old;end if;
    return new;
end;
$$;
create trigger preserve_archived_writing_receipt before delete or update of user_id,operation_id,kind,response
    on private.learning_result_receipts for each row when(old.kind='writing') execute function private.detach_archived_writing_receipt_v1();
create function private.collect_prepared_answer_archive_v1() returns trigger language plpgsql security definer set search_path='' as $$
begin
    if tg_op='TRUNCATE' then
        delete from private.prepared_answer_archives a
        where not exists(select from private.prepare_writing_references p where p.archive_id=a.writing_id)
          and not exists(select from private.class_response_records r where r.archive_id=a.writing_id);
        return null;
    end if;
    perform from private.prepared_answer_archives where writing_id=old.archive_id for update;
    delete from private.prepared_answer_archives a where a.writing_id=old.archive_id and not exists
        (select from private.prepare_writing_references p where p.archive_id=a.writing_id)
        and not exists(select from private.class_response_records r where r.archive_id=a.writing_id);
    return null;
end;
$$;
create trigger collect_unreferenced_archived_writing after delete on private.prepare_writing_references for each row
    when(old.archive_id is not null) execute function private.collect_prepared_answer_archive_v1();
create trigger collect_truncated_archived_writing after truncate on private.prepare_writing_references
    for each statement execute function private.collect_prepared_answer_archive_v1();
revoke all on function private.detach_archived_writing_receipt_v1(),private.collect_prepared_answer_archive_v1() from public,anon,authenticated;

create trigger collect_replaced_class_writing_archive after delete or update of archive_id on private.class_response_records
    for each row when(old.archive_id is not null) execute function private.collect_prepared_answer_archive_v1();
create trigger collect_truncated_class_writing_archive after truncate on private.class_response_records
    for each statement execute function private.collect_prepared_answer_archive_v1();

CREATE OR REPLACE FUNCTION private.learning_expand_prepare_receipt_v1(receipt jsonb, lesson_key bytea)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
declare common jsonb;
begin
    if receipt->>'_receiptFormat' is distinct from 'prepare-shared-v1' then return private.expand_referenced_preparation_v1(receipt); end if;
    select s.content into strict common from private.learning_lesson_snapshots s where s.key=lesson_key;
    return private.expand_referenced_preparation_v1(jsonb_set(receipt,'{content}',(receipt->'content')||common));
end;
$function$;

revoke all on function private.learning_store_prepare_receipt_v2(uuid,uuid,text,jsonb,uuid,text),
    private.expand_referenced_preparation_v1(jsonb),private.detach_referenced_preparation_v1() from public,anon,authenticated;

-- An immutable record can switch storage only if both sources resolve to
-- exactly the same owner-scoped answer bytes, including JSON number spelling.
create or replace function private.learning_preserve_writing_revision_v1()
returns trigger language plpgsql set search_path='' as $guard$
begin
    if (to_jsonb(new)-'responses'-'receipt_operation_id')=(to_jsonb(old)-'responses'-'receipt_operation_id') then
        if old.receipt_operation_id is not null and new.receipt_operation_id is null
            and jsonb_send(new.responses)=jsonb_send(private.learning_writing_answers_v1(old)) then return new; end if;
        if old.receipt_operation_id is null and new.receipt_operation_id is not null and new.responses='{}'
            and exists(select from private.learning_result_receipts r where r.user_id=old.user_id
                and r.operation_id=new.receipt_operation_id and r.kind='writing'
                and r.response->>'writingRevisionId'=old.id::text
                and jsonb_send(r.response->'responses')=jsonb_send(old.responses))
            then return new; end if;
    end if;
    raise exception 'IMMUTABLE_LEARNING_RECORD';
end;
$guard$;

create function private.preserve_prepared_answers_v1() returns trigger
language plpgsql set search_path='' as $guard$
begin
    if not (old.response?'_writingSource') and old.response#>>'{content,writing,writingRevisionId}' is not null
        and (to_jsonb(new)-'response')=(to_jsonb(old)-'response')
        and new.response=(old.response#-'{content,writing,responses}')||jsonb_build_object('_writingSource',old.operation_id)
        and jsonb_send(private.expand_referenced_preparation_v1(new.response))=jsonb_send(old.response)
        then return new; end if;
    raise exception 'IMMUTABLE_LEARNING_RECORD';
end;
$guard$;
revoke all on function private.preserve_prepared_answers_v1() from public,anon,authenticated;
drop trigger learning_prepare_receipt_immutable on private.learning_result_receipts;
create trigger learning_prepare_receipt_immutable before update on private.learning_result_receipts
    for each row when (old.kind='prepare' and old.response->>'_receiptFormat' in ('prepare-content-v1','prepare-shared-v1'))
    execute function private.preserve_prepared_answers_v1();

select cron.schedule('sparks-daily-class-writing-cleanup','47 7 * * *',
    $$vacuum (analyze, skip_locked) private.class_response_records,
        private.prepare_writing_references, private.prepared_answer_archives$$);
notify pgrst,'reload schema';
commit;
