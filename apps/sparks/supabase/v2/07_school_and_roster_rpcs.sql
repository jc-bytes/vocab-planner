-- Sparks v2 School, Class, Roster, Vocabulary Metadata & Analytics RPCs
-- Completes the teacher/admin surface over the 25-table sparks.* schema.

begin;

create or replace function sparks.v2_my_school_access()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_profile sparks.profiles;
    v_schools jsonb;
begin
    if v_user is null then raise exception 'Authentication required.' using errcode = '42501'; end if;
    select * into v_profile from sparks.profiles where user_id = v_user;

    select coalesce(jsonb_agg(jsonb_build_object(
        'schoolId', s.id,
        'name', s.name,
        'timezone', s.timezone,
        'active', s.active,
        'roleMask', m.role_mask,
        'roles', array_remove(ARRAY[
            case when (m.role_mask & 1) <> 0 then 'student' end,
            case when (m.role_mask & 2) <> 0 then 'teacher' end,
            case when (m.role_mask & 4) <> 0 then 'school_admin' end
        ], null)
    ) order by s.name), '[]'::jsonb)
    into v_schools
    from sparks.school_memberships m
    join sparks.schools s on s.id = m.school_id
    where m.user_id = v_user and m.active;

    return jsonb_build_object(
        'userId', v_user,
        'isPlatformAdmin', coalesce(v_profile.role = 3, false),
        'schools', v_schools
    );
end;
$$;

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
            'schoolId', c.school_id,
            'subjectId', c.subject_id,
            'ownerId', c.owner_id,
            'name', c.name,
            'schoolYear', c.school_year,
            'archived', c.archived,
            'studentCount', (select count(*) from sparks.class_members cm where cm.class_id = c.id and cm.role = 1),
            'createdAt', c.created_at
        ) order by c.school_year desc, c.name)
        from sparks.classes c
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

    return jsonb_build_object(
        'id', v_row.id,
        'schoolId', v_row.school_id,
        'subjectId', v_row.subject_id,
        'name', v_row.name,
        'schoolYear', v_row.school_year
    );
end;
$$;

create or replace function sparks.v2_class_roster(p_class_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
begin
    if v_user is null or not sparks.is_class_teacher(p_class_id, v_user) then
        raise exception 'Only class teachers can read the class roster.' using errcode = '42501';
    end if;

    return coalesce((
        select jsonb_agg(jsonb_build_object(
            'userId', p.user_id,
            'firstName', p.first_name,
            'lastName', p.last_name,
            'email', p.email::text,
            'gradeLevel', p.grade_level,
            'sectionLetter', p.section_letter::text,
            'joinedAt', cm.joined_at
        ) order by p.last_name, p.first_name, p.user_id)
        from sparks.class_members cm
        join sparks.profiles p on p.user_id = cm.user_id
        where cm.class_id = p_class_id and cm.role = 1
    ), '[]'::jsonb);
end;
$$;

create or replace function sparks.v2_list_vocabulary_metadata(p_school_id uuid)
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
    if not exists (
        select 1 from sparks.school_memberships m
        where m.school_id = p_school_id and m.user_id = v_user and m.active
    ) then
        raise exception 'Not a member of this school.' using errcode = '42501';
    end if;

    return coalesce((
        select jsonb_agg(jsonb_build_object(
            'id', m.slug,
            'materialId', m.id,
            'name', m.title,
            'description', m.description,
            'grades', array(select g::text from unnest(m.grades) g),
            'topics', m.topics,
            'subjectSlug', coalesce(m.subject_id::text, 'technology'),
            'assignedDate', coalesce(m.schedule_date::text, ''),
            'trimester', m.trimester,
            'month', m.month,
            'week', m.week,
            'activitySettings', coalesce(m.content -> 'activitySettings', '{}'::jsonb),
            'wordCount', case when jsonb_typeof(m.content -> 'words') = 'array' then jsonb_array_length(m.content -> 'words') else 0 end,
            'contentRevision', m.content_revision,
            'ownerId', m.owner_id,
            'createdAt', m.created_at,
            'updatedAt', m.updated_at
        ) order by m.schedule_date nulls last, m.title)
        from sparks.materials m
        where m.school_id = p_school_id and m.kind = 1 and m.archived_at is null
    ), '[]'::jsonb);
end;
$$;

create or replace function sparks.v2_withdraw_assignment(p_assignment_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_class_id uuid;
begin
    if v_user is null then raise exception 'Authentication required.' using errcode = '42501'; end if;
    select class_id into v_class_id from sparks.assignments where id = p_assignment_id;
    if v_class_id is null or not sparks.is_class_teacher(v_class_id, v_user) then
        raise exception 'Only class teachers can withdraw assignments.' using errcode = '42501';
    end if;

    update sparks.assignments
    set withdrawn = true, updated_at = now()
    where id = p_assignment_id;
end;
$$;

create or replace function sparks.v2_get_teacher_dashboard_analytics(
    p_school_id uuid,
    p_grade smallint default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_result jsonb;
begin
    if v_user is null or not sparks.is_school_teacher(p_school_id, v_user) then
        raise exception 'Only school teachers can read analytics.' using errcode = '42501';
    end if;

    with school_students as (
        select p.user_id, p.grade_level, coalesce(w.coins, 0) as coins
        from sparks.school_memberships m
        join sparks.profiles p on p.user_id = m.user_id
        left join sparks.student_wallets w on w.user_id = p.user_id
        where m.school_id = p_school_id and m.active and p.role = 1
          and (p_grade is null or p.grade_level = p_grade)
    ),
    active_ids as (
        select distinct sa.user_id
        from sparks.student_assignments sa
        join school_students s on s.user_id = sa.user_id
        join sparks.activity_progress ap on ap.student_assignment_id = sa.id
    )
    select jsonb_build_object(
        'totalStudents', (select count(*) from school_students),
        'activeStudents', (select count(*) from active_ids),
        'averageCoins', coalesce((select round(avg(coins))::int from school_students), 0),
        'availableGrades', coalesce((
            select jsonb_agg(distinct grade_level::text order by grade_level::text)
            from school_students where grade_level is not null
        ), '[]'::jsonb)
    ) into v_result;

    return v_result;
end;
$$;

grant execute on function
    sparks.v2_my_school_access(),
    sparks.v2_list_teaching_classes(uuid),
    sparks.v2_create_teaching_class(uuid, uuid, text, smallint),
    sparks.v2_class_roster(uuid),
    sparks.v2_list_vocabulary_metadata(uuid),
    sparks.v2_withdraw_assignment(uuid),
    sparks.v2_get_teacher_dashboard_analytics(uuid, smallint)
to authenticated;

commit;
