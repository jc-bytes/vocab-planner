begin;
set local lock_timeout = '2s';

-- Inline packages remain the source for older rows. New preparations and their
-- self-contained replay receipts are inserted together in the same transaction.
alter table private.learning_result_preparations
    add column receipt_operation_id uuid,
    add constraint learning_preparation_receipt_fk foreign key (user_id,receipt_operation_id)
        references private.learning_result_receipts(user_id,operation_id),
    add constraint learning_preparation_one_package check (receipt_operation_id is null or package = '{}'::jsonb);
create index learning_preparation_receipt_idx on private.learning_result_preparations(user_id,receipt_operation_id)
    where receipt_operation_id is not null;

-- The receipt outlives an assignment deletion and retains the original package.
-- Normal account deletion cascades to both the preparation and its receipt.
create trigger learning_prepare_receipt_immutable before update on private.learning_result_receipts
    for each row when (old.kind = 'prepare' and old.response->>'_receiptFormat' = 'prepare-content-v1')
    execute function private.learning_immutable_row_v1();

create function private.learning_preparation_content_v1(prepared private.learning_result_preparations)
returns jsonb language plpgsql stable set search_path = '' as $content$
declare
    content jsonb;
begin
    if prepared.receipt_operation_id is null then return prepared.package; end if;
    select r.response->'content' into strict content from private.learning_result_receipts r
    where r.user_id = prepared.user_id and r.operation_id = prepared.receipt_operation_id
        and r.kind = 'prepare' and r.response->>'_receiptFormat' = 'prepare-content-v1'
        and r.response->>'preparationId' = prepared.id::text
        and r.response->>'manifestHash' = prepared.manifest_hash;
    if jsonb_typeof(content) is distinct from 'object' then raise exception 'Missing frozen preparation content'; end if;
    return content;
end;
$content$;
revoke all on function private.learning_preparation_content_v1(private.learning_result_preparations) from public,anon,authenticated;

create or replace function private.learning_prepare_v1(p_expected_user_id uuid,p_operation_id uuid,p_payload text) returns jsonb
language plpgsql security definer set search_path='' as $f$
declare request jsonb:=private.learning_request_v1(p_expected_user_id,p_operation_id,p_payload,'prepare');p jsonb:=request->'payload';receipt jsonb;
 source jsonb;task private.learning_result_tasks;setting private.learning_results_settings;target_override private.learning_result_target_overrides;support private.learning_result_support;
 prepared private.learning_result_preparations;writing_head private.learning_result_writing_heads;writing private.learning_result_writing_revisions;legacy_revision integer;legacy_answers jsonb;prior_writing jsonb:='{}'::jsonb;question jsonb;writing_snapshot jsonb;target integer:=80;target_source jsonb:=jsonb_build_object('kind','default','target',80);start_context jsonb;content jsonb;manifest text;response jsonb;
