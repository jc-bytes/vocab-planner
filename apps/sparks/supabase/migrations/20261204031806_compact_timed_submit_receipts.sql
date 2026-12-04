begin;
set local lock_timeout = '3s';
lock table private.learning_result_attempts, private.learning_result_results in share row exclusive mode;

alter table private.learning_result_receipts add column submit_storage_version smallint;

create function private.learning_submit_receipt_attempt_v1(document jsonb)
returns uuid language sql immutable strict set search_path='' as $f$
    select case when document#>>'{result,attemptId}' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        then (document#>>'{result,attemptId}')::uuid end;
$f$;

create function private.learning_submit_frozen_fields_v1(task uuid, score private.learning_result_results)
returns jsonb language sql immutable strict set search_path='' as $f$
    select jsonb_build_object(
        'taskId',task,'points',score.points,'stars',score.stars,'passed',score.passed,
        'recordedMilliseconds',score.recorded_milliseconds,'longestCombo',score.longest_combo,
        'weighted',jsonb_build_object('numerator',score.weighted_numerator::text,'denominator',score.weighted_denominator::text),
        'speed',jsonb_build_object('numerator',score.speed_numerator::text,'denominator',score.speed_denominator::text));
$f$;

create function private.learning_restore_submit_fields_v1(document jsonb, frozen_fields jsonb)
returns jsonb language sql immutable strict set search_path='' as $f$
    select jsonb_set(document,'{result}',(document->'result')||frozen_fields);
$f$;

create function private.learning_pack_submit_reply_v1(document jsonb, frozen_fields jsonb)
returns jsonb language sql immutable strict set search_path='' as $f$
    select case when jsonb_send(private.learning_restore_submit_fields_v1(compact,frozen_fields))=jsonb_send(document)
        then compact end
    from (select jsonb_set(document,'{result}',(document->'result')-
        array['taskId','points','stars','passed','recordedMilliseconds','longestCombo','weighted','speed']) as compact) stripped;
$f$;

alter table private.learning_result_receipts add constraint learning_submit_receipt_storage_shape
    check (submit_storage_version is null or (
        submit_storage_version=1 and kind='submit'
        and private.learning_submit_receipt_attempt_v1(response) is not null
        and not ((response->'result') ?| array[
            'taskId','points','stars','passed','recordedMilliseconds','longestCombo','weighted','speed'
        ])
    ));

-- Writers still return their complete in-memory response. Compact only the
-- stored receipt and lock both source rows until the insert commits.
create function private.learning_pack_timed_submit_receipt_v1()
returns trigger language plpgsql security definer set search_path='' as $f$
declare target_attempt uuid; task_id uuid; frozen_fields jsonb; compact jsonb;
begin
    if new.submit_storage_version is not null then
        raise exception 'Submit receipt storage format is managed by the database';
    end if;
    target_attempt:=private.learning_submit_receipt_attempt_v1(new.response);
    if target_attempt is null then return new; end if;
    select a.task_id into task_id from private.learning_result_attempts a
    where a.id=target_attempt and a.user_id=new.user_id and a.activity_type='reading-check'
    for key share;
    if not found then return new; end if;
    select private.learning_submit_frozen_fields_v1(task_id,f) into frozen_fields
    from private.learning_result_results f
    where f.attempt_id=target_attempt and f.full_task_finished_at is not null
    for key share;
    compact:=private.learning_pack_submit_reply_v1(new.response,frozen_fields);
    if compact is not null then
        new.response:=compact;
        new.submit_storage_version:=1;
    end if;
    return new;
end;
$f$;
create trigger learning_pack_timed_submit_receipt before insert on private.learning_result_receipts
    for each row when(new.kind='submit') execute function private.learning_pack_timed_submit_receipt_v1();

