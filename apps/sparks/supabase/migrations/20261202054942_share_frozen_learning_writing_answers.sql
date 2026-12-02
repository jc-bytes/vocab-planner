begin;
set local lock_timeout = '2s';

alter table private.learning_result_writing_revisions
    add column receipt_operation_id uuid,
    add constraint learning_writing_receipt_fk foreign key (user_id,receipt_operation_id)
        references private.learning_result_receipts(user_id,operation_id),
    add constraint learning_writing_one_answer_body check (receipt_operation_id is null or responses='{}'::jsonb);
create unique index learning_writing_receipt_idx on private.learning_result_writing_revisions(user_id,receipt_operation_id)
    where receipt_operation_id is not null;

create function private.learning_writing_answers_v1(revision private.learning_result_writing_revisions)
returns jsonb language plpgsql stable set search_path = '' as $answers$
declare
    answers jsonb;
begin
    if revision.receipt_operation_id is null then return revision.responses; end if;
    -- The caller may have loaded the revision just before its receipt was
    -- detached. Read the current representation and its body in one snapshot.
    select case when w.receipt_operation_id is null then w.responses else r.response->'responses' end
    into strict answers from private.learning_result_writing_revisions w
    left join private.learning_result_receipts r on r.user_id=w.user_id and r.operation_id=w.receipt_operation_id
        and r.kind='writing' and r.response->>'writingRevisionId'=w.id::text
    where w.id=revision.id and w.user_id=revision.user_id;
    if jsonb_typeof(answers) is distinct from 'object' then raise exception 'Missing frozen writing answers'; end if;
    return answers;
end;
$answers$;

-- A revision is still immutable. Its sole permitted storage change is detaching
-- the exact original answer before somebody independently removes its receipt.
create function private.learning_preserve_writing_revision_v1()
returns trigger language plpgsql set search_path = '' as $guard$
begin
    if old.receipt_operation_id is not null and new.receipt_operation_id is null
        and (to_jsonb(new)-'responses'-'receipt_operation_id')=(to_jsonb(old)-'responses'-'receipt_operation_id')
        and new.responses=private.learning_writing_answers_v1(old)
    then return new; end if;
    raise exception 'IMMUTABLE_LEARNING_RECORD';
end;
$guard$;
drop trigger learning_writing_immutable on private.learning_result_writing_revisions;
create trigger learning_writing_immutable before update on private.learning_result_writing_revisions
    for each row execute function private.learning_preserve_writing_revision_v1();

create function private.learning_detach_writing_answers_v1()
returns trigger language plpgsql security definer set search_path = '' as $detach$
begin
    -- Account removal already cascades to revisions and receipts. A separate
    -- receipt change must leave the historical revision readable on its own.
    if exists(select 1 from auth.users where id=old.user_id) then
        update private.learning_result_writing_revisions
        set responses=old.response->'responses', receipt_operation_id=null
        where user_id=old.user_id and receipt_operation_id=old.operation_id;
    end if;
    if tg_op='DELETE' then return old; end if;
    return new;
end;
$detach$;
create trigger learning_detach_writing_answers before delete or update of user_id,operation_id,kind,response
    on private.learning_result_receipts for each row when (old.kind='writing')
    execute function private.learning_detach_writing_answers_v1();

revoke all on function private.learning_writing_answers_v1(private.learning_result_writing_revisions),
    private.learning_preserve_writing_revision_v1(), private.learning_detach_writing_answers_v1()
    from public,anon,authenticated;

-- Hydrate one original answer when preparing a retry, checking the referenced
-- writing on submit, or reading the latest writing on a replacement device.
-- The submission passes its hydrated revision to the existing grading projection.
do $readers$
declare
    patch record;
    definition text;
