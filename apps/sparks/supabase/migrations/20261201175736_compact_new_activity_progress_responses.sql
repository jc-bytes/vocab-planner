begin;
set local lock_timeout = '2s';

-- Before this migration every response was required to be a JSON object.
-- Only a frozen activity receipt can now instead hold the v1 compact string.
alter table private.student_progress_event_receipts
    drop constraint student_progress_event_receipts_response_object,
    add constraint student_progress_event_receipts_response_format check (
        jsonb_typeof(response_data) = 'object' or (
            operation in ('activity-progress-v2', 'activity-progress-v3')
            and jsonb_typeof(response_data) = 'string'
        )
    ) not valid;

-- Derive values only from this receipt and its immutable owner, never from live progress.
create function private.activity_receipt_defaults_v1(snapshot jsonb) returns jsonb
language sql stable strict set search_path = '' as $$
    select jsonb_build_object(
        'lastPlayed', snapshot->'updatedAt', 'updatedAt', snapshot->'updatedAt',
        'finishedRuns', 0, 'masteredRuns', 0, 'lifetimeAttempted', 0, 'lifetimeCorrect', 0
    );
$$;

create function private.expand_activity_receipt_v1(owner_id uuid, stored jsonb) returns jsonb
language plpgsql stable strict set search_path = '' as $$
declare
    snapshot jsonb;
begin
    if jsonb_typeof(stored) <> 'string' then return stored; end if;
    snapshot := (stored #>> '{}')::jsonb;
    return snapshot || jsonb_build_object(
        'userId', owner_id, 'coins', snapshot#>'{coinData,balance}',
        'activity', private.activity_receipt_defaults_v1(snapshot) || (snapshot->'activity')
    );
end;
$$;

create function private.pack_activity_receipt_v1(owner_id uuid, snapshot jsonb) returns jsonb
language plpgsql stable strict set search_path = '' as $$
declare
    activity jsonb := snapshot->'activity';
    removable text[];
    packed jsonb;
begin
    if jsonb_typeof(activity) is distinct from 'object' or pg_column_size(snapshot) <= 256 then
        return snapshot;
    end if;
    removable := array(select key from jsonb_each(private.activity_receipt_defaults_v1(snapshot))
                       where activity->key = value);
    packed := to_jsonb(((snapshot - 'userId' - 'coins')
        || jsonb_build_object('activity', activity - removable))::text);
    -- Preserve missing fields, explicit nulls, numeric spelling and unexpected formats.
    if pg_column_size(packed) < pg_column_size(snapshot)
       and private.expand_activity_receipt_v1(owner_id, packed)::text = snapshot::text then
        return packed;
    end if;
    return snapshot;
end;
$$;

revoke all on function private.activity_receipt_defaults_v1(jsonb),
    private.expand_activity_receipt_v1(uuid,jsonb),
    private.pack_activity_receipt_v1(uuid,jsonb) from public, anon, authenticated;

create or replace function private.get_student_progress_event_receipt(
    p_user_id uuid, p_event_id text, p_operation text, p_request_hash text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    receipt record;
begin
    select r.operation, r.request_hash,
           private.expand_activity_receipt_v1(r.user_id, case when r.response_event_id is null then r.response_data else original.response_data end) as response
    into receipt
    from private.student_progress_event_receipts r
    left join private.student_progress_event_receipts original
      on original.user_id = r.user_id and original.event_id = r.response_event_id
      and original.operation = 'activity-progress-v2' and original.created_at = r.created_at
    where r.user_id = p_user_id and r.event_id = p_event_id;
    if not found then return null; end if;
    if receipt.operation <> p_operation or receipt.request_hash <> p_request_hash then
        raise exception 'The client event ID was already used for a different request.';
    end if;
    if receipt.response is null then raise exception 'Missing original progress receipt.'; end if;
    return receipt.response;
end;
$$;

create or replace function private.store_student_progress_event_receipt(
    p_user_id uuid, p_event_id text, p_operation text, p_request_hash text, p_response jsonb
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    original_response jsonb := coalesce(p_response, '{}'::jsonb);
    shared_event text;
begin
    if jsonb_typeof(original_response) <> 'object' then
        raise exception 'A progress receipt response must be an object.' using errcode = '23514';
    end if;
    if p_operation = 'activity-progress-v3' and pg_column_size(original_response) > 256 then
        select r.event_id into shared_event
        from private.student_progress_event_receipts r
        where r.user_id = p_user_id and r.event_id = 'activity-v2:' || p_request_hash
            and r.operation = 'activity-progress-v2' and r.created_at = now()
            and private.expand_activity_receipt_v1(r.user_id, r.response_data)::text = original_response::text;
    end if;
    insert into private.student_progress_event_receipts (
        user_id, event_id, operation, request_hash, response_data, response_event_id
    ) values (
        p_user_id, p_event_id, p_operation, p_request_hash,
        case when shared_event is not null then '{}'::jsonb
             when p_operation in ('activity-progress-v2', 'activity-progress-v3')
                 then private.pack_activity_receipt_v1(p_user_id, original_response)
             else original_response end, shared_event
    ) on conflict (user_id, event_id) do nothing;

    if found then return original_response; end if;
    return private.get_student_progress_event_receipt(p_user_id, p_event_id, p_operation, p_request_hash);
end;
$$;
commit;
