-- An accepted writing operation and all its readers share one immutable answer.
-- The owner and answer ID survive deleting a retry, a revision or an old retake independently.
begin;
set local lock_timeout='3s';
lock table private.learning_result_receipts, private.learning_result_writing_revisions, private.prepared_answer_archives in share row exclusive mode;
create table private.submitted_timed_answers (
    user_id uuid not null references auth.users on delete cascade,
    id uuid not null,
    answers jsonb not null check(jsonb_typeof(answers)='object'),
    primary key(user_id,id)
);
alter table private.submitted_timed_answers enable row level security;
revoke all on private.submitted_timed_answers from public,anon,authenticated;
create trigger submitted_timed_answers_immutable before update on private.submitted_timed_answers
    for each row execute function private.learning_immutable_row_v1();

-- Older stores used the writing operation's ID as the answer locator.
-- Preserve it as an opaque ID without any dependency on a confirmation.
insert into private.submitted_timed_answers(user_id,id,answers)
    select user_id,operation_id,response->'responses' from private.learning_result_receipts
    where kind='writing' and jsonb_typeof(response->'responses')='object';

drop trigger learning_detach_writing_answers on private.learning_result_receipts;
drop trigger preserve_archived_writing_receipt on private.learning_result_receipts;
drop function private.learning_detach_writing_answers_v1(),private.detach_archived_writing_receipt_v1();
alter table private.learning_result_writing_revisions drop constraint learning_writing_receipt_fk;
-- Assigned FK names in older installs can be truncated by PostgreSQL.
do $archive_fk$
declare k text;
begin
    select conname into strict k from pg_constraint where conrelid='private.prepared_answer_archives'::regclass
        and contype='f' and confrelid='private.learning_result_receipts'::regclass;
    execute format('alter table private.prepared_answer_archives drop constraint %I',k);
end
$archive_fk$;

-- Old short standalone answers were also stored inline. Use the same durable body
-- only when identity, ownership and the stored bytes agree unambiguously.
with candidates as (
    select w.id, min(r.operation_id::text)::uuid as operation_id
    from private.learning_result_writing_revisions w join private.learning_result_receipts r
    on r.user_id=w.user_id and r.kind='writing' and r.response->>'writingRevisionId'=w.id::text
    join private.submitted_timed_answers b on b.user_id=r.user_id and b.id=r.operation_id
    where w.receipt_operation_id is null and jsonb_send(b.answers)=jsonb_send(w.responses)
    group by w.id having count(*)=1
)
update private.learning_result_writing_revisions w set responses='{}',receipt_operation_id=c.operation_id
    from candidates c where w.id=c.id;

alter table private.learning_result_writing_revisions rename column receipt_operation_id to answer_id;
alter table private.prepared_answer_archives rename column receipt_operation_id to answer_id;
alter index private.learning_writing_receipt_idx rename to learning_writing_answer_idx;
alter index private.prepared_answer_archived_receipt rename to prepared_answer_archived_body;
alter table private.learning_result_writing_revisions add constraint learning_writing_body_fk
    foreign key(user_id,answer_id) references private.submitted_timed_answers(user_id,id);
alter table private.prepared_answer_archives add constraint prepared_writing_body_fk
    foreign key(user_id,answer_id) references private.submitted_timed_answers(user_id,id);
alter table private.learning_result_receipts add column writing_answer_id uuid,
    add constraint learning_receipt_writing_body_fk foreign key(user_id,writing_answer_id) references private.submitted_timed_answers(user_id,id),
    add constraint learning_receipt_writing_shape check(writing_answer_id is null or
      (kind='writing' and writing_answer_id=operation_id and not response?'responses'));
-- Most writing replies have four fields. The operation row already has the
-- accepted revision, and the immutable student body owns the words.
create function private.expand_timed_writing_reply_v1(stored jsonb,accepted bigint,answers jsonb)
returns jsonb language sql immutable strict set search_path='' as $f$
    select case when jsonb_typeof(stored)='string' then
        jsonb_build_object('status','saved','writingRevisionId',stored,'legacyRevision',nullif(accepted,0),'responses',answers)
    else stored||jsonb_build_object('responses',answers) end;
$f$;
create function private.pack_timed_writing_reply_v1(reply jsonb,accepted bigint)
returns jsonb language sql immutable strict set search_path='' as $f$
    select case when jsonb_typeof(reply->'writingRevisionId')='string' and length(reply->>'writingRevisionId')=36
        and jsonb_send(private.expand_timed_writing_reply_v1(reply->'writingRevisionId',accepted,reply->'responses'))=jsonb_send(reply)
        then reply->'writingRevisionId' else reply-'responses' end;
$f$;
revoke all on function private.expand_timed_writing_reply_v1(jsonb,bigint,jsonb),
    private.pack_timed_writing_reply_v1(jsonb,bigint) from public,anon,authenticated;
