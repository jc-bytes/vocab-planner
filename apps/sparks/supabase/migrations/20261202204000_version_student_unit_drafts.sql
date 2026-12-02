begin;

-- The unit and its activity checkpoints are one student-editable document. Grades,
-- finished attempts and rewards have different owners and lifetimes.
alter table public.student_unit_progress
    add column draft_revision bigint not null default 0 check (draft_revision >= 0),
    add column last_draft_edit_id uuid;

create table private.student_unit_draft_conflicts (
    user_id uuid not null,
    unit_key text not null,
    edit_id uuid not null,
    base_revision bigint check (base_revision >= 0),
    candidate jsonb,
    resolved_revision bigint check (resolved_revision >= 0),
    primary key (user_id, unit_key, edit_id),
    foreign key (user_id, unit_key) references public.student_unit_progress on delete cascade,
    -- A resolved branch keeps only its retry key and revision until the unit is retired.
    check ((candidate is null) = (resolved_revision is not null))
);
alter table private.student_unit_draft_conflicts enable row level security;
revoke all on private.student_unit_draft_conflicts from public, anon, authenticated;

-- Some historical clients echoed their catalog context inside work_data as well as
-- in the scalar columns. Those keys must survive a save without becoming editable.
create function private.unit_draft_content_v1(document jsonb)
returns jsonb language sql immutable set search_path = '' as $$
    select document - array['_draftSync','scores','coins','coinData','coinHistory',
        'unitKey','unitId','unitName','subjectSlug','trimester','schoolYear','grade'];
$$;

-- Local queue bookkeeping must never be persisted, even if an old tab echoes it.
create function private.unit_draft_metadata_v1(stored jsonb)
returns jsonb language sql immutable set search_path = '' as $$
    select (stored-'_draftSync') - array(select jsonb_object_keys(private.unit_draft_content_v1(stored)));
$$;

create function private.unit_draft_context_v1(owner_id uuid, unit public.student_unit_progress, unit_key text)
returns jsonb language plpgsql stable set search_path = '' as $$
begin
    if unit.user_id is not null then
        return jsonb_strip_nulls(jsonb_build_object(
            'unitKey',unit_key,'unitId',coalesce(unit.unit_id,unit.work_data->>'unitId'),
            'unitName',unit.unit_name,'subjectSlug',unit.subject_slug,'trimester',unit.trimester,
            'schoolYear',unit.school_year,'grade',unit.grade));
    end if;

    return (select jsonb_build_object('unitKey',unit_key,'unitId','assignment.'||a.id::text,
        'unitName',a.title,'subjectSlug','assignment','schoolYear',c.school_year::text,
        'trimester',coalesce(a.vocabulary_placement->>'trimester',v.student_content->>'trimester',''),
        'grade',coalesce(m.grade::text,p.grade_level::text,''))
        from public.class_assignments a
        join public.teaching_classes c on c.id=a.class_id
        join private.class_material_versions v on v.id=a.version_id
        left join public.school_memberships m on m.school_id=a.school_id and m.user_id=unit_draft_context_v1.owner_id
        left join public.profiles p on p.user_id=unit_draft_context_v1.owner_id
        where a.id=substring(unit_key from 12)::uuid);
end;
$$;

create function private.unit_draft_work_v1(owner_id uuid, key text, stored jsonb)
returns jsonb language sql stable set search_path = '' as $$
    select private.unit_draft_content_v1(coalesce(stored,'{}')) || jsonb_build_object('states',
        coalesce((select jsonb_object_agg(s.activity_type,s.state_data)
            from public.student_activity_state s where s.user_id=owner_id and s.unit_key=key),'{}'));
$$;

-- The entire response comes from one database snapshot, even on a fresh connection.
create function private.unit_draft_snapshot_v1(owner_id uuid, key text, status text)
returns jsonb language sql stable set search_path = '' as $$
    select jsonb_build_object(
        'status',status,'revision',coalesce(unit.draft_revision,0),
        'context',private.unit_draft_context_v1(owner_id,unit,key),
        'work',private.unit_draft_work_v1(owner_id,key,unit.work_data),
        'conflicts',coalesce((select jsonb_agg(jsonb_build_object('editId',c.edit_id,
                'baseRevision',c.base_revision,'work',c.candidate) order by c.edit_id)
            from private.student_unit_draft_conflicts c
            where c.user_id=owner_id and c.unit_key=key and c.resolved_revision is null),'[]'))
    from (values (1)) seed(n) left join public.student_unit_progress unit
        on unit.user_id=owner_id and unit.unit_key=key;
$$;

