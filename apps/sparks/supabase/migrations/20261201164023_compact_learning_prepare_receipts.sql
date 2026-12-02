begin;

-- The first response and every replay use the same frozen content. The original
-- wire fields are required by cached clients and stay present in the RPC result.
create function private.learning_prepare_response_v1(stored jsonb)
returns jsonb language sql immutable set search_path = '' as $response$
    select (stored - '_receiptFormat') || jsonb_build_object(
        'status','prepared',
        'task',stored #> '{content,task}',
        'passingTarget',stored #> '{content,target}',
        'startContext',stored #> '{content,startContext}',
        'writing',stored #> '{content,writing}'
    );
$response$;
revoke all on function private.learning_prepare_response_v1(jsonb) from public, anon, authenticated;

create or replace function private.learning_receipt_v1(owner_id uuid,operation_id uuid,operation_kind text,request_hash text)
returns jsonb language plpgsql set search_path = '' as $receipt$
declare
    receipt private.learning_result_receipts;
begin
    select * into receipt from private.learning_result_receipts r
    where r.user_id = owner_id and r.operation_id = learning_receipt_v1.operation_id;
    if receipt.operation_id is null then return null; end if;
    if receipt.kind <> operation_kind or receipt.request_hash <> learning_receipt_v1.request_hash then
        raise exception 'OPERATION_CONFLICT';
    end if;
    if receipt.kind = 'prepare' and receipt.response->>'_receiptFormat' = 'prepare-content-v1' then
        return private.learning_prepare_response_v1(receipt.response);
    end if;
    return receipt.response;
end;
$receipt$;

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
 insert into private.learning_result_preparations(user_id,task_id,assignment_id,context_key,unit_key,vocabulary_id,spark_id,target,target_source,manifest_hash,start_context,package)
 values(p_expected_user_id,task.id,(source->>'assignmentId')::uuid,source->>'contextKey',source->>'contextKey',source->>'vocabularyId',source->>'sparkId',target,target_source,manifest,start_context,content) returning * into prepared;
 -- Keep a self-contained snapshot even if its assignment is later removed.
 response:=jsonb_build_object('_receiptFormat','prepare-content-v1','preparationId',prepared.id,
  'ownerUserId',p_expected_user_id,'content',content,'manifestHash',manifest);
 insert into private.learning_result_receipts(user_id,operation_id,kind,request_hash,accepted_revision,response) values(p_expected_user_id,p_operation_id,'prepare',request->>'requestHash',0,response);
 return private.learning_prepare_response_v1(response);
end $f$;

commit;