begin
    for patch in select * from (values
        ('private.learning_prepare_v1(uuid,uuid,text)'::regprocedure,
         'coalesce(writing.responses,prior_writing)', 'coalesce(private.learning_writing_answers_v1(writing),prior_writing)'),
        ('private.learning_submit_v1(uuid,uuid,text)'::regprocedure,
         $old$if writing.id is null then raise exception 'WRITING_REVISION_REQUIRED';end if;$old$,
         $new$if writing.id is null then raise exception 'WRITING_REVISION_REQUIRED';end if;
  writing.responses:=private.learning_writing_answers_v1(writing);$new$),
        ('private.learning_student_read_v1(uuid,text)'::regprocedure,
         $old$'responses',w.responses,$old$, $new$'responses',private.learning_writing_answers_v1(w),$new$)
    ) patches(routine,original,replacement)
    loop
        definition:=pg_get_functiondef(patch.routine);
        if cardinality(string_to_array(definition,patch.original))<>2 then
            raise exception 'Expected one writing reader in %',patch.routine;
        end if;
        execute replace(definition,patch.original,patch.replacement);
    end loop;
end;
$readers$;

create or replace function private.learning_writing_v1(p_expected_user_id uuid,p_operation_id uuid,p_payload text) returns jsonb
language plpgsql security definer set search_path='' as $f$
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
  select * into legacy from public.class_assignment_responses where assignment_id=prepared.assignment_id and student_id=p_expected_user_id for update;
  if jsonb_typeof(p->'expectedLegacyRevision') is distinct from 'number' or coalesce(legacy.revision,0) is distinct from (p->>'expectedLegacyRevision')::integer then raise exception 'WRITING_CONFLICT';end if;
 end if;
 if exists(select 1 from private.learning_result_writing_revisions where id=(p->>'writingRevisionId')::uuid) then raise exception 'WRITING_CONFLICT';end if;
 writing_id:=(p->>'writingRevisionId')::uuid;
 -- A writing save cannot mark a check passed or invent an automatic score.
 if prepared.assignment_id is not null then
  insert into public.class_assignment_responses(assignment_id,student_id,response,answers,evaluation)
  values(prepared.assignment_id,p_expected_user_id,coalesce(nullif(response_text,''),'Reading answers pending'),responses,null)
  on conflict(assignment_id,student_id) do update set response=excluded.response,revision=class_assignment_responses.revision+1,submitted_at=now()
  returning * into legacy;
  -- A changed free-text response clears its old automatic check in a BEFORE
  -- trigger. Refill those answers; a new row already stores the same values.
  merged_answers:=coalesce(legacy.answers,'{}'::jsonb)||responses;
  if legacy.answers is distinct from merged_answers or legacy.evaluation is not null then
   update public.class_assignment_responses set answers=merged_answers,evaluation=null
   where assignment_id=prepared.assignment_id and student_id=p_expected_user_id;
  end if;
 else
  insert into public.student_spark_responses(user_id,spark_id,answers,question_snapshot) values(p_expected_user_id,prepared.spark_id,responses,coalesce(private.learning_preparation_content_v1(prepared)->'source'->'questions','[]'))
  on conflict(user_id,spark_id) do update set answers=student_spark_responses.answers||excluded.answers,evaluation='{}';
 end if;
 response:=jsonb_build_object('status','saved','writingRevisionId',writing_id,'responses',responses,'legacyRevision',legacy.revision);
 insert into private.learning_result_receipts(user_id,operation_id,kind,request_hash,accepted_revision,response) values(p_expected_user_id,p_operation_id,'writing',request->>'requestHash',coalesce(legacy.revision,0),response);
 -- A tiny answer can cost less inline than an owner-bound pointer plus an index entry.
 if pg_column_size(responses)>128 then shared_operation:=p_operation_id;end if;
 insert into private.learning_result_writing_revisions(id,user_id,assignment_id,context_key,spark_id,content_version,predecessor_id,responses,receipt_operation_id)
 values(writing_id,p_expected_user_id,prepared.assignment_id,prepared.context_key,prepared.spark_id,task.canonical_digest,expected,
    case when shared_operation is null then responses else '{}'::jsonb end,shared_operation);
 insert into private.learning_result_writing_heads(user_id,context_key,content_version,writing_revision_id,legacy_revision)
 values(p_expected_user_id,prepared.context_key,task.canonical_digest,writing_id,legacy.revision)
 on conflict(user_id,context_key,content_version) do update set writing_revision_id=excluded.writing_revision_id,legacy_revision=excluded.legacy_revision;
 return response;
end $f$;

commit;