create function private.assert_unit_draft_access_v1(owner_id uuid, key text)
returns void language plpgsql set search_path = '' as $$
begin
    if owner_id is null or auth.uid() is distinct from owner_id then
        raise insufficient_privilege using message='Offline work owner does not match the authenticated student.';
    end if;
    if key is null then raise invalid_parameter_value using message='A unit key is required.'; end if;
    perform private.assert_assignment_work_access(key);
end;
$$;

-- A legacy patch has no observation of the server revision. Its omitted fields
-- and omitted activity names cannot authorize erasing another device’s work.
create function private.merge_legacy_unit_draft_v1(current_work jsonb, patch jsonb)
returns jsonb language sql immutable set search_path = '' as $$
    select current_work || (patch-'states') || jsonb_build_object(
        'states',current_work->'states' || coalesce(patch->'states','{}'));
$$;

create function private.validate_unit_draft_v1(work jsonb, stored jsonb)
returns void language plpgsql set search_path = '' as $$
declare
    protected jsonb := private.unit_draft_metadata_v1(stored);
begin
    if jsonb_typeof(work->'states') is distinct from 'object'
       or octet_length(work::text)>65536 or octet_length((protected || (work-'states'))::text)>65536 then
        raise invalid_parameter_value using message='Invalid or oversized unit draft.';
    end if;
    if exists(select from jsonb_each(work->'states') state where length(state.key) not between 1 and 80
        or jsonb_typeof(state.value) not in ('array','object') or octet_length(state.value::text)>51200
        or private.jsonb_number(state.value,'version',1) not between -2147483648 and 2147483647) then
        raise invalid_parameter_value using message='Invalid activity checkpoint.';
    end if;
end;
$$;

-- Called with the student summary, then unit, locked in the same order as the
-- existing student progress writers. Equal checkpoints retain their row versions.
create function private.apply_unit_draft_v1(unit public.student_unit_progress, edit uuid, work jsonb)
returns void language plpgsql set search_path = '' as $$
declare
    protected jsonb := private.unit_draft_metadata_v1(unit.work_data);
begin
    update public.student_unit_progress set work_data=protected || (work-'states'),
        draft_revision=draft_revision+1, last_draft_edit_id=edit, updated_at=now()
    where user_id=unit.user_id and unit_key=unit.unit_key;
    insert into public.student_activity_state as saved(user_id,unit_key,activity_type,state_data,state_version)
    select unit.user_id,unit.unit_key,entry.key,entry.value,
        greatest(1,floor(private.jsonb_number(entry.value,'version',1))::integer)
    from jsonb_each(work->'states') entry
    on conflict (user_id,unit_key,activity_type) do update
        set state_data=excluded.state_data,state_version=excluded.state_version,updated_at=now()
        where saved.state_data::text is distinct from excluded.state_data::text
            or saved.state_version is distinct from excluded.state_version;
    delete from public.student_activity_state s where s.user_id=unit.user_id and s.unit_key=unit.unit_key
        and not ((work->'states') ? s.activity_type);
    update public.student_progress_summary set version=version+1,updated_at=now() where user_id=unit.user_id;
end;
$$;

create function private.read_unit_draft_v1(owner_id uuid, key text)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
    perform private.assert_unit_draft_access_v1(owner_id,key);
    return private.unit_draft_snapshot_v1(owner_id,key,'ready');
end;
$$;