update private.learning_result_receipts r set writing_answer_id=r.operation_id,response=private.pack_timed_writing_reply_v1(r.response,r.accepted_revision)
    from private.submitted_timed_answers b where r.user_id=b.user_id and r.operation_id=b.id and r.kind='writing';

alter table private.learning_result_receipts add constraint writing_answers_are_durable
    check(kind<>'writing' or jsonb_typeof(response->'responses') is distinct from 'object');

drop trigger learning_writing_immutable on private.learning_result_writing_revisions;
drop function private.learning_preserve_writing_revision_v1();
create trigger learning_writing_immutable before update on private.learning_result_writing_revisions
    for each row execute function private.learning_immutable_row_v1();

create or replace function private.learning_writing_answers_v1(revision private.learning_result_writing_revisions)
returns jsonb language plpgsql stable set search_path='' as $reader$
declare body jsonb;
begin
    if revision.answer_id is null then return revision.responses; end if;
    select b.answers into strict body from private.submitted_timed_answers b where b.user_id=revision.user_id and b.id=revision.answer_id;
    return body;
end;
$reader$;

create or replace function private.detach_referenced_preparation_v1() returns trigger language plpgsql security definer set search_path='' as $detach$
begin
    if exists(select from auth.users where id=old.user_id)
      and (exists(select from private.prepare_writing_references where writing_id=old.id)
          or exists(select from private.class_response_records r join public.class_assignments a on a.id=r.assignment_id where r.writing_revision=old.id)) then
        insert into private.prepared_answer_archives(writing_id,user_id,answer_id,answers)
          values(old.id,old.user_id,old.answer_id,case when old.answer_id is null then old.responses end);
        update private.class_response_records set archive_id=old.id,writing_revision=null where writing_revision=old.id;
        update private.prepare_writing_references set archive_id=old.id,writing_id=null where writing_id=old.id;
    end if;
    return old;
end;
$detach$;

-- Read the retry and its words in one statement, even if a retention job is running.
create or replace function private.learning_receipt_v1(owner_id uuid, operation_id uuid, operation_kind text, request_hash text)
returns jsonb language plpgsql set search_path='' as $read$
declare saved record;
begin
    select r.kind,r.request_hash,r.response,r.lesson_key,r.writing_answer_id,r.accepted_revision,b.answers
    into saved from private.learning_result_receipts r left join private.submitted_timed_answers b
      on b.user_id=r.user_id and b.id=r.writing_answer_id
    where r.user_id=owner_id and r.operation_id=learning_receipt_v1.operation_id;
    if not found then return null; end if;
    if saved.kind<>operation_kind or saved.request_hash<>learning_receipt_v1.request_hash then raise exception 'OPERATION_CONFLICT'; end if;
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

-- Keep server-authorized write validation and private student/teacher read permissions in place.
-- Refuse to install against an unexpected prior function body.
do $writers$
declare patch record; body text;
begin
  for patch in select * from (values
  ('private.learning_writing_v1(uuid,uuid,text)'::regprocedure,
   $old$insert into private.learning_result_receipts(user_id,operation_id,kind,request_hash,accepted_revision,response) values(p_expected_user_id,p_operation_id,'writing',request->>'requestHash',coalesce(legacy.revision,0),response);
 -- Assigned work shares its frozen body with the classroom grading view.
 if prepared.assignment_id is not null or pg_column_size(responses)>128 then shared_operation:=p_operation_id;end if;
 insert into private.learning_result_writing_revisions(id,user_id,assignment_id,context_key,spark_id,content_version,predecessor_id,responses,receipt_operation_id)
 values(writing_id,p_expected_user_id,prepared.assignment_id,prepared.context_key,prepared.spark_id,task.canonical_digest,expected,
    case when shared_operation is null then responses else '{}'::jsonb end,shared_operation);$old$,
   $new$insert into private.submitted_timed_answers(user_id,id,answers) values(p_expected_user_id,p_operation_id,responses);
 insert into private.learning_result_writing_revisions(id,user_id,assignment_id,context_key,spark_id,content_version,predecessor_id,responses,answer_id)
 values(writing_id,p_expected_user_id,prepared.assignment_id,prepared.context_key,prepared.spark_id,task.canonical_digest,expected,'{}',p_operation_id);
 insert into private.learning_result_receipts(user_id,operation_id,kind,request_hash,accepted_revision,response,writing_answer_id)
 values(p_expected_user_id,p_operation_id,'writing',request->>'requestHash',coalesce(legacy.revision,0),private.pack_timed_writing_reply_v1(response,coalesce(legacy.revision,0)),p_operation_id);$new$),
  ('private.learning_writing_v1(uuid,uuid,text)'::regprocedure,'writing_id uuid; shared_operation uuid;','writing_id uuid;'),
  ('private.class_response_display_v1(uuid,uuid)'::regprocedure,
   $old$select coalesce(a.answers,receipt.response->'responses') into strict frozen
        from private.prepared_answer_archives a left join private.learning_result_receipts receipt
          on receipt.user_id=a.user_id and receipt.operation_id=a.receipt_operation_id$old$,
   $new$select coalesce(a.answers,b.answers) into strict frozen
        from private.prepared_answer_archives a left join private.submitted_timed_answers b
          on b.user_id=a.user_id and b.id=a.answer_id$new$),
  ('private.expand_referenced_preparation_v1(jsonb)'::regprocedure,
   $old$coalesce(archive.answers,original.response->'responses',private.learning_writing_answers_v1(w))$old$,
   $new$coalesce(archive.answers,original.answers,private.learning_writing_answers_v1(w))$new$),
  ('private.expand_referenced_preparation_v1(jsonb)'::regprocedure,
   $old$left join private.learning_result_receipts original on original.user_id=archive.user_id and original.operation_id=archive.receipt_operation_id$old$,
   $new$left join private.submitted_timed_answers original on original.user_id=archive.user_id and original.id=archive.answer_id$new$)
  ) items(fn,old,new) loop
    body:=pg_get_functiondef(patch.fn);
    if cardinality(string_to_array(body,patch.old))<>2 then raise exception 'Expected one scoped change in %',patch.fn; end if;
    execute replace(body,patch.old,patch.new);
  end loop;
