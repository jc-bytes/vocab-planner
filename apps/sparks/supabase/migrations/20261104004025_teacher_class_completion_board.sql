begin;
-- Page both dimensions before reading evidence. No editable library content,
-- attempt payloads, private notes, or student answer text enters this matrix.
create function private.teacher_class_completion_board_v1(
 p_school_id uuid,p_class_id uuid,p_school_year integer,p_kind text default 'all',p_search text default '',
 p_release_from timestamptz default null,p_release_to timestamptz default null,
 p_student_offset integer default 0,p_student_limit integer default 50,
 p_assignment_offset integer default 0,p_assignment_limit integer default 10
) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare class_row public.teaching_classes; student_count integer; assignment_count integer;
 students_json jsonb; columns_json jsonb; cells_json jsonb;
begin
 select * into class_row from public.teaching_classes c where c.id=p_class_id and c.school_id=p_school_id
  and c.school_year=p_school_year and private.owns_teaching_class(c.id);
 if auth.uid() is null or class_row.id is null then
  raise exception 'Class completion is not available to this teacher.' using errcode='42501';
 end if;
 if p_kind is null or p_kind not in ('all','vocabulary','spark') or p_search is null or length(p_search)>200
  or p_student_offset is null or p_student_offset<0 or p_student_limit is null or p_student_limit<1 or p_student_limit>100
  or p_assignment_offset is null or p_assignment_offset<0 or p_assignment_limit is null or p_assignment_limit<1 or p_assignment_limit>10
  or p_release_from is not null and p_release_to is not null and p_release_from>=p_release_to then
  raise exception 'Invalid class completion page.' using errcode='22023';
 end if;
 with roster as materialized (
  select m.student_id,coalesce(nullif(trim(concat_ws(' ',p.first_name,p.last_name)),''),p.email,'Student') as name,p.email
  from public.class_memberships m join public.school_memberships sm on sm.school_id=p_school_id and sm.user_id=m.student_id and sm.active
  join public.school_member_roles sr on sr.school_id=p_school_id and sr.user_id=m.student_id and sr.role='student'
  left join public.profiles p on p.user_id=m.student_id where m.class_id=p_class_id and m.active
 ), students as materialized (
  select * from roster order by lower(name),student_id offset p_student_offset limit p_student_limit
 ), assignments as materialized (
  select a.*,v.student_content,
   coalesce(v.student_content#>'{activitySettings,retiredWeeklySet}','null'::jsonb) not in ('null'::jsonb,'false'::jsonb,'0'::jsonb,'""'::jsonb) as retired
  from public.class_assignments a join private.class_material_versions v on v.id=a.version_id and v.school_id=p_school_id
  where a.class_id=p_class_id and a.school_id=p_school_id and (p_kind='all' or a.kind=p_kind)
   and (p_search='' or position(lower(p_search) in lower(a.title))>0)
   and (p_release_from is null or a.release_at>=p_release_from) and (p_release_to is null or a.release_at<p_release_to)
 ), columns as materialized (
  select * from assignments order by release_at desc,id desc offset p_assignment_offset limit p_assignment_limit
 ), pairs as materialized (
  select s.student_id,a.id as assignment_id from students s cross join columns a
 ), progress as (
  select x.student_id,x.assignment_id,coalesce(jsonb_agg(jsonb_build_object(
   'activity_type',types.activity_type,'verified',coalesce(p.verified,false),'is_complete',coalesce(p.is_complete,false),
   'score',p.score,'accuracy',p.accuracy,'updated_at',greatest(p.updated_at,t.started_at,t.finished_at)) order by types.activity_type),'[]'::jsonb) as facts
  from pairs x cross join lateral (
   select activity_type from public.student_activity_progress where assignment_id=x.assignment_id and user_id=x.student_id
   union select activity_type from private.student_activity_attempts where assignment_id=x.assignment_id and user_id=x.student_id
  ) types
  left join public.student_activity_progress p on p.assignment_id=x.assignment_id and p.user_id=x.student_id and p.activity_type=types.activity_type
  left join lateral (select started_at,finished_at from private.student_activity_attempts
   where assignment_id=x.assignment_id and user_id=x.student_id and activity_type=types.activity_type order by started_at desc,id desc limit 1) t on true
  group by x.student_id,x.assignment_id
 )
 select (select count(*) from roster),(select count(*) from assignments),
  coalesce((select jsonb_agg(jsonb_build_object('studentId',s.student_id,'name',s.name,'email',s.email,'enrolled',true)
   order by lower(s.name),s.student_id) from students s),'[]'::jsonb),
  coalesce((select jsonb_agg(jsonb_build_object('id',a.id,'title',a.title,'kind',a.kind,'classId',p_class_id,
   'className',class_row.name,'schoolYear',class_row.school_year,'archived',class_row.archived,'versionId',a.version_id,
   'releaseAt',a.release_at,'dueAt',a.due_at,'closeAt',a.close_at,'withdrawn',a.withdrawn,
   'lifecycle',case when a.retired then 'Retired' when a.withdrawn then 'Withdrawn' when class_row.archived then 'Historical'
    when a.release_at>now() then 'Scheduled' when a.close_at<=now() then 'Closed' else 'Available' end,
   'current',not class_row.archived and not a.withdrawn and not a.retired and a.release_at<=now(),
   'content',case when a.kind='vocabulary' then jsonb_build_object('activitySettings',jsonb_build_object(
    'requiredActivities',a.student_content#>'{activitySettings,requiredActivities}','retiredWeeklySet',a.retired))
    else jsonb_build_object('checkMode',coalesce(a.student_content->'checkMode',a.student_content->'check_mode')) end
   ) order by a.release_at desc,a.id desc) from columns a),'[]'::jsonb),
  coalesce((select jsonb_agg(jsonb_build_object('studentId',x.student_id,'assignmentId',x.assignment_id,
   'progress',coalesce(p.facts,'[]'::jsonb),
   'response',case when r.assignment_id is not null then jsonb_build_object('revision',r.revision,'submitted_at',r.submitted_at,
    'evaluation',jsonb_build_object('isComplete',r.evaluation->'isComplete','needsTeacherReview',r.evaluation->'needsTeacherReview')) end,
   'feedback',coalesce((select jsonb_agg(jsonb_build_object('activity_type',f.activity_type,'review_status',f.review_status,
    'response_revision',f.response_revision) order by f.activity_type) from private.student_assignment_feedback f
    where f.assignment_id=x.assignment_id and f.student_id=x.student_id and f.school_id=p_school_id),'[]'::jsonb)
   ) order by x.student_id,x.assignment_id) from pairs x
   left join progress p on p.student_id=x.student_id and p.assignment_id=x.assignment_id
   left join public.class_assignment_responses r on r.assignment_id=x.assignment_id and r.student_id=x.student_id),'[]'::jsonb)
 into student_count,assignment_count,students_json,columns_json,cells_json;
 return jsonb_build_object('class',jsonb_build_object('id',class_row.id,'name',class_row.name,'schoolYear',class_row.school_year,'archived',class_row.archived),
  'students',students_json,'columns',columns_json,'cells',cells_json,'totalStudents',student_count,'totalAssignments',assignment_count,
  'studentOffset',p_student_offset,'studentLimit',p_student_limit,'assignmentOffset',p_assignment_offset,'assignmentLimit',p_assignment_limit,'asOf',now());
end;
$$;
create function public.teacher_class_completion_board_v1(
 p_school_id uuid,p_class_id uuid,p_school_year integer,p_kind text default 'all',p_search text default '',
 p_release_from timestamptz default null,p_release_to timestamptz default null,
 p_student_offset integer default 0,p_student_limit integer default 50,
 p_assignment_offset integer default 0,p_assignment_limit integer default 10
) returns jsonb language sql stable security invoker set search_path='' as $$
 select private.teacher_class_completion_board_v1(p_school_id,p_class_id,p_school_year,p_kind,p_search,p_release_from,p_release_to,
  p_student_offset,p_student_limit,p_assignment_offset,p_assignment_limit);
$$;
revoke all on function private.teacher_class_completion_board_v1(uuid,uuid,integer,text,text,timestamptz,timestamptz,integer,integer,integer,integer),
 public.teacher_class_completion_board_v1(uuid,uuid,integer,text,text,timestamptz,timestamptz,integer,integer,integer,integer) from public,anon,authenticated;
grant execute on function private.teacher_class_completion_board_v1(uuid,uuid,integer,text,text,timestamptz,timestamptz,integer,integer,integer,integer),
 public.teacher_class_completion_board_v1(uuid,uuid,integer,text,text,timestamptz,timestamptz,integer,integer,integer,integer) to authenticated;
commit;
