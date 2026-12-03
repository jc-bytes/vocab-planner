begin;
set local lock_timeout='3s';
alter table private.class_spark_writing_drafts add column has_question_answers boolean not null default false,
  add constraint regular_writing_draft_layout check(not has_question_answers or answers is null);
create table private.class_draft_question_answers(
    assignment_id uuid not null,student_id uuid not null,writer_id uuid not null,question_id text not null,answer text not null,
    primary key(assignment_id,student_id,writer_id,question_id),
    foreign key(assignment_id,student_id,writer_id) references private.class_spark_writing_drafts on delete cascade
);
alter table private.class_draft_question_answers enable row level security;
revoke all on private.class_draft_question_answers from public,anon,authenticated;

create function private.class_draft_answer_map_v2(d private.class_spark_writing_drafts)
returns jsonb language sql stable strict set search_path='' as $map$
    select case when not d.has_question_answers then d.answers else coalesce((
        select jsonb_object_agg(p.question_id,p.answer) from private.class_draft_question_answers p
          where p.assignment_id=d.assignment_id and p.student_id=d.student_id and p.writer_id=d.writer_id
    ),'{}'::jsonb) end;
$map$;
revoke all on function private.class_draft_answer_map_v2(private.class_spark_writing_drafts) from public,anon,authenticated;
create function private.drop_resolved_class_draft_parts_v1() returns trigger language plpgsql security definer set search_path='' as $clean$
begin
    delete from private.class_draft_question_answers p
    where p.assignment_id=old.assignment_id and p.student_id=old.student_id and p.writer_id=old.writer_id;
    return null;
end;
$clean$;
revoke all on function private.drop_resolved_class_draft_parts_v1() from public,anon,authenticated;
create trigger drop_resolved_class_draft_parts after update of has_question_answers on private.class_spark_writing_drafts
    for each row when(old.has_question_answers and not new.has_question_answers) execute function private.drop_resolved_class_draft_parts_v1();

-- Keep each writer branch intact. Unchanged question bodies receive no update.
create function private.set_class_draft_answer_parts_v1(a uuid,u uuid,w uuid,body jsonb)
returns void language plpgsql set search_path='' as $parts$
begin
    insert into private.class_draft_question_answers as p(assignment_id,student_id,writer_id,question_id,answer)
      select a,u,w,e.key,e.value from jsonb_each_text(body) e
      where not exists(select from private.class_draft_question_answers q where (q.assignment_id,q.student_id,q.writer_id,q.question_id)=(a,u,w,e.key) and q.answer=e.value)
      on conflict(assignment_id,student_id,writer_id,question_id) do update set answer=excluded.answer where p.answer is distinct from excluded.answer;
    delete from private.class_draft_question_answers p
      where p.assignment_id=a and p.student_id=u and p.writer_id=w and not body?p.question_id;
end;
$parts$;
revoke all on function private.set_class_draft_answer_parts_v1(uuid,uuid,uuid,jsonb) from public,anon,authenticated;

create or replace function private.class_writing_snapshot_v1(a uuid,u uuid,outcome text)
returns jsonb language sql stable set search_path='' as $$
    select jsonb_build_object('status',outcome,'responseRevision',coalesce(
        (select revision from public.class_assignment_responses where assignment_id=a and student_id=u),0),
        'submitted',(select case when answers is not null and answers<>'{}' then answers else jsonb_build_object('response',response) end from public.class_assignment_responses where assignment_id=a and student_id=u),
        'drafts',coalesce((select jsonb_agg(jsonb_build_object('id',writer_id,'version',version,
            'responseRevision',response_revision,'answers',private.class_draft_answer_map_v2(d)) order by writer_id)
            from private.class_spark_writing_drafts d where assignment_id=a and student_id=u and (answers is not null or has_question_answers)),'[]'::jsonb));
$$;

