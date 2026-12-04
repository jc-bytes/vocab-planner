begin;
set local lock_timeout='3s';

-- Closed format. The receipt row already has its operation ID and revision.
-- The remaining head values are frozen here, independent of the live attempt.
create function private.expand_learning_progress_receipt_v1(document jsonb, operation uuid, accepted bigint)
returns jsonb language sql immutable set search_path='' as $$
    select case when jsonb_typeof(document)='array' and document->>0='sparks-head-v1'
        then (document->5)||jsonb_build_object(
            'status','accepted','receiptId',operation,'revision',accepted,
            'acceptedThroughSequence',document->1,'acceptedEvidenceBytes',document->2,
            'acceptedPrefixHash',encode(decode(document->>3,'base64'),'hex'),
            'acceptedStateHash',encode(decode(document->>4,'base64'),'hex'))
        else document end
$$;

create function private.pack_learning_progress_receipt_v1(document jsonb, operation uuid, accepted bigint)
returns jsonb language plpgsql immutable set search_path='' as $$
declare packed jsonb;
begin
    if jsonb_typeof(document) is distinct from 'object'
       or coalesce(document->>'acceptedPrefixHash','') !~ '^[0-9a-f]{64}$'
       or coalesce(document->>'acceptedStateHash','') !~ '^[0-9a-f]{64}$' then
        return document;
    end if;
    packed:=jsonb_build_array('sparks-head-v1',document->'acceptedThroughSequence',document->'acceptedEvidenceBytes',
        encode(decode(document->>'acceptedPrefixHash','hex'),'base64'),
        encode(decode(document->>'acceptedStateHash','hex'),'base64'),
        document-array['status','receiptId','revision','acceptedThroughSequence','acceptedEvidenceBytes',
                       'acceptedPrefixHash','acceptedStateHash']);
    if pg_column_size(packed)<pg_column_size(document)
       and jsonb_send(private.expand_learning_progress_receipt_v1(packed,operation,accepted))=jsonb_send(document) then
        return packed;
    end if;
    return document;
end
$$;

-- Keep the preparation identity and writing reference in their existing
-- positions. Only the small context dictionaries use positional storage.
create function private.expand_learning_prepare_context_v1(document jsonb)
returns jsonb language sql immutable set search_path='' as $$
    select case when document#>>'{content,_contextVersion}'='1' then
        jsonb_set(document,'{content}',(document->'content')-'_contextVersion' ||
            jsonb_build_object(
                'startContext',jsonb_build_object(
                    'passEventId',document#>'{content,startContext,0}',
                    'supportRevision',document#>'{content,startContext,1}'),
                'targetSource',jsonb_build_object(
                    'kind',document#>'{content,targetSource,0}',
                    'target',document#>'{content,target}') ||
                    case when jsonb_array_length(document#>'{content,targetSource}')=2
                        then jsonb_build_object('revision',document#>'{content,targetSource,1}') else '{}'::jsonb end))
        else document end
$$;

create function private.pack_learning_prepare_context_v1(document jsonb)
returns jsonb language sql immutable set search_path='' as $$
    with candidate as (
        select jsonb_set(document,'{content}',(document->'content')||jsonb_build_object(
            '_contextVersion',1,
            'startContext',jsonb_build_array(document#>'{content,startContext,passEventId}',document#>'{content,startContext,supportRevision}'),
            'targetSource',case when (document#>'{content,targetSource}')?'revision'
                then jsonb_build_array(document#>'{content,targetSource,kind}',document#>'{content,targetSource,revision}')
                else jsonb_build_array(document#>'{content,targetSource,kind}') end)) as packed
        where document->>'_receiptFormat' in ('prepare-content-v1','prepare-shared-v1')
          and jsonb_typeof(document->'content')='object'
          and not ((document->'content')?'_contextVersion')
    )
    select coalesce((select packed from candidate where pg_column_size(packed)<pg_column_size(document)
        and jsonb_send(private.expand_learning_prepare_context_v1(packed))=jsonb_send(document)),document)
$$;

create function private.pack_learning_progress_receipt_on_insert_v1()
returns trigger language plpgsql set search_path='' as $$
begin
    if new.kind='prepare' then
        new.response:=private.pack_learning_prepare_context_v1(new.response);
    else
        new.response:=private.pack_learning_progress_receipt_v1(new.response,new.operation_id,new.accepted_revision);
    end if;
    return new;
end
$$;
create trigger pack_learning_progress_receipt before insert on private.learning_result_receipts
for each row when(new.kind in ('prepare','claim','checkpoint'))
execute function private.pack_learning_progress_receipt_on_insert_v1();

-- Add the decoder at the shared read boundaries. This works independently
-- of whether the optional submit-only receipt migration is installed.
do $$
declare
    receipt_reader text:=pg_get_functiondef('private.learning_receipt_v1(uuid,uuid,text,text)'::regprocedure);
    prepare_reader text:=pg_get_functiondef('private.learning_expand_prepare_receipt_v1(jsonb,bytea)'::regprocedure);
    prepare_guard text:=pg_get_functiondef('private.preserve_prepared_answers_v1()'::regprocedure);
begin
    if cardinality(string_to_array(receipt_reader,'    return saved.response;'))<>2
       or cardinality(string_to_array(prepare_reader,'    if receipt->>'))<>2
       or cardinality(string_to_array(prepare_guard,E'\nbegin\n'))<>2 then
        raise exception 'Unexpected learning receipt readers';
    end if;
    execute replace(receipt_reader,'    return saved.response;',
        $reader$    if saved.kind in ('claim','checkpoint') then
        return private.expand_learning_progress_receipt_v1(saved.response,operation_id,saved.accepted_revision);
    end if;
    return saved.response;$reader$);
    execute replace(prepare_reader,'    if receipt->>',
        '    receipt:=private.expand_learning_prepare_context_v1(receipt);' || chr(10) || '    if receipt->>');
    execute replace(prepare_guard,E'\nbegin\n',$guard$
begin
    if (to_jsonb(new)-'response')=(to_jsonb(old)-'response')
       and jsonb_send(new.response)=jsonb_send(private.pack_learning_prepare_context_v1(old.response))
       and jsonb_send(private.expand_learning_prepare_context_v1(new.response))=jsonb_send(old.response)
       then return new; end if;
$guard$);
end
$$;

-- Packing can also run on existing receipts without changing their identities
-- or requiring any referenced assignment, lesson, attempt or answer to change.
create function private.backfill_learning_progress_receipts_v1()
returns bigint language sql set search_path='' as $$
    with packed as materialized (
        select user_id,operation_id,response,
            case when kind='prepare' then private.pack_learning_prepare_context_v1(response)
                 else private.pack_learning_progress_receipt_v1(response,operation_id,accepted_revision) end as next_response
        from private.learning_result_receipts where kind in ('prepare','claim','checkpoint')
    ), changed as (
        update private.learning_result_receipts r set response=p.next_response
        from packed p where (r.user_id,r.operation_id)=(p.user_id,p.operation_id)
            and jsonb_send(r.response)=jsonb_send(p.response)
            and jsonb_send(p.response) is distinct from jsonb_send(p.next_response)
        returning 1
    )
    select count(*) from changed
$$;

revoke all on function private.expand_learning_progress_receipt_v1(jsonb,uuid,bigint),
    private.pack_learning_progress_receipt_v1(jsonb,uuid,bigint),
    private.expand_learning_prepare_context_v1(jsonb),private.pack_learning_prepare_context_v1(jsonb),
    private.pack_learning_progress_receipt_on_insert_v1(),private.backfill_learning_progress_receipts_v1()
    from public,anon,authenticated;

commit;