-- Resolve a compact receipt while the reader still has the snapshot in which
-- it read the stored version. A retirement either leaves both records visible
-- to that snapshot or supplies an already expanded receipt.
create function private.learning_expand_submit_reply_v1(owner_id uuid, document jsonb, format_version smallint)
returns jsonb language plpgsql stable set search_path='' as $f$
declare expanded jsonb;
begin
    if format_version is null then return document; end if;
    select private.learning_restore_submit_fields_v1(document,private.learning_submit_frozen_fields_v1(a.task_id,f))
    into expanded
    from private.learning_result_attempts a join private.learning_result_results f on f.attempt_id=a.id
    where a.id=private.learning_submit_receipt_attempt_v1(document) and a.user_id=owner_id;
    if expanded is null then raise exception 'Missing frozen timed submission result'; end if;
    return expanded;
end;
$f$;

create function private.learning_confirmed_submit_result_v1(owner_id uuid, attempt_id uuid)
returns jsonb language sql stable strict set search_path='' as $f$
    select private.learning_expand_submit_reply_v1(r.user_id,r.response,r.submit_storage_version)->'result'
    from private.learning_result_receipts r
    where r.user_id=owner_id and r.kind='submit' and r.response#>>'{result,attemptId}'=attempt_id::text
    order by r.committed_at,r.operation_id limit 1;
$f$;

create or replace function private.learning_receipt_v1(owner_id uuid, operation_id uuid, operation_kind text, request_hash text)
returns jsonb language plpgsql set search_path='' as $read$
declare saved record;
begin
    select r.kind,r.request_hash,r.response,r.lesson_key,r.writing_answer_id,r.accepted_revision,b.answers,
        case when r.submit_storage_version is not null and r.kind=operation_kind
            and r.request_hash=learning_receipt_v1.request_hash then
            private.learning_expand_submit_reply_v1(r.user_id,r.response,r.submit_storage_version) end as expanded_submit
    into saved from private.learning_result_receipts r left join private.submitted_timed_answers b
      on b.user_id=r.user_id and b.id=r.writing_answer_id
    where r.user_id=owner_id and r.operation_id=learning_receipt_v1.operation_id;
    if not found then return null; end if;
    if saved.kind<>operation_kind or saved.request_hash<>learning_receipt_v1.request_hash then raise exception 'OPERATION_CONFLICT'; end if;
    if saved.expanded_submit is not null then return saved.expanded_submit; end if;
    if saved.writing_answer_id is not null then
        if saved.answers is null then raise exception 'Missing submitted timed answer'; end if;
        return private.expand_timed_writing_reply_v1(saved.response,saved.accepted_revision,saved.answers);
    end if;
    if saved.kind='prepare' and saved.response->>'_receiptFormat' in ('prepare-content-v1','prepare-shared-v1') then
        return private.learning_prepare_response_v1(private.learning_expand_prepare_receipt_v1(saved.response,saved.lesson_key));
    end if;
    return saved.response;
end;
$read$;

-- These two routines read the original submit result without going through
-- the operation retry lookup. Keep their guards and response shape intact.
do $readers$
declare target regprocedure; before_text text; after_text text; definition text;
begin
    target:='private.learning_submit_v1(uuid,uuid,text)'::regprocedure;
    definition:=pg_get_functiondef(target);
    before_text:=$old$select r.response->'result' into result from private.learning_result_receipts r where r.user_id=p_expected_user_id and r.kind='submit' and r.response->'result'->>'attemptId'=attempt.id::text order by r.committed_at,r.operation_id limit 1;$old$;
    after_text:='result:=private.learning_confirmed_submit_result_v1(p_expected_user_id,attempt.id);';
    if cardinality(string_to_array(definition,before_text))<>2 then raise exception 'Unexpected submit reader'; end if;
    execute replace(definition,before_text,after_text);

    target:='private.learning_read_v1(uuid,text,uuid)'::regprocedure;
    definition:=pg_get_functiondef(target);
    before_text:=$old$(select r.response->'result' from private.learning_result_receipts r where r.user_id=attempt.user_id and r.kind='submit' and r.response->'result'->>'attemptId'=attempt.id::text order by r.committed_at,r.operation_id limit 1)$old$;
    after_text:='private.learning_confirmed_submit_result_v1(attempt.user_id,attempt.id)';
    if cardinality(string_to_array(definition,before_text))<>2 then raise exception 'Unexpected recovery reader'; end if;
    execute replace(definition,before_text,after_text);
