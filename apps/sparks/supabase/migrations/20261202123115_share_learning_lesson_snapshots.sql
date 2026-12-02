begin;
set local lock_timeout = '2s';

-- Only the published task and its student-visible source are shared. Receipt
-- ownership and the lifetime of the assignment, source and task are independent.
create table private.learning_lesson_snapshots (
    key bytea primary key,
    content jsonb not null check (jsonb_typeof(content)='object' and content ?& array['task','source']
        and content-'task'-'source'='{}'::jsonb)
);
alter table private.learning_lesson_snapshots enable row level security;
revoke all on private.learning_lesson_snapshots from public,anon,authenticated;
create trigger learning_lesson_immutable before update on private.learning_lesson_snapshots
    for each row execute function private.learning_immutable_row_v1();

alter table private.learning_result_receipts
    add column lesson_key bytea references private.learning_lesson_snapshots(key);
-- No historical row can have the new key. Enforce the representation for all
-- future writes without scanning old receipts under the migration lock.
alter table private.learning_result_receipts add constraint learning_prepare_lesson_format check (
    (lesson_key is not null) = (kind='prepare' and response->>'_receiptFormat' is not distinct from 'prepare-shared-v1')
    and (lesson_key is null or (jsonb_typeof(response->'content') is not distinct from 'object'
        and not ((response->'content') ?| array['source','task'])))
) not valid;
create index learning_receipt_lesson_idx on private.learning_result_receipts(lesson_key) where lesson_key is not null;

-- The published task ID and the existing school-scoped source digest identify
-- the candidate. Compare the actual content before allowing any reuse.
create function private.learning_store_prepare_receipt_v2(owner_id uuid, operation_id uuid, request_hash text,
    receipt jsonb, task_id uuid, source_digest text)
returns void language plpgsql set search_path='' as $store$
declare
    common jsonb:=jsonb_build_object('source',receipt#>'{content,source}','task',receipt#>'{content,task}');
    candidate bytea;
    existing jsonb;
begin
    if pg_column_size(common)>512 then
        candidate:=sha256(uuid_send(task_id)||decode(source_digest,'hex'));
        loop
            select s.content into existing from private.learning_lesson_snapshots s where s.key=candidate for key share;
            if found then
                -- A collision must never link different payloads, including JSON number spellings.
                if jsonb_send(existing) is distinct from jsonb_send(common) then candidate:=null; end if;
                exit;
            end if;
            insert into private.learning_lesson_snapshots(key,content) values(candidate,common) on conflict do nothing;
            exit when found;
            -- Another transaction created or collected this snapshot. Re-read it.
        end loop;
        if candidate is not null then
            receipt:=jsonb_set(receipt-'_receiptFormat','{content}',(receipt->'content')-'task'-'source')
                ||jsonb_build_object('_receiptFormat','prepare-shared-v1');
        end if;
    end if;
    insert into private.learning_result_receipts(user_id,operation_id,kind,request_hash,accepted_revision,response,lesson_key)
    values(owner_id,operation_id,'prepare',request_hash,0,receipt,candidate);
end;
$store$;

create function private.learning_expand_prepare_receipt_v1(receipt jsonb, lesson_key bytea)
returns jsonb language plpgsql stable set search_path='' as $read$
declare common jsonb;
begin
    if receipt->>'_receiptFormat' is distinct from 'prepare-shared-v1' then return receipt; end if;
    select s.content into strict common from private.learning_lesson_snapshots s where s.key=lesson_key;
    return jsonb_set(receipt,'{content}',(receipt->'content')||common);
end;
$read$;

drop trigger learning_prepare_receipt_immutable on private.learning_result_receipts;
create trigger learning_prepare_receipt_immutable before update on private.learning_result_receipts
    for each row when (old.kind='prepare' and old.response->>'_receiptFormat' in ('prepare-content-v1','prepare-shared-v1'))
    execute function private.learning_immutable_row_v1();

-- A receipt deletion must not leave an unused copy behind. Lock each affected
-- snapshot once in key order. Writers hold a compatible key-share lock until
-- their new receipt commits; the final existence check sees the committed rows.
create function private.learning_collect_lesson_snapshots_v1()
returns trigger language plpgsql security definer set search_path='' as $collect$
declare candidate bytea;
begin
    if tg_op='TRUNCATE' then delete from private.learning_lesson_snapshots; return null; end if;
    for candidate in
        select s.key from private.learning_lesson_snapshots s
        join (select distinct lesson_key from removed where lesson_key is not null) d on d.lesson_key=s.key
        order by s.key for update of s
    loop
        delete from private.learning_lesson_snapshots s where s.key=candidate and not exists
            (select from private.learning_result_receipts r where r.lesson_key=candidate);
    end loop;
    return null;
end;
$collect$;
create trigger learning_collect_removed_lessons after delete on private.learning_result_receipts
    referencing old table as removed for each statement execute function private.learning_collect_lesson_snapshots_v1();
create trigger learning_collect_truncated_lessons after truncate on private.learning_result_receipts
    for each statement execute function private.learning_collect_lesson_snapshots_v1();

revoke all on function private.learning_store_prepare_receipt_v2(uuid,uuid,text,jsonb,uuid,text),
    private.learning_expand_prepare_receipt_v1(jsonb,bytea),private.learning_collect_lesson_snapshots_v1() from public,anon,authenticated;

-- Retain the existing validation, owner checks, manifest and public response.
-- The first successful RPC already has its package in memory. Reassemble only
-- for an old operation's replay, recovery or a retained writing question.
do $patch$
declare patch record; definition text;
begin
    for patch in select * from (values
        ('private.learning_prepare_v1(uuid,uuid,text)'::regprocedure,
         $old$insert into private.learning_result_receipts(user_id,operation_id,kind,request_hash,accepted_revision,response)
 values(p_expected_user_id,p_operation_id,'prepare',request->>'requestHash',0,response);$old$,
         $new$perform private.learning_store_prepare_receipt_v2(p_expected_user_id,p_operation_id,request->>'requestHash',response,task.id,source->>'sourceDigest');$new$),
        ('private.learning_receipt_v1(uuid,uuid,text,text)'::regprocedure,
         $old$receipt.response->>'_receiptFormat' = 'prepare-content-v1' then
        return private.learning_prepare_response_v1(receipt.response);$old$,
         $new$receipt.response->>'_receiptFormat' in ('prepare-content-v1','prepare-shared-v1') then
        return private.learning_prepare_response_v1(private.learning_expand_prepare_receipt_v1(receipt.response,receipt.lesson_key));$new$),
        ('private.learning_preparation_content_v1(private.learning_result_preparations)'::regprocedure,
         $old$select r.response->'content' into strict content$old$,
         $new$select private.learning_expand_prepare_receipt_v1(r.response,r.lesson_key)->'content' into strict content$new$),
        ('private.learning_preparation_content_v1(private.learning_result_preparations)'::regprocedure,
         $old$r.response->>'_receiptFormat' = 'prepare-content-v1'$old$,
         $new$r.response->>'_receiptFormat' in ('prepare-content-v1','prepare-shared-v1')$new$)
    ) p(routine,original,replacement)
    loop
        definition:=pg_get_functiondef(patch.routine);
        if cardinality(string_to_array(definition,patch.original))<>2 then raise exception 'Expected one match in %',patch.routine; end if;
        execute replace(definition,patch.original,patch.replacement);
    end loop;
end;
$patch$;
commit;