create or replace function private.save_class_writing_draft_owned_v1(p_expected_user_id uuid,p_assignment_id uuid,p_writer_id uuid,
    p_version bigint,p_edit_id uuid,p_answers jsonb,p_seen jsonb,p_response_revision integer,p_resolve boolean)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
    a uuid:=p_assignment_id; u uuid:=p_expected_user_id; questions jsonb;
    prior private.class_spark_writing_drafts; submitted public.class_assignment_responses;
    stored jsonb; now_revision integer; matches boolean; digest bytea; split boolean;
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
            and d.writer_id=seen.id and d.version=seen.version and (d.answers is not null or d.has_question_answers)))) then
        return private.class_writing_snapshot_v1(a,u,'needs_refresh');
    end if;
    -- A normal edit may continue the one exact version the student opened.
    -- A choice closes only the exact alternatives the student compared.
    update private.class_spark_writing_drafts d set answers=null,has_question_answers=false
    from jsonb_to_recordset(p_seen) seen(id uuid,version bigint)
    where d.assignment_id=a and d.student_id=u and d.writer_id=seen.id and d.version=seen.version
        and d.writer_id<>p_writer_id and (d.answers is not null or d.has_question_answers)
        and (p_resolve or not exists(select from private.class_spark_writing_drafts other
            where other.assignment_id=a and other.student_id=u and (other.answers is not null or other.has_question_answers)
                and other.writer_id not in (d.writer_id,p_writer_id)));
    stored:=p_answers;
    if submitted.revision is not null then
        matches:=private.normalized_writing_draft_v1(p_answers) = case when jsonb_array_length(questions)=0
            then jsonb_build_object('response',submitted.response) else submitted.answers end;
        if matches then stored:=null; end if;
    end if;
    if stored is not null and exists(select from private.class_spark_writing_drafts d where d.assignment_id=a and d.student_id=u
        and d.writer_id<>p_writer_id and private.class_draft_answer_map_v2(d)=stored) then stored:=null; end if;
    split:=stored is not null and jsonb_array_length(questions)>1;
    insert into private.class_spark_writing_drafts(assignment_id,student_id,writer_id,version,edit_id,request_hash,response_revision,answers,has_question_answers)
        values(a,u,p_writer_id,p_version,p_edit_id,digest,p_response_revision,case when not split then stored end,split)
        on conflict(assignment_id,student_id,writer_id) do update set version=excluded.version,edit_id=excluded.edit_id,request_hash=excluded.request_hash,
            response_revision=excluded.response_revision,answers=excluded.answers,has_question_answers=excluded.has_question_answers;
    if split then perform private.set_class_draft_answer_parts_v1(a,u,p_writer_id,stored);end if;
    return private.class_writing_snapshot_v1(a,u,case when p_resolve then 'resolved' else 'saved' end);
end;
$$;

create or replace function private.clear_submitted_class_writing_v1()
returns trigger language plpgsql security definer set search_path='' as $$
declare submitted jsonb;
begin
    -- Losing a source link is maintenance, even if another device has since
    -- written a matching draft. A real submission can still clear its own draft.
    if tg_op='UPDATE' and old.scored_attempt_id is not null and new.scored_attempt_id is null
        and (new.assignment_id,new.student_id,new.revision,new.submitted_at,new.response,new.writing_revision,new.archive_id,new.representation)
        is not distinct from (old.assignment_id,old.student_id,old.revision,old.submitted_at,old.response,old.writing_revision,old.archive_id,old.representation)
        and exists(select from private.class_scored_source_v1(old.scored_attempt_id,old.student_id,old.assignment_id) src
          where jsonb_send(src.choices)=jsonb_send(new.answers)) then return new; end if;
    if not exists(select from private.class_spark_writing_drafts d where d.assignment_id=new.assignment_id and d.student_id=new.student_id
        and (d.answers is not null or d.has_question_answers)) then return new; end if;
    select case when display.answer_map is not null and display.answer_map<>'{}' then display.answer_map
        else jsonb_build_object('response',display.display_text) end into submitted
    from private.class_response_display_v1(new.assignment_id,new.student_id) display;
    update private.class_spark_writing_drafts d set answers=null,has_question_answers=false where d.assignment_id=new.assignment_id and d.student_id=new.student_id
        and (d.answers is not null or d.has_question_answers) and private.normalized_writing_draft_v1(private.class_draft_answer_map_v2(d))=submitted;
    return new;
end;
$$;

do $existing$
declare d private.class_spark_writing_drafts; body jsonb;
begin
    for d in select * from private.class_spark_writing_drafts s where jsonb_typeof(s.answers)='object'
      and (select count(*) from jsonb_object_keys(case when jsonb_typeof(s.answers)='object' then s.answers else '{}' end))>1
      and not exists(select from jsonb_each(case when jsonb_typeof(s.answers)='object' then s.answers else '{}' end) e where jsonb_typeof(e.value)<>'string') for update loop
        body:=d.answers;
        perform private.set_class_draft_answer_parts_v1(d.assignment_id,d.student_id,d.writer_id,body);
        update private.class_spark_writing_drafts set answers=null,has_question_answers=true
          where assignment_id=d.assignment_id and student_id=d.student_id and writer_id=d.writer_id returning * into d;
        if jsonb_send(body)<>jsonb_send(private.class_draft_answer_map_v2(d)) then raise exception 'Draft backfill mismatch';end if;
    end loop;
end;
$existing$;
-- Already scheduled daily maintenance should also visit the new physical answer table.
-- Keep all previously registered targets and the same daily run time.
do $maintenance$
declare j record;
begin
    select jobname,schedule,command into strict j from cron.job where jobname='sparks-daily-class-writing-cleanup';
    if cardinality(string_to_array(j.command,'private.class_spark_writing_drafts'))<>2 then raise exception 'Unexpected daily storage targets';end if;
    perform cron.schedule(j.jobname,j.schedule,replace(j.command,'private.class_spark_writing_drafts','private.class_spark_writing_drafts, private.class_draft_question_answers'));
end;
$maintenance$;

commit;