end;
$readers$;

-- Retention may remove either source independently. Restore the exact inline
-- reply before that happens, including before cascades remove a score.
create function private.learning_preserve_submit_receipts_v1()
returns trigger language plpgsql security definer set search_path='' as $f$
declare a private.learning_result_attempts; f private.learning_result_results;
begin
    if tg_op='TRUNCATE' then
        update private.learning_result_receipts r set
            response=private.learning_restore_submit_fields_v1(r.response,private.learning_submit_frozen_fields_v1(src.task_id,score)),
            submit_storage_version=null
        from private.learning_result_attempts src join private.learning_result_results score on score.attempt_id=src.id
        where r.submit_storage_version=1 and r.user_id=src.user_id
          and private.learning_submit_receipt_attempt_v1(r.response)=src.id;
        return null;
    end if;

    if tg_table_name='learning_result_attempts' then
        a:=old;
        select * into f from private.learning_result_results where attempt_id=a.id;
    else
        f:=old;
        select * into a from private.learning_result_attempts where id=f.attempt_id;
    end if;
    if a.id is not null and f.attempt_id is not null and a.activity_type='reading-check' then
        update private.learning_result_receipts r set
            response=private.learning_restore_submit_fields_v1(r.response,private.learning_submit_frozen_fields_v1(a.task_id,f)),
            submit_storage_version=null
        where r.user_id=a.user_id and r.submit_storage_version=1
          and private.learning_submit_receipt_attempt_v1(r.response)=a.id;
    end if;
    return old;
end;
$f$;

create trigger keep_learning_submit_receipts before delete on private.learning_result_results
    for each row execute function private.learning_preserve_submit_receipts_v1();
create trigger keep_learning_submit_receipts before delete on private.learning_result_attempts
    for each row execute function private.learning_preserve_submit_receipts_v1();
create trigger keep_learning_submit_receipts_truncate before truncate on private.learning_result_results
    for each statement execute function private.learning_preserve_submit_receipts_v1();
create trigger keep_learning_submit_receipts_truncate before truncate on private.learning_result_attempts
    for each statement execute function private.learning_preserve_submit_receipts_v1();

revoke all on function private.learning_submit_receipt_attempt_v1(jsonb),
    private.learning_submit_frozen_fields_v1(uuid,private.learning_result_results),
    private.learning_restore_submit_fields_v1(jsonb,jsonb),
    private.learning_pack_submit_reply_v1(jsonb,jsonb),
    private.learning_pack_timed_submit_receipt_v1(),
    private.learning_expand_submit_reply_v1(uuid,jsonb,smallint),
    private.learning_confirmed_submit_result_v1(uuid,uuid),
    private.learning_preserve_submit_receipts_v1()
from public, anon, authenticated;

-- Retain legacy or unusual receipts inline unless this exact response can be
-- reproduced from the same student's frozen result.
with packed as materialized (
    select r.user_id,r.operation_id,
        private.learning_pack_submit_reply_v1(r.response,private.learning_submit_frozen_fields_v1(a.task_id,f)) as compact
    from private.learning_result_receipts r
    join private.learning_result_attempts a on a.id=private.learning_submit_receipt_attempt_v1(r.response) and a.user_id=r.user_id
    join private.learning_result_results f on f.attempt_id=a.id
    where r.kind='submit' and a.activity_type='reading-check' and f.full_task_finished_at is not null
)
update private.learning_result_receipts r
set response=packed.compact,submit_storage_version=1
from packed
where r.user_id=packed.user_id and r.operation_id=packed.operation_id and packed.compact is not null;

commit;
