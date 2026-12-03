BEGIN;
SET LOCAL lock_timeout='3s';
DO $$ DECLARE changed text;BEGIN SELECT string_agg(v.signature,', ') INTO changed FROM (VALUES ('private.teacher_class_gradebook_v1(uuid,uuid,date,date)','050eddaf265caf618f4b87f04b893bb6'),('private.teacher_publish_vocabulary_grades_v1(uuid,uuid,integer,uuid)','4ffc31e448b04eade79549a50ecaf89a'),('private.my_class_vocabulary_grades_v1(uuid,uuid)','7726f5673050b4539514c6e52a6094b2'))v(signature,body_md5) LEFT JOIN pg_proc p ON p.oid=to_regprocedure(v.signature) WHERE md5(p.prosrc) IS DISTINCT FROM v.body_md5; IF changed IS NOT NULL THEN RAISE EXCEPTION 'Grading routines changed. Refresh candidate against: %',changed;END IF;END $$;
-- The parent publication is part of the frozen issued record.
ALTER TABLE private.published_vocabulary_grades ADD COLUMN shares_publication_grading boolean NOT NULL DEFAULT false;
CREATE FUNCTION private.grade_has_publication_policy_v1(grade jsonb, policy jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path='' AS $$SELECT coalesce(jsonb_send(grade->'grading')=jsonb_send(policy),false)$$;
REVOKE ALL ON FUNCTION private.grade_has_publication_policy_v1(jsonb,jsonb) FROM public,anon,authenticated;
UPDATE private.published_vocabulary_grades g SET grade=g.grade-'grading',shares_publication_grading=true
FROM private.vocabulary_grade_publications p WHERE p.id=g.publication_id AND private.grade_has_publication_policy_v1(g.grade,p.grading);
ALTER TABLE private.published_vocabulary_grades ADD CONSTRAINT stored_grade_policy_once CHECK(NOT shares_publication_grading OR NOT (grade ? 'grading'));
CREATE FUNCTION private.published_grade_with_policy_v1(g private.published_vocabulary_grades,p private.vocabulary_grade_publications) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path='' AS $$ SELECT CASE WHEN ($1).shares_publication_grading THEN ($1).grade||jsonb_build_object('grading',($2).grading) ELSE ($1).grade END $$;
REVOKE ALL ON FUNCTION private.published_grade_with_policy_v1(private.published_vocabulary_grades,private.vocabulary_grade_publications) FROM public,anon,authenticated;
CREATE FUNCTION private.reject_published_policy_change_v1() RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$ BEGIN RAISE EXCEPTION 'Published grading rules are frozen. Publish a new revision.' USING ERRCODE='55000'; END $$;
REVOKE ALL ON FUNCTION private.reject_published_policy_change_v1() FROM public,anon,authenticated;
CREATE TRIGGER freeze_published_grading_policy BEFORE UPDATE OF grading ON private.vocabulary_grade_publications FOR EACH ROW WHEN(jsonb_send(OLD.grading) IS DISTINCT FROM jsonb_send(NEW.grading)) EXECUTE FUNCTION private.reject_published_policy_change_v1();

CREATE OR REPLACE FUNCTION private.teacher_class_gradebook_v1(p_school_id uuid, p_class_id uuid, p_from date, p_to date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare zone text; assignments jsonb; students jsonb;
begin
    if auth.uid() is null or not exists(select 1 from public.teaching_classes where id=p_class_id and school_id=p_school_id and private.owns_teaching_class(id)) then
        raise exception 'Class gradebook unavailable.' using errcode='42501'; end if;
    if p_from is null or p_to is null or p_from>p_to then raise exception 'Invalid gradebook date range.' using errcode='22023'; end if;
    select timezone into zone from public.schools where id=p_school_id;
    with selected as materialized (
        select a.id,a.title,a.release_at,a.due_at,a.version_id,
            private.normalize_vocabulary_grading_v1(coalesce(s.config,v.student_content#>'{activitySettings,grading}')) as grading,
            coalesce(s.revision,0) as revision
        from public.class_assignments a join private.class_material_versions v on v.id=a.version_id
        left join private.assignment_vocabulary_grading s on s.assignment_id=a.id
        where a.class_id=p_class_id and a.school_id=p_school_id and a.kind='vocabulary' and not a.withdrawn and a.release_at<=now()
          and a.release_at >= (p_from::timestamp at time zone zone) and a.release_at < ((p_to+1)::timestamp at time zone zone)
          and coalesce(v.student_content#>>'{activitySettings,retiredWeeklySet}','false')<>'true'
    ), latest as materialized (
        select distinct on(p.assignment_id) p.* from private.vocabulary_grade_publications p join selected a on a.id=p.assignment_id
        order by p.assignment_id,p.settings_revision desc
    )
    select coalesce((select jsonb_agg(jsonb_build_object('id',a.id,'title',a.title,'releaseAt',a.release_at,'dueAt',a.due_at,
            'grading',a.grading,'revision',a.revision,'publishedAt',p.published_at) order by a.release_at,a.id) from selected a left join latest p on p.assignment_id=a.id),'[]'::jsonb),
        coalesce((select jsonb_agg(jsonb_build_object('studentId',m.student_id,'name',trim(concat_ws(' ',profile.first_name,profile.last_name)),
            'email',profile.email,'grades',coalesce((select jsonb_agg(private.vocabulary_assignment_grade_v1(a.id,m.student_id,a.grading)||jsonb_build_object('published',
                case when g.grade is not null then private.published_grade_with_policy_v1(g,p)||jsonb_build_object('publishedAt',p.published_at) else null end) order by a.release_at,a.id)
                from selected a left join latest p on p.assignment_id=a.id
                left join private.published_vocabulary_grades g on g.publication_id=p.id and g.student_id=m.student_id),'[]'::jsonb)) order by profile.last_name,profile.first_name,m.student_id)
            from public.class_memberships m join public.profiles profile on profile.user_id=m.student_id where m.class_id=p_class_id and m.active),'[]'::jsonb)
    into assignments,students;
    return jsonb_build_object('assignments',assignments,'students',students);
end;
$function$
;

CREATE OR REPLACE FUNCTION private.my_class_vocabulary_grades_v1(p_school_id uuid, p_class_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare result jsonb;
begin
    if auth.uid() is null or not exists(select 1 from public.teaching_classes c where c.id=p_class_id and c.school_id=p_school_id and private.is_class_member(c.id)) then
        raise exception 'Class grades unavailable.' using errcode='42501'; end if;
    with latest as (
        select distinct on(p.assignment_id) p.*
        from private.vocabulary_grade_publications p join public.class_assignments a on a.id=p.assignment_id
        where a.class_id=p_class_id and a.school_id=p_school_id and not a.withdrawn and a.release_at<=now()
        order by p.assignment_id,p.settings_revision desc
    )
    select coalesce(jsonb_agg(private.published_grade_with_policy_v1(g,p)||jsonb_build_object('assignmentId',a.id,'title',a.title,'publishedAt',p.published_at) order by a.release_at,a.id),'[]'::jsonb)
    into result from latest p join public.class_assignments a on a.id=p.assignment_id
    join private.published_vocabulary_grades g on g.publication_id=p.id and g.student_id=auth.uid()
    where g.grade->'enabled'='true'::jsonb;
    return jsonb_build_object('grades',result);
end;
$function$
;

CREATE OR REPLACE FUNCTION private.teacher_publish_vocabulary_grades_v1(p_school_id uuid, p_assignment_id uuid, p_expected_revision integer, p_expected_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare assignment public.class_assignments; cfg jsonb; revision integer; publication uuid; published timestamptz:=now(); student uuid; grade jsonb; count integer:=0;
begin
    if p_expected_user_id is null or auth.uid() is distinct from p_expected_user_id then raise exception 'Teacher account changed. Reload before grading.' using errcode='42501'; end if;
    select * into assignment from public.class_assignments where id=p_assignment_id and school_id=p_school_id and kind='vocabulary';
    if not found then raise exception 'Vocabulary grading unavailable.' using errcode='42501'; end if;
    perform 1 from public.schools where id=p_school_id for share;
    perform 1 from public.teaching_classes where id=assignment.class_id for update;
    if not private.owns_teaching_class(assignment.class_id) then raise exception 'Vocabulary grading unavailable.' using errcode='42501'; end if;
    if assignment.withdrawn or assignment.release_at>now() then raise exception 'Only released, current assignments can have published grades.' using errcode='22023'; end if;
    select s.config,s.revision into cfg,revision from private.assignment_vocabulary_grading s where s.assignment_id=p_assignment_id for update;
    if p_expected_revision is null or p_expected_revision<>coalesce(revision,0) then raise exception 'Grading settings changed. Reload before publishing.' using errcode='40001'; end if;
    if cfg is null then select v.student_content#>'{activitySettings,grading}' into cfg from private.class_material_versions v where v.id=assignment.version_id; end if;
    cfg:=private.normalize_vocabulary_grading_v1(cfg); revision:=coalesce(revision,0)+1;
    -- Check even an empty class before recording a publication of an invalid recipe.
    grade:=private.vocabulary_assignment_grade_v1(p_assignment_id,null,cfg);
    if grade->>'status'='unavailable' then raise exception 'Grades cannot be published: %',grade->>'reason' using errcode='22023'; end if;
    insert into private.assignment_vocabulary_grading(assignment_id,school_id,config,revision,updated_by)
    values(p_assignment_id,p_school_id,cfg,revision,auth.uid()) on conflict(assignment_id) do update
    set config=excluded.config,revision=excluded.revision,updated_by=excluded.updated_by,updated_at=published;
    insert into private.vocabulary_grade_publications(assignment_id,school_id,settings_revision,grading,published_by,published_at)
    values(p_assignment_id,p_school_id,revision,cfg,auth.uid(),published) returning id into publication;
    for student in select m.student_id from public.class_memberships m where m.class_id=assignment.class_id and m.active order by m.student_id loop
        grade:=private.vocabulary_assignment_grade_v1(p_assignment_id,student,cfg);
        insert into private.published_vocabulary_grades(publication_id,student_id,grade,shares_publication_grading)
        select publication,student,case when matched then grade-'grading' else grade end,matched
        from (select private.grade_has_publication_policy_v1(grade,cfg) as matched) policy;
        count:=count+1;
    end loop;
    return jsonb_build_object('assignmentId',p_assignment_id,'revision',revision,'publishedAt',published,'students',count);
end;
$function$
;

-- Preserve the original trusted entry points if maintenance ran as another owner.
-- This grants EXECUTE only to the effective role of the routine that calls each helper.
do $grade_owners$
declare link record;
begin
 for link in select distinct v.helper,o.rolname,c.prosecdef
 from (values
  ('private.published_grade_with_policy_v1(private.published_vocabulary_grades,private.vocabulary_grade_publications)'::regprocedure,'private.my_class_vocabulary_grades_v1(uuid,uuid)'::regprocedure),
  ('private.published_grade_with_policy_v1(private.published_vocabulary_grades,private.vocabulary_grade_publications)'::regprocedure,'private.teacher_class_gradebook_v1(uuid,uuid,date,date)'::regprocedure),
  ('private.grade_has_publication_policy_v1(jsonb,jsonb)'::regprocedure,'private.teacher_publish_vocabulary_grades_v1(uuid,uuid,integer,uuid)'::regprocedure)
 ) v(helper,caller) join pg_proc c on c.oid=v.caller join pg_roles o on o.oid=c.proowner loop
  if not link.prosecdef or link.rolname in('anon','authenticated','service_role','authenticator') then
    raise exception 'Unexpected grading entry-point ownership. Review helper privileges before applying.';
  end if;
  if not has_function_privilege(link.rolname,link.helper,'execute') then
    execute format('grant execute on function %s to %I',link.helper,link.rolname);
  end if;
 end loop;
end $grade_owners$;

NOTIFY pgrst, 'reload schema';
COMMIT;
