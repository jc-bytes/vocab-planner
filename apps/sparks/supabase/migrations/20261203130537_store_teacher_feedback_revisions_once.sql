-- The current row is also its history entry. Move it to the archive only when
-- superseded. Current reads still resolve the reviewer's present display name.
begin;
set local lock_timeout='5s';
lock table private.student_assignment_feedback, private.student_assignment_feedback_history in access exclusive mode;

alter table private.student_assignment_feedback
  add column history_author_name text,
  add column history_time_text text;
alter table private.student_assignment_feedback_history rename to student_feedback_past_revisions;
alter table private.student_feedback_past_revisions
  alter column record drop not null,
  add column note text, add column review_status text, add column response_revision integer,
  add column updated_by uuid, add column updated_at timestamptz,
  add column history_author_name text, add column history_time_text text,
  add constraint feedback_past_representation check (
   (record is not null and note is null and review_status is null and response_revision is null
    and updated_by is null and updated_at is null and history_author_name is null and history_time_text is null)
   or (record is null and note is not null and review_status is not null and updated_by is not null
    and updated_at is not null and history_author_name is not null)
  );

-- JSON produced in another session/time zone can use a different timestamp spelling.
-- Keep the original spelling only when the UTC reconstruction would differ.
create function private.feedback_utc_stamp_v1(stamp timestamptz) returns text
language sql stable set search_path='' set timezone='UTC' as $$ select to_jsonb(stamp) #>> '{}' $$;
create function private.feedback_history_record_v1(school uuid,assignment uuid,student uuid,activity text,
 note text,status text,response_revision integer,revision integer,author uuid,stamp timestamptz,display_name text,stamp_text text)
returns jsonb language sql stable set search_path='' as $$
 select jsonb_build_object('school_id',school,'assignment_id',assignment,'student_id',student,'activity_type',activity,
  'note',note,'review_status',status,'response_revision',response_revision,'revision',revision,'updated_by',author,
  'updated_at',coalesce(stamp_text,private.feedback_utc_stamp_v1(stamp)),'authorName',display_name);
$$;
revoke all on function private.feedback_utc_stamp_v1(timestamptz),
 private.feedback_history_record_v1(uuid,uuid,uuid,text,text,text,integer,integer,uuid,timestamptz,text,text) from public,anon,authenticated;

create or replace function private.student_feedback_json_v1(p_feedback private.student_assignment_feedback)
returns jsonb language sql stable security definer set search_path='' as $$
 select (to_jsonb(p_feedback)-'history_author_name'-'history_time_text') ||
  jsonb_build_object('authorName',coalesce((select nullif(trim(concat_ws(' ',p.first_name,p.last_name)),'')
  from public.profiles p where p.user_id=p_feedback.updated_by),'Teacher'));
$$;

-- The historical JSON column had no shape constraint. Only replace it when
-- all fields, keys, original timestamp and author can be reconstructed exactly.
-- Malformed or novel imports stay intact and remain visible through the same API.
do $$
declare h private.student_feedback_past_revisions; f private.student_assignment_feedback; label text; stamp_text text;
begin
 for h in select * from private.student_feedback_past_revisions loop
  if jsonb_typeof(h.record) is distinct from 'object' or jsonb_typeof(h.record->'authorName') is distinct from 'string' then continue; end if;
  begin
   f:=jsonb_populate_record(null::private.student_assignment_feedback,h.record);
  exception when data_exception then continue;
  end;
  if (f.school_id,f.assignment_id,f.student_id,f.activity_type,f.revision) is distinct from
     (h.school_id,h.assignment_id,h.student_id,h.activity_type,h.revision)
   or f.note is null or f.review_status is null or f.updated_by is null or f.updated_at is null then continue; end if;
  label:=h.record->>'authorName';
  stamp_text:=nullif(h.record->>'updated_at',private.feedback_utc_stamp_v1(f.updated_at));
  if private.feedback_history_record_v1(f.school_id,f.assignment_id,f.student_id,f.activity_type,f.note,f.review_status,
       f.response_revision,f.revision,f.updated_by,f.updated_at,label,stamp_text) is distinct from h.record then continue; end if;
  update private.student_feedback_past_revisions set record=null,note=f.note,review_status=f.review_status,
   response_revision=f.response_revision,updated_by=f.updated_by,updated_at=f.updated_at,history_author_name=label,
   history_time_text=stamp_text where (assignment_id,student_id,activity_type,revision)=(h.assignment_id,h.student_id,h.activity_type,h.revision);
 end loop;
