begin;
set local lock_timeout = '2s';

-- Editing does not change the immutable evidence chain. The final scored
-- checkpoint references its draft revision and carries the selected answers.
create table private.learning_reading_drafts (
    attempt_id uuid primary key references private.learning_result_attempts on delete cascade,
    revision bigint not null default 0,
    draft jsonb default '{}'::jsonb,
    section text not null default 'reading',
    recorded_ms bigint not null default 0,
    checkpoint_operation uuid,
    finish_hash bytea
) with (fillfactor=80);

-- One retry watermark per editing device, including after completion.
create table private.learning_reading_writers (
    attempt_id uuid not null references private.learning_reading_drafts on delete cascade,
    device_id uuid not null,
    device_version bigint not null,
    edit_id uuid not null,
    request_hash bytea not null,
    advanced_head boolean not null,
    primary key(attempt_id,device_id)
) with (fillfactor=85);

create table private.learning_reading_conflicts (
    attempt_id uuid not null,
    device_id uuid not null,
    edit_id uuid not null,
    base_revision bigint not null,
    draft jsonb not null,
    section text not null,
    recorded_ms bigint not null,
    primary key(attempt_id,device_id),
    foreign key(attempt_id,device_id) references private.learning_reading_writers on delete cascade
);
alter table private.learning_reading_drafts enable row level security;
alter table private.learning_reading_writers enable row level security;
alter table private.learning_reading_conflicts enable row level security;
revoke all on private.learning_reading_drafts, private.learning_reading_writers,
    private.learning_reading_conflicts from public,anon,authenticated;

create function private.assert_reading_draft_access_v1(owner_id uuid, attempt_id uuid)
returns void language plpgsql stable set search_path='' as $$
begin
    if owner_id is null or auth.uid() is distinct from owner_id then
        raise insufficient_privilege using message='OWNER_CHANGED';
    end if;
    if not exists (select from private.learning_result_attempts a
        join private.learning_result_tasks t on t.id=a.task_id
        where a.id=attempt_id and a.user_id=owner_id and a.activity_type='reading-check'
        and private.has_school_role(t.school_id,'student',owner_id)
        and (a.assignment_id is null or private.can_read_student_assignment(a.assignment_id,owner_id))) then
        raise insufficient_privilege using message='ATTEMPT_UNAVAILABLE';
    end if;
end;
$$;

-- Once a grade is locked the selected answers live in the existing immutable
-- submission and writing revision. Keep only the version and device watermarks.
create function private.reading_locked_draft_v1(target_attempt uuid)
returns jsonb language sql stable set search_path='' as $$
    select jsonb_build_object('multipleChoice',e.event->'responses',
        'writing',coalesce(private.learning_writing_answers_v1(w),'{}'::jsonb))
    from (select convert_from(canonical_bytes,'UTF8')::jsonb as event
        from private.learning_result_evidence where attempt_id=target_attempt and event_type='reading-submission') e
    left join private.learning_result_writing_revisions w on w.id=(e.event->>'writingRevisionId')::uuid;
$$;

create function private.reading_draft_snapshot_v1(target_attempt uuid, outcome text)
returns jsonb language sql stable set search_path='' as $$
    select jsonb_build_object('status',case when d.finish_hash is not null then 'finished' else outcome end,
        'versioned',d.attempt_id is not null,'revision',coalesce(d.revision,0),
        'draft',coalesce(d.draft,case when d.finish_hash is not null then private.reading_locked_draft_v1(target_attempt) end,'{}'::jsonb),
        'section',coalesce(d.section,'reading'),'recordedMilliseconds',coalesce(d.recorded_ms,0),
        'conflicts',coalesce((select jsonb_agg(jsonb_build_object(
            'deviceId',c.device_id,'deviceVersion',w.device_version,'editId',c.edit_id,'baseRevision',c.base_revision,
            'draft',c.draft,'section',c.section,'recordedMilliseconds',c.recorded_ms) order by c.device_id)
            from private.learning_reading_conflicts c join private.learning_reading_writers w using(attempt_id,device_id)
            where c.attempt_id=target_attempt),'[]'::jsonb))
    from (values(1)) seed(n) left join private.learning_reading_drafts d on d.attempt_id=target_attempt;
