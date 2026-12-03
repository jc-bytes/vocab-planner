begin;
set local lock_timeout = '2s';

-- A browser keeps its newest unpublished answer. After submission or an explicit
-- choice it retains only a small retry watermark for that writer.
create table private.class_spark_writing_drafts (
    assignment_id uuid not null references public.class_assignments(id) on delete cascade,
    student_id uuid not null references public.profiles(user_id) on delete cascade,
    writer_id uuid not null,
    version bigint not null check(version > 0),
    edit_id uuid not null,
    request_hash bytea not null,
    response_revision integer not null check(response_revision >= 0),
    answers jsonb,
    primary key(assignment_id,student_id,writer_id)
) with (fillfactor=85);
alter table private.class_spark_writing_drafts enable row level security;
revoke all on private.class_spark_writing_drafts from public,anon,authenticated;

create function private.class_writing_snapshot_v1(a uuid,u uuid,outcome text)
returns jsonb language sql stable set search_path='' as $$
    select jsonb_build_object('status',outcome,'responseRevision',coalesce(
        (select revision from public.class_assignment_responses where assignment_id=a and student_id=u),0),
        'submitted',(select case when answers is not null and answers<>'{}' then answers else jsonb_build_object('response',response) end from public.class_assignment_responses where assignment_id=a and student_id=u),
        'drafts',coalesce((select jsonb_agg(jsonb_build_object('id',writer_id,'version',version,
            'responseRevision',response_revision,'answers',answers) order by writer_id)
            from private.class_spark_writing_drafts where assignment_id=a and student_id=u and answers is not null),'[]'::jsonb));
$$;

create function private.writing_form_questions_v1(a uuid,u uuid)
returns jsonb language plpgsql stable set search_path='' as $$
declare content jsonb; questions jsonb;
begin
    if u is null or auth.uid() is distinct from u then raise insufficient_privilege using message='OWNER_CHANGED'; end if;
    select m.student_content into content from public.class_assignments ca join private.class_material_versions m on m.id=ca.version_id
    where ca.id=a and ca.kind='spark' and private.has_school_role(ca.school_id,'student',u)
        and private.can_read_student_assignment(a,u);
    questions:=coalesce(content->'questions','[]'::jsonb);
    if content is null or content->>'checkMode'='reading_only' or jsonb_typeof(questions)<>'array'
        or exists(select from jsonb_array_elements(questions) q where q->>'type'='multiple_choice') then
        raise insufficient_privilege using message='Writing assignment unavailable.';
    end if;
    return questions;
end;
$$;

