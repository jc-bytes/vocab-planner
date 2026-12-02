begin;
set local lock_timeout = '2s';

-- Day 8 through day 90 needs only the original idempotency identity. The
-- authenticated request supplies scope and attempt, both bound by request_hash.
create table private.activity_confirmation_markers (
    user_id uuid not null references auth.users(id) on delete cascade,
    event_digest bytea not null check (octet_length(event_digest) = 32),
    operation smallint not null check (operation in (2, 3)),
    request_hash bytea not null check (octet_length(request_hash) = 32),
    created_at timestamptz not null,
    primary key (user_id, event_digest)
);
alter table private.activity_confirmation_markers enable row level security;
revoke all on private.activity_confirmation_markers from public, anon, authenticated;
create index activity_confirmation_markers_created_idx
    on private.activity_confirmation_markers using brin (created_at);
-- The existing receipt creation-time index supports the bounded oldest-first scan.

-- Keep the deployed frozen-response decoder as the first lookup. A receipt
-- moves in one transaction. Reading the full table first also makes the
-- fallback safe across a concurrent committed move at READ COMMITTED.
create function private.get_student_progress_event_receipt(
    p_user_id uuid, p_event_id text, p_operation text, p_request_hash text,
    p_unit_key text, p_activity_type text
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
    result jsonb;
    frozen record;
    marker private.activity_confirmation_markers;
begin
    select r.operation,r.request_hash,
        private.expand_activity_receipt_v1(r.user_id,case when r.response_event_id is null
            then r.response_data else original.response_data end) as response
    into frozen from private.student_progress_event_receipts r
    left join private.student_progress_event_receipts original
      on original.user_id=r.user_id and original.event_id=r.response_event_id
      and original.operation='activity-progress-v2' and original.created_at=r.created_at
    where r.user_id=p_user_id and r.event_id=p_event_id;
    if found then
        if frozen.operation is distinct from p_operation or frozen.request_hash is distinct from p_request_hash then
            raise exception 'The client event ID was already used for a different request.';
        end if;
        if frozen.response is null then raise exception 'Missing original progress receipt.'; end if;
        return frozen.response;
    end if;
    select * into marker from private.activity_confirmation_markers
    where user_id=p_user_id and event_digest=sha256(convert_to(p_event_id,'UTF8'));
    if not found then return null; end if;
    if (case marker.operation when 2 then 'activity-progress-v2' else 'activity-progress-v3' end)
       is distinct from p_operation or encode(marker.request_hash,'hex') is distinct from p_request_hash then
        raise exception 'The client event ID was already used for a different request.';
    end if;
    if p_unit_key is not null and p_activity_type is not null then
        result := private.student_progress_delta_v2(p_user_id,trim(p_unit_key),trim(p_activity_type));
        if result ? 'activity' then
            -- Released clients copy bestAttempt.state into the editable resume
            -- position. An old acknowledgment must never rewind a newer game.
            return result #- '{activity,bestAttempt,state}';
        end if;
    end if;
    -- Released clients interpret an answer without activity as a full snapshot.
    result := private.student_progress_snapshot_v2(p_user_id);
    if result is null then raise exception 'Current student progress could not be loaded.'; end if;
    return result;
end;
$$;
revoke all on function private.get_student_progress_event_receipt(uuid,text,text,text,text,text)
    from public, anon, authenticated;

-- Preserve the existing function identity for all other writers, including
-- their check against an event ID previously used for a compacted activity.
create or replace function private.get_student_progress_event_receipt(
    p_user_id uuid,p_event_id text,p_operation text,p_request_hash text
) returns jsonb language sql security definer set search_path='' as $$
    select private.get_student_progress_event_receipt($1,$2,$3,$4,null,null);
$$;

-- A stale unfinished attempt may have been removed by the normal start flow.
-- Only a previously accepted ID may reach request-hash verification in that
-- case. All mutations still need the existing owned, immutable legacy attempt.
create function private.assert_legacy_activity_attempt_v1(p_attempt_id text,p_event_id text)
returns void language plpgsql security definer set search_path='' as $$
declare
    protocol text;
    owner_id uuid := auth.uid();
begin
    if owner_id is null then raise exception 'This activity attempt is invalid.' using errcode='42501'; end if;
    if coalesce(p_attempt_id,'') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        raise exception 'This activity attempt is invalid.';
    end if;
    select record_protocol into protocol from private.student_activity_attempts
        where id=p_attempt_id::uuid and user_id=owner_id;
    if found then
        if protocol<>'legacy' then raise exception 'LEARNING_RESULT_WRITE_REQUIRED'; end if;
    elsif p_event_id is null or not exists (
        select from private.activity_confirmation_markers where user_id=owner_id
            and event_digest=sha256(convert_to(left(trim(p_event_id),240),'UTF8'))
        union all
        select from private.student_progress_event_receipts where user_id=owner_id
            and event_id=left(trim(p_event_id),240) and operation in ('activity-progress-v2','activity-progress-v3')
    ) then
        raise exception 'This activity attempt is invalid.';
    end if;
end;
$$;
revoke all on function private.assert_legacy_activity_attempt_v1(text,text) from public, anon, authenticated;

create or replace function private.assert_legacy_activity_attempt_v1(attempt_id text)
returns void language sql security definer set search_path='' as $$
    select private.assert_legacy_activity_attempt_v1($1,null);
$$;

-- Restored installations can have older SECURITY DEFINER functions owned by
-- postgres and new helpers owned by the migration administrator.
grant execute on function private.assert_legacy_activity_attempt_v1(text,text),
    private.get_student_progress_event_receipt(uuid,text,text,text,text,text) to postgres;

-- Preserve the current validation, sanitation, attempt locking and scoring
-- implementations. Change only the existing guard and replay lookup in them.
do $adapters$
declare
    routine record;
    body text;
    old_guard constant text := 'perform private.assert_legacy_activity_attempt_v1(p_attempt_id::text);';
    old_lookup text;
    changed_count integer := 0;
begin
    for routine in select p.oid,p.proname from pg_catalog.pg_proc p
        join pg_catalog.pg_namespace s on s.oid=p.pronamespace
        where s.nspname='private' and p.proname in ('submit_student_activity_progress_v2',
            'submit_student_activity_progress_v3','submit_student_activity_progress_v3_strict_legacy') loop
        body := pg_get_functiondef(routine.oid);
        if strpos(body,old_guard)=0 then raise exception 'Missing legacy attempt guard in %',routine.proname; end if;
        body := replace(body,old_guard,'perform private.assert_legacy_activity_attempt_v1(p_attempt_id::text,p_event_id);');
        if routine.proname <> 'submit_student_activity_progress_v3' then
            old_lookup := format('current_user_id, event_id, %L, request_hash%s    );',
                case routine.proname when 'submit_student_activity_progress_v2' then 'activity-progress-v2' else 'activity-progress-v3' end,chr(10));
            if strpos(body,old_lookup)=0 then raise exception 'Missing activity receipt read in %',routine.proname; end if;
            body := replace(body,old_lookup,replace(old_lookup,'request_hash','request_hash, p_unit_key, p_activity_type'));
        end if;
        execute body;
        changed_count := changed_count+1;
    end loop;
    if changed_count<>3 then raise exception 'Expected three legacy activity paths'; end if;
end;
$adapters$;

-- Bound each transaction. A referenced v2 reply waits until every v3 reader
-- has its own marker, even across batches. The foreign key remains enabled.
create function private.maintain_aged_activity_confirmations(p_batch_size integer default 2000)
returns table(compacted bigint, expired bigint) language plpgsql security definer set search_path='' as $$
begin
    if p_batch_size is null or p_batch_size not between 1 and 20000 then raise exception 'Invalid activity confirmation batch size.'; end if;
    with candidates as (
        select m.user_id,m.event_digest from private.activity_confirmation_markers m
        where m.created_at < now() - interval '90 days'
        order by m.created_at limit p_batch_size for update of m skip locked
    ) delete from private.activity_confirmation_markers m using candidates c
        where (m.user_id,m.event_digest)=(c.user_id,c.event_digest);
    get diagnostics expired=row_count;
    with candidates as (
        select r.user_id,r.event_id from private.student_progress_event_receipts r
        where r.operation in ('activity-progress-v2','activity-progress-v3')
          and r.created_at < now()-interval '7 days' and r.created_at >= now()-interval '90 days'
          and r.request_hash ~ '^[0-9a-f]{64}$'
          and not exists (select from private.student_progress_event_receipts ref
              where ref.user_id=r.user_id and ref.response_event_id=r.event_id)
        order by r.created_at limit p_batch_size for update of r skip locked
    ), moved as (
        delete from private.student_progress_event_receipts r using candidates c
        where (r.user_id,r.event_id)=(c.user_id,c.event_id)
        returning r.user_id,r.event_id,r.operation,r.request_hash,r.created_at
    ) insert into private.activity_confirmation_markers (user_id,event_digest,operation,request_hash,created_at)
        select user_id,sha256(convert_to(event_id,'UTF8')),case operation when 'activity-progress-v2' then 2 else 3 end,
            decode(request_hash,'hex'),created_at from moved;
    get diagnostics compacted=row_count;
    return next;
end;
$$;
revoke all on function private.maintain_aged_activity_confirmations(integer) from public, anon, authenticated;

-- Keep the existing configurable expiry of the other operations and cron log.
-- An operator shortening their retention cannot erase an activity identity
-- that is still inside the 90-day retry window.
create or replace function private.prune_student_progress_operational_history(
    p_receipt_retention interval default interval '90 days',p_cron_retention interval default interval '30 days'
) returns bigint language plpgsql security definer set search_path='' as $$
declare
    deleted_receipts bigint;
begin
    if p_receipt_retention < interval '7 days' then raise exception 'Receipt retention must be at least 7 days.'; end if;
    if p_cron_retention < interval '7 days' then raise exception 'Cron retention must be at least 7 days.'; end if;
    delete from private.student_progress_event_receipts
    where created_at < now()-p_receipt_retention and (operation not in ('activity-progress-v2','activity-progress-v3')
       or created_at < now()-interval '90 days');
    get diagnostics deleted_receipts=row_count;
    delete from cron.job_run_details where end_time is not null and end_time < now()-p_cron_retention;
    return deleted_receipts;
end;
$$;
select cron.schedule('student-activity-confirmation-compaction','*/10 * * * *',
    'select * from private.maintain_aged_activity_confirmations();');
commit;