end $$;
-- If current and history disagree about any field, retain both as they were.
with merged as (
 update private.student_assignment_feedback c set history_author_name=h.history_author_name,history_time_text=h.history_time_text
 from private.student_feedback_past_revisions h where h.record is null
 and (c.school_id,c.assignment_id,c.student_id,c.activity_type,c.revision)=(h.school_id,h.assignment_id,h.student_id,h.activity_type,h.revision)
 and (c.note,c.review_status,c.response_revision,c.updated_by,c.updated_at)
 is not distinct from (h.note,h.review_status,h.response_revision,h.updated_by,h.updated_at)
 returning c.assignment_id,c.student_id,c.activity_type,c.revision
)
delete from private.student_feedback_past_revisions h using merged m
where (h.assignment_id,h.student_id,h.activity_type,h.revision)=(m.assignment_id,m.student_id,m.activity_type,m.revision);

create view private.student_assignment_feedback_history with (security_invoker=true) as
 select f.school_id,f.assignment_id,f.student_id,f.activity_type,f.revision,
    private.feedback_history_record_v1(f.school_id,f.assignment_id,f.student_id,f.activity_type,
     f.note,f.review_status,f.response_revision,f.revision,f.updated_by,f.updated_at,f.history_author_name,f.history_time_text) as record
 from private.student_assignment_feedback f where f.history_author_name is not null
 union all
 select h.school_id,h.assignment_id,h.student_id,h.activity_type,h.revision,
   coalesce(h.record,private.feedback_history_record_v1(h.school_id,h.assignment_id,h.student_id,h.activity_type,
    h.note,h.review_status,h.response_revision,h.revision,h.updated_by,h.updated_at,h.history_author_name,h.history_time_text))
 from private.student_feedback_past_revisions h;
revoke all on private.student_assignment_feedback_history,private.student_feedback_past_revisions from public,anon,authenticated;

