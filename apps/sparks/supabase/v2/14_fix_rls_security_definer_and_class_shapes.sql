-- ============================================================================
-- Sparks v2 — Hotfix 14: SECURITY DEFINER RLS Helpers + Class Selector Shapes
-- Fixes 403 errors on security_invoker views (v_teacher_subjects,
-- v_class_assignments, v_vocabularies, v_weekly_sparks, etc.) caused by
-- RLS helper functions running as INVOKER without SELECT on internal
-- membership tables, and returns full subject + snake_case/camelCase class fields.
-- ============================================================================

begin;

-- 1) Make all RLS helper functions SECURITY DEFINER (set search_path = '')
create or replace function sparks.is_platform_admin(p_user_id uuid default sparks.actor_id())
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
    select exists (
        select 1 from sparks.profiles where user_id = p_user_id and role = 3
    );
$$;

create or replace function sparks.is_school_member(p_school_id uuid, p_user_id uuid default sparks.actor_id())
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
    select exists (
        select 1 from sparks.profiles where user_id = p_user_id and role = 3
    ) or exists (
        select 1 from sparks.school_memberships
        where school_id = p_school_id and user_id = p_user_id and active
    );
$$;

create or replace function sparks.is_school_teacher(p_school_id uuid, p_user_id uuid default sparks.actor_id())
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
    select exists (
        select 1 from sparks.profiles where user_id = p_user_id and role = 3
    ) or exists (
        select 1 from sparks.school_memberships
        where school_id = p_school_id and user_id = p_user_id and active and (role_mask & 6) <> 0
    );
$$;

create or replace function sparks.is_school_admin(p_school_id uuid, p_user_id uuid default sparks.actor_id())
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
    select exists (
        select 1 from sparks.profiles where user_id = p_user_id and role = 3
    ) or exists (
        select 1 from sparks.school_memberships
        where school_id = p_school_id and user_id = p_user_id and active and (role_mask & 4) <> 0
    );
$$;

create or replace function sparks.is_class_teacher(p_class_id uuid, p_user_id uuid default sparks.actor_id())
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
    select exists (
        select 1 from sparks.profiles where user_id = p_user_id and role = 3
    ) or exists (
        select 1 from sparks.classes c
        where c.id = p_class_id
          and (
              c.owner_id = p_user_id
              or exists (
                  select 1 from sparks.class_members cm
                  where cm.class_id = c.id and cm.user_id = p_user_id and cm.role = 2
              )
              or exists (
                  select 1 from sparks.school_memberships sm
                  where sm.school_id = c.school_id and sm.user_id = p_user_id and sm.active and (sm.role_mask & 4) <> 0
              )
          )
    );
$$;

create or replace function sparks.is_class_member(p_class_id uuid, p_user_id uuid default sparks.actor_id())
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
    select exists (
        select 1 from sparks.class_members
        where class_id = p_class_id and user_id = p_user_id
    );
$$;

create or replace function sparks.can_read_student_assignment(p_student_assignment_id bigint, p_user_id uuid default sparks.actor_id())
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
    select exists (
        select 1
        from sparks.student_assignments sa
        join sparks.assignments a on a.id = sa.assignment_id
        where sa.id = p_student_assignment_id
          and (sa.user_id = p_user_id or sparks.is_class_teacher(a.class_id, p_user_id))
    );
$$;

revoke all on function
    sparks.is_platform_admin(uuid),
    sparks.is_school_member(uuid, uuid),
    sparks.is_school_teacher(uuid, uuid),
    sparks.is_school_admin(uuid, uuid),
    sparks.is_class_teacher(uuid, uuid),
    sparks.is_class_member(uuid, uuid),
    sparks.can_read_student_assignment(bigint, uuid)
from public, anon;

grant execute on function
    sparks.actor_id(),
    sparks.is_platform_admin(uuid),
    sparks.is_school_member(uuid, uuid),
    sparks.is_school_teacher(uuid, uuid),
    sparks.is_school_admin(uuid, uuid),
    sparks.is_class_teacher(uuid, uuid),
    sparks.is_class_member(uuid, uuid),
    sparks.can_read_student_assignment(bigint, uuid)
to authenticated, service_role;

-- 2) Rewrite RLS policies cleanly using ONLY those SECURITY DEFINER helpers
drop policy if exists subjects_school_select on sparks.subjects;
create policy subjects_school_select on sparks.subjects
    for select to authenticated
    using (sparks.is_school_member(school_id));

drop policy if exists subjects_teacher_write on sparks.subjects;
create policy subjects_teacher_write on sparks.subjects
    for all to authenticated
    using (sparks.is_school_teacher(school_id))
    with check (sparks.is_school_teacher(school_id));

drop policy if exists materials_school_select on sparks.materials;
create policy materials_school_select on sparks.materials
    for select to authenticated
    using (
        sparks.is_school_teacher(school_id)
        or (sparks.is_school_member(school_id) and archived_at is null and status = 1)
    );

drop policy if exists materials_teacher_write on sparks.materials;
create policy materials_teacher_write on sparks.materials
    for all to authenticated
    using (sparks.is_school_teacher(school_id))
    with check (sparks.is_school_teacher(school_id));

drop policy if exists classes_member_select on sparks.classes;
create policy classes_member_select on sparks.classes
    for select to authenticated
    using (sparks.is_school_teacher(school_id) or sparks.is_class_member(id));

