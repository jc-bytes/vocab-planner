begin;
set local lock_timeout = '2s';

-- A v3 activity save records its own idempotency key and a nested v2 key.
-- Both keys must replay their original result even after newer progress exists.
alter table private.student_progress_event_receipts
    add column response_event_id text,
    add constraint student_progress_shared_response_kind check (
        response_event_id is null or (
            operation = 'activity-progress-v3'
            and response_event_id = 'activity-v2:' || request_hash
            and response_data = '{}'::jsonb
        )
    ),
    add constraint student_progress_shared_response_fk
        foreign key (user_id, response_event_id)
        references private.student_progress_event_receipts(user_id, event_id);

-- Keep expiry and account removal indexed. Full receipts need no index entry.
create index student_progress_shared_response_idx
    on private.student_progress_event_receipts(user_id, response_event_id)
    where response_event_id is not null;

create or replace function private.get_student_progress_event_receipt(
    p_user_id uuid, p_event_id text, p_operation text, p_request_hash text
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
    receipt record;
begin
    select r.operation, r.request_hash,
           case when r.response_event_id is null then r.response_data else original.response_data end as response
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
    if p_operation = 'activity-progress-v3' and pg_column_size(original_response) > 256 then
        select r.event_id into shared_event
        from private.student_progress_event_receipts r
        where r.user_id = p_user_id and r.event_id = 'activity-v2:' || p_request_hash
            and r.operation = 'activity-progress-v2' and r.created_at = now()
            and r.response_data = original_response;
    end if;
    insert into private.student_progress_event_receipts (
        user_id, event_id, operation, request_hash, response_data, response_event_id
    ) values (
        p_user_id, p_event_id, p_operation, p_request_hash,
        case when shared_event is null then original_response else '{}'::jsonb end, shared_event
    ) on conflict (user_id, event_id) do nothing;

    if found then return original_response; end if;
    return private.get_student_progress_event_receipt(p_user_id, p_event_id, p_operation, p_request_hash);
end;
$$;
commit;