create function private.save_unit_draft_v1(owner_id uuid, key text, base bigint, edit uuid, document jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
    unit public.student_unit_progress;
    branch private.student_unit_draft_conflicts;
    context jsonb;
    patch jsonb;
    current_work jsonb;
    candidate jsonb;
    status text;
begin
    perform private.assert_unit_draft_access_v1(owner_id,key);
    if base<0 or edit is null or jsonb_typeof(document) is distinct from 'object'
       or octet_length(document::text)>131072 then
        raise invalid_parameter_value using message='Invalid draft request.';
    end if;
    patch:=private.unit_draft_content_v1(document);
    if patch ? 'states' and jsonb_typeof(patch->'states') is distinct from 'object' then
        raise invalid_parameter_value using message='Invalid activity checkpoints.';
    end if;

    perform private.ensure_student_progress_summary_v3(owner_id);
    select * into unit from public.student_unit_progress p where p.user_id=owner_id and p.unit_key=key for update;
    if not found then
        context:=private.unit_draft_context_v1(owner_id,unit,key);
        insert into public.student_unit_progress(user_id,unit_key,unit_id,unit_name,subject_slug,trimester,school_year,grade)
            values(owner_id,key,context->>'unitId',context->>'unitName',context->>'subjectSlug',
                   context->>'trimester',context->>'schoolYear',context->>'grade')
            on conflict (user_id,unit_key) do nothing;
        select * into strict unit from public.student_unit_progress p where p.user_id=owner_id and p.unit_key=key for update;
    end if;
    if base>unit.draft_revision then raise invalid_parameter_value using message='Unknown future draft revision.'; end if;
    select * into branch from private.student_unit_draft_conflicts c
        where c.user_id=owner_id and c.unit_key=key and c.edit_id=edit;
    if found then
        -- Rebase partial retries on the same stored candidate, even if the current
        -- version advanced. Resolved keys never recreate an alternative.
        candidate:=case when base is null then private.merge_legacy_unit_draft_v1(branch.candidate,patch) else patch end;
        if base is distinct from branch.base_revision or (branch.candidate is not null
            and candidate::text is distinct from branch.candidate::text) then
            raise invalid_parameter_value using message='Edit ID was already used for a different request.';
        end if;
        status:=case when branch.resolved_revision is null then 'conflict' else 'already_resolved' end;
        return private.unit_draft_snapshot_v1(owner_id,key,status);
    end if;

    current_work:=private.unit_draft_work_v1(owner_id,key,unit.work_data);
    candidate:=case when base is null then private.merge_legacy_unit_draft_v1(current_work,patch) else patch end;
    perform private.validate_unit_draft_v1(candidate,unit.work_data);
    if current_work::text=candidate::text then
        status:='unchanged';
    elsif edit=unit.last_draft_edit_id then
        raise invalid_parameter_value using message='Edit ID was already used for a different request.';
    elsif base=unit.draft_revision then
        perform private.apply_unit_draft_v1(unit,edit,candidate);
        status:='saved';
    else
        insert into private.student_unit_draft_conflicts(user_id,unit_key,edit_id,base_revision,candidate)
            values(owner_id,key,edit,base,candidate);
        status:='conflict';
    end if;
    return private.unit_draft_snapshot_v1(owner_id,key,status);
end;
$$;

create function private.resolve_unit_draft_v1(owner_id uuid, key text, edit uuid, expected bigint, choice text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
    unit public.student_unit_progress;
    branch private.student_unit_draft_conflicts;
    status text;
begin
    perform private.assert_unit_draft_access_v1(owner_id,key);
    if edit is null or expected is null or expected<0 or choice is null or choice not in ('current','mine') then
        raise invalid_parameter_value using message='Invalid draft selection.';
    end if;
    perform private.ensure_student_progress_summary_v3(owner_id);
    select * into strict unit from public.student_unit_progress p where p.user_id=owner_id and p.unit_key=key for update;
    select * into strict branch from private.student_unit_draft_conflicts c
        where c.user_id=owner_id and c.unit_key=key and c.edit_id=edit;
    if branch.resolved_revision is not null then status:='already_resolved';
    elsif unit.draft_revision<>expected then status:='needs_refresh';
    else
        if choice='mine' and private.unit_draft_work_v1(owner_id,key,unit.work_data)::text <> branch.candidate::text then
            perform private.validate_unit_draft_v1(branch.candidate,unit.work_data);
            perform private.apply_unit_draft_v1(unit,edit,branch.candidate);
            unit.draft_revision:=unit.draft_revision+1;
        end if;
        update private.student_unit_draft_conflicts set candidate=null,resolved_revision=unit.draft_revision
            where user_id=owner_id and unit_key=key and edit_id=edit;
        status:='resolved';
    end if;
    return private.unit_draft_snapshot_v1(owner_id,key,status);
end;
$$;

create function public.read_student_unit_draft_owned_v1(p_expected_user_id uuid,p_unit_key text)
returns jsonb language sql security invoker set search_path = '' as $$
    select private.read_unit_draft_v1(p_expected_user_id,p_unit_key);
$$;
create function public.save_student_unit_draft_owned_v1(p_expected_user_id uuid,p_unit_key text,p_expected_revision bigint,p_edit_id uuid,p_work jsonb)
returns jsonb language sql security invoker set search_path = '' as $$
    select private.save_unit_draft_v1(p_expected_user_id,p_unit_key,p_expected_revision,p_edit_id,p_work);
$$;
create function public.resolve_student_unit_draft_owned_v1(p_expected_user_id uuid,p_unit_key text,p_edit_id uuid,p_expected_revision bigint,p_choice text)
returns jsonb language sql security invoker set search_path = '' as $$
    select private.resolve_unit_draft_v1(p_expected_user_id,p_unit_key,p_edit_id,p_expected_revision,p_choice);
$$;

-- Reward writers use this helper to ensure the unit exists. An old draft RPC
-- already in flight must retry through the legacy bridge before changing work.
do $guard$
declare
    body text := pg_get_functiondef('private.upsert_student_unit_work_v3(uuid,text,jsonb,jsonb)'::regprocedure);
    anchor text := E'begin\n    if v_unit_key';
begin
    if cardinality(string_to_array(body, anchor)) <> 2 then
        raise exception 'Expected the original private unit work helper';
    end if;
    execute replace(body, anchor, $replacement$begin
    if coalesce(p_work_patch, '{}'::jsonb) <> '{}'::jsonb then
        raise exception 'Retry this draft save through the updated writer.' using errcode='40001';
    end if;
    if v_unit_key$replacement$);
end;
$guard$;

-- Retain replies already issued by the released endpoint. On a new unversioned
-- request the old UI can still consume the current delta; an updated UI can use
-- draftRecovery to reopen a preserved difference. Replays create no extra row.
create or replace function private.sync_student_unit_work_v2(p_event_id text,p_unit_key text,p_unit_context jsonb,p_work_patch jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
    owner_id uuid:=auth.uid();
    event text:=left(trim(coalesce(p_event_id,'')),240);
    key text:=left(trim(coalesce(p_unit_key,'')),200);
    request_hash text;
    cached jsonb;
    digest bytea;
    edit uuid;
    result jsonb;
begin
    if owner_id is null then raise insufficient_privilege using message='You must be signed in to sync work.'; end if;
    perform private.assert_assignment_work_access(p_unit_key);
    if length(event)<8 then raise invalid_parameter_value using message='A unique client event ID is required.'; end if;
    request_hash:=private.student_progress_event_hash('unit-work-v2',jsonb_build_object(
        'unitKey',key,'unitContext',coalesce(p_unit_context,'{}'),'workPatch',coalesce(p_work_patch,'{}')));
    perform pg_advisory_xact_lock(hashtextextended(owner_id::text||':'||event,0));
    cached:=private.get_student_progress_event_receipt(owner_id,event,'unit-work-v2',request_hash);
    if cached='{"saved":true}'::jsonb then return private.student_unit_delta_v3(owner_id,key);
    elsif cached is not null then return cached; end if;

    -- RFC 4122 UUIDv5. Both old UUID-prefixed IDs and non-UUID browser fallbacks
    -- have one stable edit ID without installing an additional extension.
    digest:=extensions.digest(uuid_send('9cafebae-38ad-49fd-874e-4297603e38e6'::uuid)||convert_to(event,'UTF8'),'sha1');
    edit:=encode(substring(set_byte(set_byte(digest,6,(get_byte(digest,6) & 15) | 80),
        8,(get_byte(digest,8) & 63) | 128) from 1 for 16),'hex')::uuid;
    result:=private.save_unit_draft_v1(owner_id,key,null,edit,coalesce(p_work_patch,'{}'));
    return private.student_unit_delta_v3(owner_id,key) || jsonb_build_object('draftRecovery',
        jsonb_build_object('status',result->>'status','revision',result->'revision','editId',edit));
end;
$$;

revoke all on function
    private.unit_draft_content_v1(jsonb),
    private.unit_draft_metadata_v1(jsonb),
    private.unit_draft_context_v1(uuid,public.student_unit_progress,text),
    private.unit_draft_work_v1(uuid,text,jsonb),
    private.unit_draft_snapshot_v1(uuid,text,text),
    private.assert_unit_draft_access_v1(uuid,text),
    private.merge_legacy_unit_draft_v1(jsonb,jsonb),
    private.validate_unit_draft_v1(jsonb,jsonb),
    private.apply_unit_draft_v1(public.student_unit_progress,uuid,jsonb)
    from public,anon,authenticated;

revoke all on function private.read_unit_draft_v1(uuid,text), private.save_unit_draft_v1(uuid,text,bigint,uuid,jsonb),
    private.resolve_unit_draft_v1(uuid,text,uuid,bigint,text), public.read_student_unit_draft_owned_v1(uuid,text),
    public.save_student_unit_draft_owned_v1(uuid,text,bigint,uuid,jsonb),
    public.resolve_student_unit_draft_owned_v1(uuid,text,uuid,bigint,text) from public,anon;
grant execute on function private.read_unit_draft_v1(uuid,text), private.save_unit_draft_v1(uuid,text,bigint,uuid,jsonb),
    private.resolve_unit_draft_v1(uuid,text,uuid,bigint,text), public.read_student_unit_draft_owned_v1(uuid,text),
    public.save_student_unit_draft_owned_v1(uuid,text,bigint,uuid,jsonb),
    public.resolve_student_unit_draft_owned_v1(uuid,text,uuid,bigint,text) to authenticated;

commit;