create function private.read_class_writing_drafts_owned_v1(p_expected_user_id uuid,p_assignment_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
    perform private.writing_form_questions_v1(p_assignment_id,p_expected_user_id);
    return private.class_writing_snapshot_v1(p_assignment_id,p_expected_user_id,'ready');
end;
$$;

create function private.normalized_writing_draft_v1(body jsonb)
returns jsonb language sql immutable strict set search_path='' as $$
    select coalesce(jsonb_object_agg(key,btrim(value)),'{}') from jsonb_each_text(body);
$$;

create function private.save_class_writing_draft_owned_v1(p_expected_user_id uuid,p_assignment_id uuid,p_writer_id uuid,
    p_version bigint,p_edit_id uuid,p_answers jsonb,p_seen jsonb,p_response_revision integer,p_resolve boolean)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
    a uuid:=p_assignment_id; u uuid:=p_expected_user_id; questions jsonb;
    prior private.class_spark_writing_drafts; submitted public.class_assignment_responses;
    stored jsonb; now_revision integer; matches boolean; digest bytea;
begin
    questions:=private.writing_form_questions_v1(a,u);
    perform private.assert_assignment_work_access('assignment:'||a::text);
    if p_writer_id is null or p_edit_id is null or p_version is null or p_version not between 1 and 9007199254740991
        or p_resolve is null or p_response_revision is null or p_response_revision<0
        or jsonb_typeof(p_answers) is distinct from 'object' or jsonb_typeof(p_seen) is distinct from 'array'
        or (not p_resolve and jsonb_array_length(p_seen)>1)
        or octet_length(p_answers::text)>65536 then raise invalid_parameter_value using message='Invalid writing draft.'; end if;
    if jsonb_array_length(questions)=0 then
        if p_answers - 'response' <> '{}' or jsonb_typeof(p_answers->'response') is distinct from 'string'
            or length(p_answers->>'response')>10000 then raise invalid_parameter_value using message='Invalid written response.'; end if;
    elsif exists(select from jsonb_each(p_answers) as e(key,value)
        where jsonb_typeof(e.value)<>'string' or length(e.value#>>'{}')>3000
            or not exists(select from jsonb_array_elements(questions) q where q->>'id'=e.key)) then
        raise invalid_parameter_value using message='Invalid written answers.';
    end if;
    if exists(select from jsonb_array_elements(p_seen) as s where jsonb_typeof(s)<>'object' or s->>'id' is null
        or s->>'version' is null or (s->>'version')::bigint<=0) then raise invalid_parameter_value; end if;

    -- This is the same lock as both official submission functions.
    perform pg_advisory_xact_lock(hashtextextended(a::text||u::text,0));
    digest:=sha256(jsonb_send(jsonb_build_array(p_answers,p_seen,p_response_revision,p_resolve)));
    select * into prior from private.class_spark_writing_drafts where assignment_id=a and student_id=u and writer_id=p_writer_id;
    if found and p_version<=prior.version then
        if p_version=prior.version and (p_edit_id<>prior.edit_id or digest<>prior.request_hash) then raise invalid_parameter_value using message='Writing edit ID changed.'; end if;
        return private.class_writing_snapshot_v1(a,u,'acknowledged');
    end if;
    select * into submitted from public.class_assignment_responses where assignment_id=a and student_id=u;
    now_revision:=coalesce(submitted.revision,0);
    if p_response_revision>now_revision then raise invalid_parameter_value using message='Invalid response revision.'; end if;
    if p_resolve and (p_response_revision<>now_revision or exists(select from jsonb_to_recordset(p_seen) seen(id uuid,version bigint)
        where not exists(select from private.class_spark_writing_drafts d where d.assignment_id=a and d.student_id=u
            and d.writer_id=seen.id and d.version=seen.version and d.answers is not null))) then
        return private.class_writing_snapshot_v1(a,u,'needs_refresh');
    end if;
    -- A normal edit may continue the one exact version the student opened.
    -- A choice closes only the exact alternatives the student compared.
    update private.class_spark_writing_drafts d set answers=null
    from jsonb_to_recordset(p_seen) seen(id uuid,version bigint)
    where d.assignment_id=a and d.student_id=u and d.writer_id=seen.id and d.version=seen.version
        and d.writer_id<>p_writer_id and d.answers is not null
        and (p_resolve or not exists(select from private.class_spark_writing_drafts other
            where other.assignment_id=a and other.student_id=u and other.answers is not null
                and other.writer_id not in (d.writer_id,p_writer_id)));
    stored:=p_answers;
    if submitted.revision is not null then
        matches:=private.normalized_writing_draft_v1(p_answers) = case when jsonb_array_length(questions)=0
            then jsonb_build_object('response',submitted.response) else submitted.answers end;
        if matches then stored:=null; end if;
    end if;
    if stored is not null and exists(select from private.class_spark_writing_drafts d where d.assignment_id=a and d.student_id=u
        and d.writer_id<>p_writer_id and d.answers=stored) then stored:=null; end if;
    insert into private.class_spark_writing_drafts(assignment_id,student_id,writer_id,version,edit_id,request_hash,response_revision,answers)
        values(a,u,p_writer_id,p_version,p_edit_id,digest,p_response_revision,stored)
        on conflict(assignment_id,student_id,writer_id) do update set version=excluded.version,edit_id=excluded.edit_id,request_hash=excluded.request_hash,
            response_revision=excluded.response_revision,answers=excluded.answers;
    return private.class_writing_snapshot_v1(a,u,case when p_resolve then 'resolved' else 'saved' end);
end;
$$;

create function private.clear_submitted_class_writing_v1()
returns trigger language plpgsql security definer set search_path='' as $$
declare submitted jsonb;
begin
    if not exists(select from private.class_spark_writing_drafts d where d.assignment_id=new.assignment_id and d.student_id=new.student_id
        and d.answers is not null) then return new; end if;
    select case when display.answer_map is not null and display.answer_map<>'{}' then display.answer_map
        else jsonb_build_object('response',display.display_text) end into submitted
    from private.class_response_display_v1(new.assignment_id,new.student_id) display;
    update private.class_spark_writing_drafts d set answers=null where d.assignment_id=new.assignment_id and d.student_id=new.student_id
        and d.answers is not null and private.normalized_writing_draft_v1(d.answers)=submitted;
    return new;
end;
$$;
create trigger clear_submitted_class_writing after insert or update of response,answers,writing_revision,representation,archive_id on private.class_response_records
for each row execute function private.clear_submitted_class_writing_v1();

create function public.read_class_writing_drafts_owned_v1(p_expected_user_id uuid,p_assignment_id uuid)
returns jsonb language sql security invoker set search_path='' as $$
    select private.read_class_writing_drafts_owned_v1(p_expected_user_id,p_assignment_id);
$$;
create function public.save_class_writing_draft_owned_v1(p_expected_user_id uuid,p_assignment_id uuid,p_writer_id uuid,
    p_version bigint,p_edit_id uuid,p_answers jsonb,p_seen jsonb,p_response_revision integer,p_resolve boolean)
returns jsonb language sql security invoker set search_path='' as $$
    select private.save_class_writing_draft_owned_v1(p_expected_user_id,p_assignment_id,p_writer_id,p_version,p_edit_id,p_answers,p_seen,p_response_revision,p_resolve);
$$;
revoke all on function private.class_writing_snapshot_v1(uuid,uuid,text),private.writing_form_questions_v1(uuid,uuid),
    private.normalized_writing_draft_v1(jsonb),private.clear_submitted_class_writing_v1() from public,anon,authenticated;
revoke all on function public.read_class_writing_drafts_owned_v1(uuid,uuid),private.read_class_writing_drafts_owned_v1(uuid,uuid),
    public.save_class_writing_draft_owned_v1(uuid,uuid,uuid,bigint,uuid,jsonb,jsonb,integer,boolean),
    private.save_class_writing_draft_owned_v1(uuid,uuid,uuid,bigint,uuid,jsonb,jsonb,integer,boolean) from public,anon;
grant execute on function public.read_class_writing_drafts_owned_v1(uuid,uuid),private.read_class_writing_drafts_owned_v1(uuid,uuid),
    public.save_class_writing_draft_owned_v1(uuid,uuid,uuid,bigint,uuid,jsonb,jsonb,integer,boolean),
    private.save_class_writing_draft_owned_v1(uuid,uuid,uuid,bigint,uuid,jsonb,jsonb,integer,boolean) to authenticated;
select cron.schedule('sparks-daily-class-writing-cleanup','47 7 * * *',
    $$vacuum (analyze, skip_locked) private.class_response_records, private.prepare_writing_references, private.prepared_answer_archives, private.class_spark_writing_drafts$$);
notify pgrst,'reload schema';
commit;