end;
$writers$;

-- A removed retry cannot remove work with even one remaining reference.
-- Run after row removal and lock the body against a concurrent new reference.
create function private.collect_submitted_timed_answer_v1() returns trigger language plpgsql security definer set search_path='' as $gc$
declare target uuid; owner_id uuid;
begin
    owner_id:=old.user_id;
    if tg_table_name='learning_result_receipts' then target:=old.writing_answer_id; else target:=old.answer_id; end if;
    if not exists(select from auth.users u where u.id=owner_id) then return null; end if;
    perform from private.submitted_timed_answers b where b.user_id=owner_id and b.id=target for update;
    delete from private.submitted_timed_answers b where b.user_id=owner_id and b.id=target
      and not exists(select from private.learning_result_writing_revisions w where w.user_id=owner_id and w.answer_id=target)
      and not exists(select from private.prepared_answer_archives a where a.user_id=owner_id and a.answer_id=target)
      and not exists(select from private.learning_result_receipts r where r.user_id=owner_id and r.operation_id=target and r.writing_answer_id=target);
    return null;
end;
$gc$;
revoke all on function private.collect_submitted_timed_answer_v1() from public,anon,authenticated;
create trigger collect_writing_body_after_revision after delete on private.learning_result_writing_revisions
    for each row when(old.answer_id is not null) execute function private.collect_submitted_timed_answer_v1();
create trigger collect_writing_body_after_replay after delete or update of writing_answer_id on private.learning_result_receipts
    for each row when(old.writing_answer_id is not null) execute function private.collect_submitted_timed_answer_v1();
create trigger collect_writing_body_after_archive after delete or update of answer_id on private.prepared_answer_archives
    for each row when(old.answer_id is not null) execute function private.collect_submitted_timed_answer_v1();

-- Whole-table administrative cleanup bypasses row triggers. Retain every body
-- used outside the truncated relation, even if a different app still needs it.
create function private.collect_truncated_timed_answers_v1() returns trigger language plpgsql security definer set search_path='' as $purge$
begin
    if tg_when='BEFORE' then
        if exists(select from private.learning_result_receipts) or exists(select from private.learning_result_writing_revisions)
           or exists(select from private.prepared_answer_archives) then
            raise exception 'Use scoped deletes for submitted timed answers while school records exist';
        end if;
        return null;
    end if;
    delete from private.submitted_timed_answers b
      where not exists(select from private.learning_result_writing_revisions w where w.user_id=b.user_id and w.answer_id=b.id)
      and not exists(select from private.prepared_answer_archives a where a.user_id=b.user_id and a.answer_id=b.id)
      and not exists(select from private.learning_result_receipts r where r.user_id=b.user_id and r.operation_id=b.id and r.writing_answer_id=b.id);
    return null;
end;
$purge$;
revoke all on function private.collect_truncated_timed_answers_v1() from public,anon,authenticated;
create trigger guard_submitted_timed_answer_truncate before truncate on private.submitted_timed_answers
    for each statement execute function private.collect_truncated_timed_answers_v1();
create trigger collect_truncated_writing_bodies after truncate on private.learning_result_writing_revisions
    for each statement execute function private.collect_truncated_timed_answers_v1();
create trigger collect_truncated_writing_bodies after truncate on private.learning_result_receipts
    for each statement execute function private.collect_truncated_timed_answers_v1();
create trigger collect_truncated_writing_bodies after truncate on private.prepared_answer_archives
    for each statement execute function private.collect_truncated_timed_answers_v1();
commit;