drop policy if exists classes_teacher_update on sparks.classes;
create policy classes_teacher_update on sparks.classes
    for update to authenticated
    using (sparks.is_class_teacher(id))
    with check (sparks.is_class_teacher(id));

drop policy if exists assignments_member_select on sparks.assignments;
create policy assignments_member_select on sparks.assignments
    for select to authenticated
    using (
        sparks.is_class_teacher(class_id)
        or (not withdrawn and release_at <= now() and sparks.is_class_member(class_id))
    );

drop policy if exists student_assignments_member_select on sparks.student_assignments;
create policy student_assignments_member_select on sparks.student_assignments
    for select to authenticated
    using (user_id = sparks.actor_id() or sparks.can_read_student_assignment(id));

drop policy if exists written_submissions_member_select on sparks.written_submissions;
create policy written_submissions_member_select on sparks.written_submissions
    for select to authenticated
    using (sparks.can_read_student_assignment(student_assignment_id));

-- 3) Return complete snake_case + camelCase + nested subject fields for teaching classes
create or replace function sparks.v2_list_teaching_classes(p_school_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
begin
    if v_user is null or not sparks.is_school_teacher(p_school_id, v_user) then
        raise exception 'Only school teachers can list classes.' using errcode = '42501';
    end if;

    return coalesce((
        select jsonb_agg(jsonb_build_object(
            'id', c.id,
            'school_id', c.school_id,
            'schoolId', c.school_id,
            'subject_id', c.subject_id,
            'subjectId', c.subject_id,
            'subject', case when s.id is not null then jsonb_build_object('id', s.id, 'name', s.name, 'slug', s.slug) else null end,
            'subjectName', coalesce(s.name, 'Subject'),
            'owner_id', c.owner_id,
            'ownerId', c.owner_id,
            'name', c.name,
            'school_year', c.school_year,
            'schoolYear', c.school_year,
            'archived', c.archived,
            'student_count', (select count(*) from sparks.class_members cm where cm.class_id = c.id and cm.role = 1),
            'studentCount', (select count(*) from sparks.class_members cm where cm.class_id = c.id and cm.role = 1),
            'created_at', c.created_at,
            'createdAt', c.created_at
        ) order by c.school_year desc, c.name)
        from sparks.classes c
        left join sparks.subjects s on s.id = c.subject_id
        where c.school_id = p_school_id
          and sparks.is_class_teacher(c.id, v_user)
    ), '[]'::jsonb);
end;
$$;

create or replace function sparks.v2_create_teaching_class(
    p_school_id uuid,
    p_subject_id uuid,
    p_name text,
    p_school_year smallint
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_row sparks.classes;
    v_sub sparks.subjects;
begin
    if v_user is null or not sparks.is_school_teacher(p_school_id, v_user) then
        raise exception 'Only school teachers can create classes.' using errcode = '42501';
    end if;

    insert into sparks.classes (school_id, subject_id, owner_id, name, school_year)
    values (p_school_id, p_subject_id, v_user, trim(p_name), p_school_year)
    returning * into v_row;

    insert into sparks.class_members (class_id, user_id, role)
    values (v_row.id, v_user, 2)
    on conflict do nothing;

    select * into v_sub from sparks.subjects where id = v_row.subject_id;

    return jsonb_build_object(
        'id', v_row.id,
        'school_id', v_row.school_id,
        'schoolId', v_row.school_id,
        'subject_id', v_row.subject_id,
        'subjectId', v_row.subject_id,
        'subject', case when v_sub.id is not null then jsonb_build_object('id', v_sub.id, 'name', v_sub.name, 'slug', v_sub.slug) else null end,
        'subjectName', coalesce(v_sub.name, 'Subject'),
        'owner_id', v_row.owner_id,
        'ownerId', v_row.owner_id,
        'name', v_row.name,
        'school_year', v_row.school_year,
        'schoolYear', v_row.school_year,
        'archived', v_row.archived,
        'student_count', 0,
        'studentCount', 0,
        'created_at', v_row.created_at,
        'createdAt', v_row.created_at
    );
end;
$$;

create or replace function sparks.v2_my_teaching_classes()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
begin
    if v_user is null then raise exception 'Authentication required.' using errcode = '42501'; end if;
    return coalesce((
        select jsonb_agg(jsonb_build_object(
            'id', c.id,
            'school_id', c.school_id,
            'schoolId', c.school_id,
            'subject_id', c.subject_id,
            'subjectId', c.subject_id,
            'subject', case when s.id is not null then jsonb_build_object('id', s.id, 'name', s.name, 'slug', s.slug) else null end,
            'subjectName', coalesce(s.name, 'Subject'),
            'teacherName', trim(coalesce(tp.first_name || ' ' || tp.last_name, 'Teacher')),
            'name', c.name,
            'school_year', c.school_year,
            'schoolYear', c.school_year,
            'archived', c.archived,
            'role', case cm.role when 2 then 'teacher' else 'student' end
        ) order by c.school_year desc, c.name)
        from sparks.class_members cm
        join sparks.classes c on c.id = cm.class_id
        left join sparks.subjects s on s.id = c.subject_id
        left join sparks.profiles tp on tp.user_id = c.owner_id
        where cm.user_id = v_user and not c.archived
    ), '[]'::jsonb);
end;
$$;

commit;

notify pgrst, 'reload schema';
