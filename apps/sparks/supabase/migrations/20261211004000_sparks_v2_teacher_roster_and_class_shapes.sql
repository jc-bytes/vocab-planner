-- Sparks v2: Fix teacher roster, teaching class canTeach, class teachers user_id,
-- assignment results array shape, and vocabulary gradebook { assignments, students } contract.

begin;

-- ============================================================================
-- 1. v2_class_roster: include studentId and name alongside v2 profile fields
-- ============================================================================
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
            'studentId', p.user_id,
            'userId', p.user_id,
            'name', coalesce(nullif(trim(concat_ws(' ', p.first_name, p.last_name)), ''), p.email::text, 'Student'),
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

-- ============================================================================
-- 2. v2_list_teaching_classes & v2_create_teaching_class: include canTeach
-- ============================================================================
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
            'canTeach', (
                c.owner_id = v_user
                or exists (
                    select 1 from sparks.class_members cm
                    where cm.class_id = c.id and cm.user_id = v_user and cm.role = 2
                )
            ),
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
        'canTeach', true,
        'student_count', 0,
        'studentCount', 0,
        'created_at', v_row.created_at,
        'createdAt', v_row.created_at
    );
end;
$$;

-- ============================================================================
-- 3. v2_get_class_teachers: include user_id for Manage Teachers matching
-- ============================================================================
create or replace function sparks.v2_get_class_teachers(p_class_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
begin
    if v_actor is null or not sparks.is_class_teacher(p_class_id, v_actor) then
        raise exception 'Not authorized to list class teachers.' using errcode = '42501';
    end if;
    return coalesce((
        select jsonb_agg(jsonb_build_object(
            'teacherId', p.user_id,
            'userId', p.user_id,
            'user_id', p.user_id,
            'email', p.email::text,
            'firstName', p.first_name,
            'lastName', p.last_name,
            'active', true,
            'isOwner', (c.owner_id = p.user_id)
        ) order by p.last_name, p.first_name)
        from sparks.class_members cm
        join sparks.classes c on c.id = cm.class_id
        join sparks.profiles p on p.user_id = cm.user_id
        where cm.class_id = p_class_id and cm.role = 2
    ), '[]'::jsonb);
end;
$$;

-- ============================================================================
-- 4. v2_assignment_results: return flat per-activity array for assignmentResultRows
-- ============================================================================
create or replace function sparks.v2_assignment_results(p_assignment_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
    v_asgn sparks.assignments;
begin
    select * into v_asgn from sparks.assignments where id = p_assignment_id;
    if not found or not sparks.is_class_teacher(v_asgn.class_id, v_actor) then
        raise exception 'Not authorized to view assignment results.' using errcode = '42501';
    end if;

    return coalesce((
        select jsonb_agg(jsonb_build_object(
            'studentId', sa.user_id,
            'name', coalesce(nullif(trim(concat_ws(' ', p.first_name, p.last_name)), ''), p.email::text, 'Student'),
            'activity', sparks.activity_type_name(ap.activity_type_id),
            'score', ap.score,
            'accuracy', ap.best_accuracy,
            'complete', ap.is_complete,
            'verified', ap.verified,
            'updatedAt', coalesce(ap.updated_at, ap.last_played_at)
        ) order by p.last_name, p.first_name, ap.activity_type_id)
        from sparks.student_assignments sa
        join sparks.activity_progress ap on ap.student_assignment_id = sa.id
        join sparks.profiles p on p.user_id = sa.user_id
        where sa.assignment_id = p_assignment_id
    ), '[]'::jsonb);
end;
$$;

-- ============================================================================
-- 5. v2_teacher_class_gradebook: return { assignments, students } contract
-- ============================================================================
create or replace function sparks.v2_teacher_class_gradebook(
    p_school_id uuid,
    p_class_id uuid,
    p_from date default null,
    p_to date default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
    v_zone text;
    v_from date := coalesce(p_from, date '2020-01-01');
    v_to date := coalesce(p_to, current_date + 365);
    v_assignments jsonb;
    v_students jsonb;
begin
    if v_actor is null or not exists (
        select 1 from sparks.classes c
        where c.id = p_class_id
          and c.school_id = p_school_id
          and sparks.is_class_teacher(c.id, v_actor)
    ) then
        raise exception 'Class gradebook unavailable.' using errcode = '42501';
    end if;
    if v_from > v_to then
        raise exception 'Invalid gradebook date range.' using errcode = '22023';
    end if;

    select coalesce(s.timezone, 'America/Panama') into v_zone
    from sparks.schools s where s.id = p_school_id;

    with selected as materialized (
        select
            a.id,
            a.title,
            a.release_at,
            a.due_at,
            mb.student_content,
            coalesce(a.grading_config, mb.student_content#>'{activitySettings,grading}', '{}'::jsonb) as raw_grading,
            coalesce((a.grading_config->>'revision')::integer, 0) as revision
        from sparks.assignments a
        join sparks.material_bodies mb on mb.id = a.body_id
        where a.class_id = p_class_id
          and a.school_id = p_school_id
          and a.kind = 1
          and not a.withdrawn
          and a.release_at <= now()
          and a.release_at >= (v_from::timestamp at time zone v_zone)
          and a.release_at < ((v_to + 1)::timestamp at time zone v_zone)
          and coalesce(mb.student_content#>>'{activitySettings,retiredWeeklySet}', 'false') <> 'true'
    ), normalized as materialized (
        select
            s.id,
            s.title,
            s.release_at,
            s.due_at,
            s.revision,
            s.student_content,
            jsonb_build_object(
                'enabled', coalesce((s.raw_grading->>'enabled')::boolean, false),
                'maxPoints', greatest(1, coalesce((s.raw_grading->>'maxPoints')::numeric, 100)),
                'bonusEnabled', coalesce((s.raw_grading->>'bonusEnabled')::boolean, false),
                'bonusPointsPerActivity', greatest(0, coalesce((s.raw_grading->>'bonusPointsPerActivity')::numeric, 0)),
                'maxBonusPoints', greatest(0, coalesce((s.raw_grading->>'maxBonusPoints')::numeric, 0)),
                'allowAboveMax', coalesce((s.raw_grading->>'allowAboveMax')::boolean, false)
            ) as grading
        from selected s
    ), latest as materialized (
        select distinct on (gp.assignment_id) gp.*
        from sparks.grade_publications gp
        join normalized a on a.id = gp.assignment_id
        where gp.school_id = p_school_id
        order by gp.assignment_id, gp.published_at desc, gp.id desc
    ), credits as materialized (
        select * from sparks.assignment_replacement_credits_for_assignments(array(select id from normalized))
    )
    select
        coalesce((
            select jsonb_agg(jsonb_build_object(
                'id', a.id,
                'title', a.title,
                'releaseAt', a.release_at,
                'dueAt', a.due_at,
                'grading', a.grading,
                'revision', a.revision,
                'publishedAt', lp.published_at
            ) order by a.release_at, a.id)
            from normalized a
            left join latest lp on lp.assignment_id = a.id
        ), '[]'::jsonb),
        coalesce((
            select jsonb_agg(jsonb_build_object(
                'studentId', cm.user_id,
                'name', coalesce(nullif(trim(concat_ws(' ', p.first_name, p.last_name)), ''), p.email::text, 'Student'),
                'email', p.email::text,
                'grades', coalesce((
                    select jsonb_agg(
                        case
                            when not (a.grading->>'enabled')::boolean then
                                jsonb_build_object(
                                    'assignmentId', a.id,
                                    'enabled', false,
                                    'status', 'ungraded',
                                    'grading', a.grading,
                                    'published', case when pg.breakdown is not null then pg.breakdown || jsonb_build_object('publishedAt', lp.published_at) else null end
                                )
                            when coalesce(jsonb_typeof(a.student_content#>'{activitySettings,requiredActivities}'), 'null') <> 'array' then
                                jsonb_build_object(
                                    'assignmentId', a.id,
                                    'enabled', true,
                                    'status', 'unavailable',
                                    'grading', a.grading,
                                    'published', case when pg.breakdown is not null then pg.breakdown || jsonb_build_object('publishedAt', lp.published_at) else null end
                                )
                            else
                                (
                                    select jsonb_build_object(
                                        'assignmentId', a.id,
                                        'enabled', true,
                                        'status', case when calc.req_total > 0 then 'graded' else 'unavailable' end,
                                        'requiredCount', calc.req_total,
                                        'requiredCompleted', calc.req_done,
                                        'additionalCount', calc.extra_done,
                                        'additionalCompleted', calc.extra_done,
                                        'basePoints', calc.base_pts,
                                        'bonusPoints', calc.bonus_pts,
                                        'rawBonusPoints', calc.raw_bonus,
                                        'bonusLimited', calc.bonus_pts < calc.raw_bonus,
                                        'earnedPoints', calc.earned_pts,
                                        'maxPoints', calc.max_pts,
                                        'percent', case when calc.max_pts > 0 then round((calc.earned_pts / calc.max_pts) * 100, 2) else null end,
                                        'grading', a.grading,
                                        'activities', calc.activities,
                                        'published', case when pg.breakdown is not null then pg.breakdown || jsonb_build_object('publishedAt', lp.published_at) else null end
                                    )
                                    from (
                                        select
                                            req_total,
                                            req_done,
                                            extra_done,
                                            max_pts,
                                            base_pts,
                                            raw_bonus,
                                            case
                                                when (a.grading->>'allowAboveMax')::boolean then least(raw_bonus, max_bonus)
                                                else least(least(raw_bonus, max_bonus), greatest(0, max_pts - base_pts))
                                            end as bonus_pts,
                                            base_pts + case
                                                when (a.grading->>'allowAboveMax')::boolean then least(raw_bonus, max_bonus)
                                                else least(least(raw_bonus, max_bonus), greatest(0, max_pts - base_pts))
                                            end as earned_pts,
                                            activities
                                        from (
                                            select
                                                count(*) filter (where act.required) as req_total,
                                                count(*) filter (where act.required and act.complete) as req_done,
                                                count(*) filter (where not act.required and act.complete) as extra_done,
                                                (a.grading->>'maxPoints')::numeric as max_pts,
                                                (a.grading->>'maxBonusPoints')::numeric as max_bonus,
                                                case when count(*) filter (where act.required) > 0
                                                    then round(((count(*) filter (where act.required and act.complete))::numeric / (count(*) filter (where act.required))::numeric) * (a.grading->>'maxPoints')::numeric, 2)
                                                    else 0::numeric
                                                end as base_pts,
                                                case when (a.grading->>'bonusEnabled')::boolean
                                                    then (count(*) filter (where not act.required and act.complete))::numeric * (a.grading->>'bonusPointsPerActivity')::numeric
                                                    else 0::numeric
                                                end as raw_bonus,
                                                coalesce(jsonb_agg(jsonb_build_object(
                                                    'activityType', act.activity_type,
                                                    'required', act.required,
                                                    'complete', act.complete,
                                                    'points', case
                                                        when act.required and act.complete then null
                                                        when not act.required and act.complete and (a.grading->>'bonusEnabled')::boolean then (a.grading->>'bonusPointsPerActivity')::numeric
                                                        else 0
                                                    end
                                                ) order by act.activity_type), '[]'::jsonb) as activities
                                            from (
                                                select
                                                    t.activity_type,
                                                    t.required,
                                                    sparks.class_vocabulary_completion_status(
                                                        ap.verified, ap.is_complete, ap.score, cr.student_id is not null
                                                    ) is not null as complete
                                                from (
                                                    select distinct val as activity_type, true as required
                                                    from jsonb_array_elements_text(a.student_content#>'{activitySettings,requiredActivities}') val
                                                    union
                                                    select sparks.activity_type_name(ap2.activity_type_id) as activity_type, false as required
                                                    from sparks.student_assignments sa2
                                                    join sparks.activity_progress ap2 on ap2.student_assignment_id = sa2.id
                                                    where sa2.assignment_id = a.id
                                                      and sa2.user_id = cm.user_id
                                                      and not exists (
                                                          select 1 from jsonb_array_elements_text(a.student_content#>'{activitySettings,requiredActivities}') req
                                                          where req = sparks.activity_type_name(ap2.activity_type_id)
                                                      )
                                                ) t
                                                left join sparks.student_assignments sa on sa.assignment_id = a.id and sa.user_id = cm.user_id
                                                left join sparks.activity_progress ap
                                                  on sa.id is not null and ap.student_assignment_id = sa.id
                                                 and ap.activity_type_id = sparks.activity_type_code(t.activity_type)
                                                left join credits cr
                                                  on cr.assignment_id = a.id and cr.student_id = cm.user_id and cr.activity_type = t.activity_type
                                            ) act
                                        ) base
                                    ) calc
                                )
                        end
                        order by a.release_at, a.id
                    )
                    from normalized a
                    left join latest lp on lp.assignment_id = a.id
                    left join sparks.published_grades pg on pg.publication_id = lp.id and pg.student_id = cm.user_id
                ), '[]'::jsonb)
            ) order by p.last_name, p.first_name, cm.user_id)
            from sparks.class_members cm
            join sparks.profiles p on p.user_id = cm.user_id
            where cm.class_id = p_class_id and cm.role = 1
        ), '[]'::jsonb)
    into v_assignments, v_students;

    return jsonb_build_object('assignments', v_assignments, 'students', v_students);
end;
$$;

commit;