CREATE OR REPLACE FUNCTION private.save_student_assignment_feedback_v1(p_school_id uuid, p_assignment_id uuid, p_student_id uuid, p_activity_type text, p_note text, p_review_status text, p_response_revision integer, p_expected_revision integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare existing private.student_assignment_feedback; saved private.student_assignment_feedback;
        assignment public.class_assignments; response_revision_number integer; content jsonb;
begin
 if not private.teacher_student_assignment_access(p_school_id,p_student_id,p_assignment_id) then
    raise exception 'Teacher feedback is not available for this student and assignment.' using errcode='42501';
 end if;
 if p_activity_type is null or length(p_activity_type)>80 or p_note is null or length(p_note)>4000
    or p_review_status is null or p_review_status not in ('unreviewed','reviewed','needs_revision')
    or p_expected_revision is null or p_expected_revision<0 then raise exception 'Invalid teacher feedback.'; end if;
 -- Serialize same-assignment review writes, including the first insert.
 select * into assignment from public.class_assignments where id=p_assignment_id for update;
 -- Recheck after waiting for a lock in case authority or membership changed.
 if not private.teacher_student_assignment_access(p_school_id,p_student_id,p_assignment_id) then
    raise exception 'Teacher feedback is not available for this student and assignment.' using errcode='42501';
 end if;
 select * into existing from private.student_assignment_feedback
 where assignment_id=p_assignment_id and student_id=p_student_id and activity_type=p_activity_type;
 if coalesce(existing.revision,0)<>p_expected_revision then
    raise exception 'This review changed. Load the saved note before saving again.' using errcode='40001';
 end if;
 if p_activity_type<>'' then
    select v.student_content into content from private.class_material_versions v where v.id=assignment.version_id;
    if assignment.kind<>'vocabulary' or not (
      coalesce(content#>'{activitySettings,requiredActivities}','[]'::jsonb) ? p_activity_type
      or exists(select 1 from public.student_activity_progress p where p.assignment_id=p_assignment_id and p.user_id=p_student_id and p.activity_type=p_activity_type)
      or exists(select 1 from private.student_activity_attempts t where t.assignment_id=p_assignment_id and t.user_id=p_student_id and t.activity_type=p_activity_type)
    ) then raise exception 'Activity is not part of this student assignment.'; end if;
 end if;
 if assignment.kind='spark' and p_activity_type='' then
    select revision into response_revision_number from private.class_response_records
        where assignment_id=p_assignment_id and student_id=p_student_id for update;
    if p_review_status<>'unreviewed' and response_revision_number is null then raise exception 'A submission is required before review.'; end if;
    if p_review_status<>'unreviewed' and (p_response_revision is null or p_response_revision<>response_revision_number) then
       raise exception 'The student submission changed. Reload its answers before reviewing.' using errcode='40001';
    end if;
 elsif p_review_status<>'unreviewed' then raise exception 'Reading review status is only available for reading submissions.';
 end if;
 -- A malformed imported history can have a revision ahead of the current record.
 -- The old writer would reject a collision with its unique history key.
 if exists(select 1 from private.student_feedback_past_revisions h where (h.assignment_id,h.student_id,h.activity_type,h.revision)
  =(p_assignment_id,p_student_id,p_activity_type,p_expected_revision+1)) then
   raise exception 'This history revision already exists.' using errcode='23505';
 end if;
 if existing.history_author_name is not null then
  insert into private.student_feedback_past_revisions(school_id,assignment_id,student_id,activity_type,revision,
    note,review_status,response_revision,updated_by,updated_at,history_author_name,history_time_text)
   values(existing.school_id,existing.assignment_id,existing.student_id,existing.activity_type,existing.revision,
    existing.note,existing.review_status,existing.response_revision,existing.updated_by,existing.updated_at,
    existing.history_author_name,existing.history_time_text);
 end if;
 insert into private.student_assignment_feedback(school_id,assignment_id,student_id,activity_type,note,
   review_status,response_revision,revision,updated_by,history_author_name,history_time_text)
 values(p_school_id,p_assignment_id,p_student_id,p_activity_type,p_note,p_review_status,
   case when p_review_status<>'unreviewed' then response_revision_number else null end,p_expected_revision+1,auth.uid(),
   coalesce((select nullif(trim(concat_ws(' ',first_name,last_name)),'') from public.profiles where user_id=auth.uid()),'Teacher'),
   nullif(to_jsonb(now()) #>> '{}',private.feedback_utc_stamp_v1(now())))
 on conflict(assignment_id,student_id,activity_type) do update set note=excluded.note,review_status=excluded.review_status,
   response_revision=excluded.response_revision,revision=excluded.revision,updated_by=excluded.updated_by,updated_at=now(),
   history_author_name=excluded.history_author_name,history_time_text=excluded.history_time_text returning * into saved;
 return private.student_feedback_json_v1(saved);
end;
$function$;

-- Keep the existing schedule and its other targets. VACUUM needs the physical relation.
select cron.schedule(jobname,schedule,replace(command,'private.student_assignment_feedback_history','private.student_feedback_past_revisions'))
 from cron.job where jobname='sparks-daily-student-storage-cleanup' and position('private.student_assignment_feedback_history' in command)>0;
commit;