$$;
create function private.read_learning_reading_draft_v1(owner_id uuid, target_attempt uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
    perform private.assert_reading_draft_access_v1(owner_id,target_attempt);
    return private.reading_draft_snapshot_v1(target_attempt,'ready');
end;
$$;

create function private.save_learning_reading_draft_v1(owner_id uuid, operation_id uuid, payload text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
    p jsonb; target_attempt uuid; device uuid; clock_ms bigint; version bigint; base bigint; resolution uuid;
    body jsonb; at_section text; digest bytea; current_head private.learning_reading_drafts;
    writer private.learning_reading_writers; branch_owner uuid; outcome text;
    advances boolean; navigation_only boolean; same_answers boolean;
begin
    if payload is null or operation_id is null or octet_length(payload)>65536 then raise exception 'INVALID_READING_DRAFT'; end if;
    p:=payload::jsonb;
    perform private.learning_keys_v1(p,array['attemptId','deviceId','deviceVersion','baseRevision','draft','section','recordedMilliseconds'],
        array['contractVersion','resolveEditId','navigationOnly']);
    target_attempt:=(p->>'attemptId')::uuid; device:=(p->>'deviceId')::uuid;
    resolution:=(p->>'resolveEditId')::uuid; body:=p->'draft'; at_section:=p->>'section';
    perform private.assert_reading_draft_access_v1(owner_id,target_attempt);
    if (p ? 'contractVersion' and p->>'contractVersion' is distinct from 'learning-results-v1')
       or (p ? 'navigationOnly' and jsonb_typeof(p->'navigationOnly') is distinct from 'boolean')
       or device is null or at_section is null or at_section not in ('reading','multiple-choice','writing')
       or exists(select from unnest(array['deviceVersion','baseRevision','recordedMilliseconds']) k
           where jsonb_typeof(p->k) is distinct from 'number' or p->>k !~ '^[0-9]{1,16}$' or (p->>k)::numeric>9007199254740991) then
        raise exception 'INVALID_READING_DRAFT';
    end if;
    version:=(p->>'deviceVersion')::bigint; base:=(p->>'baseRevision')::bigint; clock_ms:=(p->>'recordedMilliseconds')::bigint;
    if version<1 then raise exception 'INVALID_READING_DRAFT'; end if;
    navigation_only:=coalesce((p->>'navigationOnly')::boolean,false);
    perform private.learning_keys_v1(body,'{}',array['multipleChoice','writing']);
    if jsonb_typeof(coalesce(body->'writing','{}'))<>'object' or jsonb_typeof(coalesce(body->'multipleChoice','{}'))<>'object'
       or exists(select from jsonb_each(coalesce(body->'writing','{}')) x where jsonb_typeof(x.value)<>'string'
           or length(x.value#>>'{}')>3000)
       or exists(select from jsonb_each(coalesce(body->'multipleChoice','{}')) x where jsonb_typeof(x.value)<>'object'
           or jsonb_typeof(x.value->'optionId') is distinct from 'string' or x.value-'optionId'<>'{}'::jsonb) then
        raise exception 'INVALID_READING_DRAFT';
    end if;
    perform 1 from private.learning_result_attempts a where a.id=target_attempt for update;
    select * into current_head from private.learning_reading_drafts where attempt_id=target_attempt;
    if not found then raise exception 'READING_LEGACY_ATTEMPT'; end if;
    if base>current_head.revision then raise exception 'READING_DRAFT_VERSION'; end if;
    digest:=sha256(jsonb_send(p));
    select * into writer from private.learning_reading_writers where attempt_id=target_attempt and device_id=device;
    if version<=writer.device_version then
        if version=writer.device_version and (operation_id<>writer.edit_id or digest<>writer.request_hash) then
            raise exception 'OPERATION_CONFLICT';
        end if;
        return private.reading_draft_snapshot_v1(target_attempt,case when version<writer.device_version then 'stale'
            when exists(select from private.learning_reading_conflicts where attempt_id=target_attempt and edit_id=operation_id)
            then 'conflict' when not writer.advanced_head then 'stale' when resolution is not null then 'resolved' else 'saved' end);
    end if;
    -- A device may have chosen an alternate while offline and reconnect after
    -- submission. Preserve its selected text as late work; the grade is final.
    if current_head.finish_hash is not null then resolution:=null; end if;
    if resolution is not null then
        select device_id into branch_owner from private.learning_reading_conflicts where attempt_id=target_attempt and edit_id=resolution;
        if base<>current_head.revision or branch_owner is null then
            return private.reading_draft_snapshot_v1(target_attempt,'stale');
        end if;
    end if;
    advances:=resolution is not null or (current_head.finish_hash is null and base=current_head.revision
        and not exists(select from private.learning_reading_conflicts where attempt_id=target_attempt and device_id=device));
    insert into private.learning_reading_writers as w(attempt_id,device_id,device_version,edit_id,request_hash,advanced_head)
        values(target_attempt,device,version,operation_id,digest,advances)
        on conflict(attempt_id,device_id) do update set device_version=excluded.device_version,edit_id=excluded.edit_id,
            request_hash=excluded.request_hash,advanced_head=excluded.advanced_head;
    if advances then
        if resolution is not null then delete from private.learning_reading_conflicts where attempt_id=target_attempt and device_id=branch_owner; end if;
        update private.learning_reading_drafts set revision=revision+1,draft=body,section=at_section,
            recorded_ms=greatest(recorded_ms,clock_ms) where attempt_id=target_attempt;
        outcome:=case when resolution is null then 'saved' else 'resolved' end;
    else
        -- Missing empty maps and explicit empty maps describe the same answers.
        -- An observer ticking an older clock did not edit the answers. Distinct
        -- resume sections and actual changed text are still recoverable.
        same_answers:=('{"multipleChoice":{},"writing":{}}'::jsonb || body)
            = ('{"multipleChoice":{},"writing":{}}'::jsonb
                || coalesce(current_head.draft,private.reading_locked_draft_v1(target_attempt),'{}'));
        if (at_section=current_head.section and (same_answers or navigation_only))
            or (current_head.finish_hash is not null and (same_answers or navigation_only)) then
            if current_head.finish_hash is null and clock_ms>current_head.recorded_ms then
                update private.learning_reading_drafts set recorded_ms=clock_ms where attempt_id=target_attempt;
            end if;
            return private.reading_draft_snapshot_v1(target_attempt,'stale');
        end if;
        if exists(select from private.learning_reading_conflicts where attempt_id=target_attempt
            and edit_id=operation_id and device_id<>device) then raise exception 'OPERATION_CONFLICT'; end if;
        insert into private.learning_reading_conflicts(attempt_id,device_id,edit_id,base_revision,draft,section,recorded_ms)
            values(target_attempt,device,operation_id,base,body,at_section,clock_ms)
            on conflict(attempt_id,device_id) do update set edit_id=excluded.edit_id,base_revision=excluded.base_revision,
                draft=excluded.draft,section=excluded.section,recorded_ms=excluded.recorded_ms;
        if current_head.finish_hash is null and clock_ms>current_head.recorded_ms then
            update private.learning_reading_drafts set recorded_ms=clock_ms where attempt_id=target_attempt;
        end if;
        outcome:='conflict';
    end if;
    return private.reading_draft_snapshot_v1(target_attempt,outcome);
end;
$$;

-- Store capability outside the signed teaching material. Existing preparation
-- receipts replay exactly; an old offline package cannot opt itself in.
do $capability$
declare
    definition text;
    prepare_marker text:='perform private.learning_store_prepare_receipt_v2(';
    recovery_marker text:=$old$jsonb_build_object('recovery',jsonb_build_object('seed',a.seed$old$;
begin
    definition:=pg_get_functiondef('private.learning_prepare_v1(uuid,uuid,text)'::regprocedure);
    if cardinality(string_to_array(definition,prepare_marker))<>2 then raise exception 'Unexpected preparation response'; end if;
    execute replace(definition,prepare_marker,
        $insert$if task.activity_type='reading-check' then response:=response||jsonb_build_object('readingDraftProtocol',1); end if;
        $insert$||prepare_marker);
    definition:=pg_get_functiondef('private.learning_student_read_v1(uuid,text)'::regprocedure);
    if cardinality(string_to_array(definition,recovery_marker))<>2 then raise exception 'Unexpected recovery response'; end if;
    execute replace(definition,recovery_marker,$insert$jsonb_build_object('recovery',
        (case when t.activity_type='reading-check' and
            exists(select from private.learning_reading_drafts d where d.attempt_id=a.id)
         then jsonb_build_object('readingDraftProtocol',1) else '{}'::jsonb end)
        ||jsonb_build_object('seed',a.seed$insert$);
end;
$capability$;

-- Two clients may have downloaded the same new package while only one knows
-- the new protocol. The original claim, not a later reader, chooses the editor.
do $claim$
declare definition text:=pg_get_functiondef('private.learning_claim_v1(uuid,uuid,text)'::regprocedure);
    patch record;
begin
    for patch in select * from (values
        ($old$'startContext','predecessorAttemptId']);$old$,
         $new$'startContext','predecessorAttemptId'],array['readingDraftProtocol']);$new$),
        ($old$if coalesce(p->>'kind','') not in$old$,
         $new$if p ? 'readingDraftProtocol' and (p->'readingDraftProtocol' is distinct from '1'::jsonb
            or task.activity_type<>'reading-check' or not exists(select from private.learning_result_receipts r
                where r.user_id=p_expected_user_id and r.operation_id=prepared.receipt_operation_id
                    and r.response->>'readingDraftProtocol'='1')) then raise exception 'INVALID_CLAIM'; end if;
         if coalesce(p->>'kind','') not in$new$),
        ($old$if attempt.preparation_id<>prepared.id or attempt.kind<>$old$,
         $new$if (p ? 'readingDraftProtocol') is distinct from exists(select from private.learning_reading_drafts d where d.attempt_id=attempt.id)
         or attempt.preparation_id<>prepared.id or attempt.kind<>$new$),
        ($old$receipt:=private.learning_head_v1(attempt)||jsonb_build_object('receiptId',p_operation_id);$old$,
         $new$if p ? 'readingDraftProtocol' then insert into private.learning_reading_drafts(attempt_id) values(attempt.id); end if;
         receipt:=private.learning_head_v1(attempt)||jsonb_build_object('receiptId',p_operation_id);$new$)
    ) edits(original,replacement) loop
        if cardinality(string_to_array(definition,patch.original))<>2 then raise exception 'Unexpected reading claim definition'; end if;
        definition:=replace(definition,patch.original,patch.replacement);
    end loop;
    execute definition;
end;
$claim$;

-- Once a reading attempt opts in, the only immutable checkpoint is the one
-- authorized by its atomic finish below. An older open tab cannot bypass it.
do $patch$
declare
    routine regprocedure:='private.learning_checkpoint_v1(uuid,uuid,text)'::regprocedure;
    definition text:=pg_get_functiondef(routine);
    marker text:='if exists(select 1 from private.learning_result_results where attempt_id=attempt.id and full_task_finished_at is not null)';
    event_keys text:=$old$when 'reading-submission' then array['responses','writingRevisionId']$old$;
begin
    if cardinality(string_to_array(definition,marker))<>2 or cardinality(string_to_array(definition,event_keys))<>2 then
        raise exception 'Unexpected checkpoint protocol definition';
    end if;
    definition:=replace(definition,marker,$guard$
        if attempt.activity_type='reading-check' then
            if exists(select from private.learning_reading_drafts d where d.attempt_id=attempt.id
                and d.checkpoint_operation is distinct from p_operation_id) then raise exception 'READING_VERSIONED_ATTEMPT'; end if;
            if exists(select from jsonb_array_elements(p->'events') e where e ? 'readingDraftRevision')
                and not exists(select from private.learning_reading_drafts d where d.attempt_id=attempt.id
                    and d.checkpoint_operation=p_operation_id) then raise exception 'READING_DRAFT_VERSION'; end if;
        end if;
    $guard$||marker);
    execute replace(definition,event_keys,event_keys||
        $keys$||case when event ? 'readingDraftRevision' then array['readingDraftRevision'] else '{}'::text[] end$keys$);
end;
$patch$;

create function private.finish_learning_reading_v1(owner_id uuid, operation_id uuid, payload text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
    p jsonb; target_attempt uuid; head private.learning_reading_drafts; attempt private.learning_result_attempts;
    w jsonb; c jsonb; s jsonb; envelope jsonb; cp jsonb; submission jsonb; event jsonb; writing_body jsonb;
    selected_writing jsonb; actual_writing jsonb; writing_id uuid; canonical_hash bytea; written jsonb;
    checked jsonb; submitted jsonb; elapsed bigint;
begin
    if operation_id is null or payload is null or octet_length(payload)>262144 then raise exception 'INVALID_READING_FINISH'; end if;
    p:=payload::jsonb;
    perform private.learning_keys_v1(p,array['contractVersion','attemptId','draftRevision','writing','checkpoint','submit']);
    if p->>'contractVersion' is distinct from 'learning-results-v1' then raise exception 'INVALID_CONTRACT'; end if;
    target_attempt:=(p->>'attemptId')::uuid;
    perform private.assert_reading_draft_access_v1(owner_id,target_attempt);
    -- Same lock order as the existing scoring checkpoint and submit paths.
    perform private.ensure_student_progress_summary_v3(owner_id);
    select * into strict attempt from private.learning_result_attempts where id=target_attempt for update;
    select * into head from private.learning_reading_drafts where attempt_id=target_attempt;
    if not found then raise exception 'READING_DRAFT_REQUIRED'; end if;
    w:=nullif(p->'writing','null'::jsonb); c:=p->'checkpoint'; s:=p->'submit';
    for envelope in select value from jsonb_array_elements(jsonb_build_array(w,c,s)) where value<>'null'::jsonb loop
        perform private.learning_keys_v1(envelope,array['p_expected_user_id','p_payload','p_operation_id']);
        if envelope->>'p_expected_user_id' is distinct from owner_id::text or envelope->>'p_operation_id' is null
          or jsonb_typeof(envelope->'p_payload') is distinct from 'string' then raise exception 'INVALID_READING_FINISH'; end if;
    end loop;
    cp:=(c->>'p_payload')::jsonb; submission:=(s->>'p_payload')::jsonb;
    if (s->>'p_operation_id')::uuid is distinct from operation_id or cp->>'attemptId' is distinct from target_attempt::text
       or submission->>'attemptId' is distinct from target_attempt::text then raise exception 'INVALID_READING_FINISH'; end if;
    canonical_hash:=sha256(jsonb_send(p));
    if head.finish_hash is not null and head.finish_hash<>canonical_hash then raise exception 'ATTEMPT_FINISHED'; end if;
    if head.finish_hash is null then
        if jsonb_typeof(p->'draftRevision') is distinct from 'number' or p->>'draftRevision' is distinct from head.revision::text
            or exists(select from private.learning_reading_conflicts where attempt_id=target_attempt) then raise exception 'READING_DRAFT_CONFLICT'; end if;
        if jsonb_typeof(cp->'events') is distinct from 'array' or jsonb_array_length(cp->'events')<>2
            or cp#>>'{events,0,type}' is distinct from 'resume' or cp#>>'{events,0,recordedMilliseconds}' is distinct from '0'
            or cp#>>'{events,1,type}' is distinct from 'reading-submission' then raise exception 'INVALID_READING_FINISH'; end if;
        event:=cp#>'{events,1}'; writing_id:=(event->>'writingRevisionId')::uuid; elapsed:=(event->>'recordedMilliseconds')::bigint;
        if event->'readingDraftRevision' is distinct from p->'draftRevision' or elapsed is null or elapsed<head.recorded_ms
            or elapsed>9007199254740991 or event->'responses' is distinct from coalesce(head.draft->'multipleChoice','{}')
            or event->'writingRevisionId' is distinct from submission->'writingRevisionId' then raise exception 'READING_DRAFT_CONFLICT'; end if;
        select coalesce(jsonb_object_agg(key,btrim(value)),'{}') into selected_writing from jsonb_each_text(coalesce(head.draft->'writing','{}'));
        if w is not null then
            writing_body:=(w->>'p_payload')::jsonb;
            if writing_body->>'preparationId' is distinct from attempt.preparation_id::text
                or writing_id is null or writing_body->>'writingRevisionId' is distinct from writing_id::text
                or writing_body->'responses' is distinct from selected_writing then raise exception 'READING_DRAFT_CONFLICT'; end if;
        else
            select private.learning_writing_answers_v1(r) into actual_writing from private.learning_result_writing_revisions r
                where r.id=writing_id and r.user_id=owner_id and r.context_key=attempt.context_key;
            if selected_writing is distinct from coalesce(actual_writing,'{}') then raise exception 'READING_DRAFT_CONFLICT'; end if;
        end if;
        update private.learning_reading_drafts set checkpoint_operation=(c->>'p_operation_id')::uuid where attempt_id=target_attempt;
    end if;
    -- Replaying this exact finish reuses the constituent operation receipts.
    -- If scoring fails, the writing and its teacher projection roll back too.
    if w is not null then written:=private.learning_writing_v1(owner_id,(w->>'p_operation_id')::uuid,w->>'p_payload'); end if;
    checked:=private.learning_checkpoint_v1(owner_id,(c->>'p_operation_id')::uuid,c->>'p_payload');
    submitted:=private.learning_submit_v1(owner_id,operation_id,s->>'p_payload');
    if head.finish_hash is null then
        update private.learning_reading_drafts set draft=null, recorded_ms=elapsed, finish_hash=canonical_hash where attempt_id=target_attempt;
    end if;
    return jsonb_build_object('status','confirmed','writing',written,'checkpoint',checked,'submit',submitted);
end;
$$;

-- The older writing endpoint names a preparation, not an attempt. A legacy
-- client with its own unfinished claim can still stage writing for that claim.
-- A versioned claim must publish its writing and grade together.
create function private.legacy_reading_writing_v1(owner_id uuid, operation_id uuid, payload text)
returns jsonb language plpgsql security definer set search_path='' as $$
declare preparation uuid; context text; request_hash text; prior jsonb;
begin
    if owner_id is null or owner_id is distinct from auth.uid() then raise insufficient_privilege using message='OWNER_CHANGED'; end if;
    if payload is null or octet_length(payload)>262144 then raise exception 'INVALID_REQUEST'; end if;
    preparation:=(payload::jsonb->>'preparationId')::uuid;
    select p.context_key into context from private.learning_result_preparations p where p.id=preparation and p.user_id=owner_id;
    if exists(select from private.learning_result_attempts a join private.learning_reading_drafts d on d.attempt_id=a.id
        where a.user_id=owner_id and a.context_key=context and a.preparation_id=preparation)
      and not exists(select from private.learning_result_attempts a where a.user_id=owner_id and a.context_key=context and a.preparation_id=preparation
        and not exists(select from private.learning_reading_drafts d where d.attempt_id=a.id)
        and not exists(select from private.learning_result_results r where r.attempt_id=a.id and r.full_task_finished_at is not null)) then
        request_hash:=private.learning_request_v1(owner_id,operation_id,payload,'writing')->>'requestHash';
        prior:=private.learning_receipt_v1(owner_id,operation_id,'writing',request_hash);
        if prior is not null then return prior; end if;
        raise exception 'READING_VERSIONED_ATTEMPT';
    end if;
    return private.learning_writing_v1(owner_id,operation_id,payload);
end;
$$;
revoke all on function private.legacy_reading_writing_v1(uuid,uuid,text) from public,anon,authenticated;
create or replace function public.save_student_learning_writing_owned_v1(p_expected_user_id uuid,p_operation_id uuid,p_payload text)
returns jsonb language sql security definer set search_path='' set statement_timeout='30s'
as $$select private.legacy_reading_writing_v1(p_expected_user_id,p_operation_id,p_payload);$$;

create function public.read_student_learning_reading_draft_owned_v1(p_expected_user_id uuid,p_attempt_id uuid)
returns jsonb language sql stable security invoker set search_path=''
as $$select private.read_learning_reading_draft_v1(p_expected_user_id,p_attempt_id);$$;
create function public.save_student_learning_reading_draft_owned_v1(p_expected_user_id uuid,p_operation_id uuid,p_payload text)
returns jsonb language sql security invoker set search_path='' set statement_timeout='30s'
as $$select private.save_learning_reading_draft_v1(p_expected_user_id,p_operation_id,p_payload);$$;
create function public.finish_student_learning_reading_owned_v1(p_expected_user_id uuid,p_operation_id uuid,p_payload text)
returns jsonb language sql security invoker set search_path='' set statement_timeout='30s'
as $$select private.finish_learning_reading_v1(p_expected_user_id,p_operation_id,p_payload);$$;

revoke all on function private.assert_reading_draft_access_v1(uuid,uuid),private.reading_locked_draft_v1(uuid),
    private.reading_draft_snapshot_v1(uuid,text),private.read_learning_reading_draft_v1(uuid,uuid),
    private.save_learning_reading_draft_v1(uuid,uuid,text),private.finish_learning_reading_v1(uuid,uuid,text),
    public.read_student_learning_reading_draft_owned_v1(uuid,uuid),public.save_student_learning_reading_draft_owned_v1(uuid,uuid,text),
    public.finish_student_learning_reading_owned_v1(uuid,uuid,text) from public,anon,authenticated;
grant execute on function private.read_learning_reading_draft_v1(uuid,uuid),private.save_learning_reading_draft_v1(uuid,uuid,text),
    private.finish_learning_reading_v1(uuid,uuid,text),public.read_student_learning_reading_draft_owned_v1(uuid,uuid),
    public.save_student_learning_reading_draft_owned_v1(uuid,uuid,text),public.finish_student_learning_reading_owned_v1(uuid,uuid,text) to authenticated;
commit;