begin
 perform private.learning_keys_v1(p,array['contractVersion','source','grade','activity','expectedTaskId']);
 perform pg_advisory_xact_lock(hashtextextended(p_expected_user_id::text||':'||p_operation_id::text,0));
 receipt:=private.learning_receipt_v1(p_expected_user_id,p_operation_id,'prepare',request->>'requestHash');if receipt is not null then return receipt;end if;
 source:=private.learning_source_v1(p->'source',(p->>'grade')::integer,false);
 if source->>'vocabularyId' is not null then perform private.assert_student_activity_access(p_expected_user_id,source->>'contextKey',source->>'vocabularyId',p->>'activity');end if;
 select * into setting from private.learning_results_settings s where s.school_id=(source->>'schoolId')::uuid and s.grade=(source->>'grade')::integer and s.content_set_id=source->>'contentSetId' and s.activity_type=p->>'activity' and s.enabled for share;
 if setting.published_task_id is null then return jsonb_build_object('status','unavailable','code','TASK_NOT_PUBLISHED');end if;
 if p->>'expectedTaskId' is not null and (p->>'expectedTaskId')::uuid<>setting.published_task_id then raise exception 'TASK_CHANGED';end if;
 select * into task from private.learning_result_tasks t where t.id=setting.published_task_id;
 if setting.source_digest is distinct from source->>'sourceDigest' then return jsonb_build_object('status','unavailable','code','TASK_NOT_PUBLISHED');end if;
 select * into target_override from private.learning_result_target_overrides o where o.user_id=p_expected_user_id and o.context_key=source->>'contextKey' and o.activity_type=task.activity_type;
 if target_override.target is not null then target:=target_override.target;target_source:=jsonb_build_object('kind','individual','revision',target_override.revision,'target',target);end if;
 select * into support from private.learning_result_support s where s.user_id=p_expected_user_id and s.context_key=source->>'contextKey' and s.activity_type=task.activity_type;
 start_context:=jsonb_build_object('passEventId',support.pass_event_id,'supportRevision',coalesce(support.revision,0));
 select * into writing_head from private.learning_result_writing_heads h where h.user_id=p_expected_user_id and h.context_key=source->>'contextKey' and h.content_version=task.canonical_digest;
 select * into writing from private.learning_result_writing_revisions where id=writing_head.writing_revision_id;
 if source->>'assignmentId' is not null then select r.revision,r.answers into legacy_revision,legacy_answers from public.class_assignment_responses r where r.assignment_id=(source->>'assignmentId')::uuid and r.student_id=p_expected_user_id;
 else select r.answers into legacy_answers from public.student_spark_responses r where r.spark_id=source->>'sparkId' and r.user_id=p_expected_user_id;end if;
 if writing.id is null then for question in select jsonb_array_elements(coalesce(task.task->'writingQuestions','[]')) loop
  if jsonb_typeof(legacy_answers->(question->>'id'))='string' then prior_writing:=prior_writing||jsonb_build_object(question->>'id',legacy_answers->(question->>'id'));end if;
 end loop;end if;
 writing_snapshot:=jsonb_build_object('writingRevisionId',writing.id,'responses',coalesce(writing.responses,prior_writing),'legacyRevision',coalesce(legacy_revision,0));
 content:=jsonb_build_object('task',task.task,'source',source->'content','contextKey',source->>'contextKey','target',target,'targetSource',target_source,'startContext',start_context,'writing',writing_snapshot);
 manifest:=private.learning_sha256_v1(convert_to(private.learning_json_canonical_v1(content::json),'UTF8'));
 prepared.id:=gen_random_uuid();
 response:=jsonb_build_object('_receiptFormat','prepare-content-v1','preparationId',prepared.id,
  'ownerUserId',p_expected_user_id,'content',content,'manifestHash',manifest);
 insert into private.learning_result_receipts(user_id,operation_id,kind,request_hash,accepted_revision,response)
 values(p_expected_user_id,p_operation_id,'prepare',request->>'requestHash',0,response);
 insert into private.learning_result_preparations(id,user_id,task_id,assignment_id,context_key,unit_key,vocabulary_id,spark_id,
  target,target_source,manifest_hash,start_context,receipt_operation_id)
 values(prepared.id,p_expected_user_id,task.id,(source->>'assignmentId')::uuid,source->>'contextKey',source->>'contextKey',
  source->>'vocabularyId',source->>'sparkId',target,target_source,manifest,start_context,p_operation_id);
 return private.learning_prepare_response_v1(response);
end $f$;
-- Standalone writing keeps the original question snapshot, including for
-- preparations issued before package deduplication.
do $writing$
declare
    definition text := pg_get_functiondef('private.learning_writing_v1(uuid,uuid,text)'::regprocedure);
    original text := $old$prepared.package->'source'->'questions'$old$;
begin
    if cardinality(string_to_array(definition,original)) <> 2 then raise exception 'Expected one writing question snapshot'; end if;
    execute replace(definition,original,$new$private.learning_preparation_content_v1(prepared)->'source'->'questions'$new$);
end;
$writing$;

create or replace function private.learning_student_read_v1(p_expected_user_id uuid,p_payload text) returns jsonb
language plpgsql stable security definer set search_path='' as $f$
begin
 if p_payload is null or octet_length(p_payload)>16384 then raise exception 'INVALID_REQUEST';end if;
 if p_payload::jsonb->>'mode'='history' then return private.learning_history_v1(p_expected_user_id,p_payload);end if;
 if p_payload::jsonb->>'mode'='recovery' then
  perform private.learning_keys_v1(p_payload::jsonb,array['mode','attemptId']);
  -- The normal reader performs owner and current-context checks before exposing a saved package.
  return private.learning_read_v1(p_expected_user_id,(p_payload::jsonb-'mode')::text)||(
   select jsonb_build_object('recovery',jsonb_build_object('seed',a.seed,'kind',a.kind,'variantId',a.variant_id,'predecessorAttemptId',a.predecessor_id,
    'preparationId',p.id,'grade',t.grade,'source',case when p.assignment_id is not null then jsonb_build_object('kind','assignment','id',p.assignment_id) else jsonb_build_object('kind','spark','id',p.spark_id) end,'passingTarget',p.target,'startContext',p.start_context,'content',frozen.content,'manifestHash',p.manifest_hash,
    'task',t.task,'ownerUserId',a.user_id,'writing',coalesce((select jsonb_build_object('writingRevisionId',w.id,'responses',w.responses,'legacyRevision',coalesce(h.legacy_revision,0))
      from private.learning_result_writing_heads h join private.learning_result_writing_revisions w on w.id=h.writing_revision_id where h.user_id=a.user_id and h.context_key=a.context_key and h.content_version=t.canonical_digest),frozen.content->'writing')))
   from private.learning_result_attempts a join private.learning_result_tasks t on t.id=a.task_id join private.learning_result_preparations p on p.id=a.preparation_id
   cross join lateral private.learning_preparation_content_v1(p) as frozen(content)
   where a.id=(p_payload::jsonb->>'attemptId')::uuid and a.user_id=p_expected_user_id);
 end if;
 return private.learning_read_v1(p_expected_user_id,p_payload);
end $f$;

commit;
