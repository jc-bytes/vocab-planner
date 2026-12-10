-- Sparks v1 -> v2 Idempotent Data Migration
-- Verified against exact live production column names.
-- Copies all accounts, schools, classes, memberships, settings, and curriculum
-- (vocabularies + weekly_sparks + topics) into sparks.* while leaving
-- ornament_gallery and extra_app untouched.

begin;

-- 1. Schools + merged school_settings & gamification app_settings
insert into sparks.schools (id, name, timezone, settings, active, created_at, updated_at)
select
    s.id,
    s.name,
    coalesce(s.timezone, 'America/Panama'),
    coalesce((
        select jsonb_object_agg(ss.key, ss.value)
        from public.school_settings ss
        where ss.school_id = s.id
    ), '{}'::jsonb) || coalesce((
        select jsonb_object_agg(a.key, a.value)
        from public.app_settings a
    ), '{}'::jsonb),
    coalesce(s.active, true),
    coalesce(s.created_at, now()),
    now()
from public.schools s
on conflict (id) do nothing;

-- 2. Academic years
insert into sparks.academic_years (school_id, year, label, archived)
select school_id, year::smallint, coalesce(label, year::text), coalesce(archived, false)
from public.school_academic_years
on conflict (school_id, year) do nothing;

-- 3. Profiles (role: 1=student, 2=teacher, 3=platform_admin)
insert into sparks.profiles (
    user_id, role, first_name, last_name, email,
    grade_level, section_letter, must_change_password, created_at, updated_at
)
select
    p.user_id,
    case
        when exists (select 1 from public.platform_admins pa where pa.user_id = p.user_id) then 3::smallint
        when p.role = 'teacher' then 2::smallint
        else 1::smallint
    end,
    coalesce(p.first_name, ''),
    coalesce(p.last_name, ''),
    p.email,
    p.grade_level::smallint,
    nullif(upper(trim(coalesce(p.section_letter, ''))), '')::char(1),
    coalesce(p.must_change_password, false),
    coalesce(p.created_at, now()),
    coalesce(p.updated_at, now())
from public.profiles p
on conflict (user_id) do nothing;

-- 4. School memberships with compact role_mask bitmask (1=student, 2=teacher, 4=school_admin)
insert into sparks.school_memberships (school_id, user_id, role_mask, active, created_at, updated_at)
select
    m.school_id,
    m.user_id,
    greatest(1, coalesce((
        select bit_or(case r.role
            when 'student' then 1
            when 'teacher' then 2
            when 'school_admin' then 4
            else 1
        end)
        from public.school_member_roles r
        where r.school_id = m.school_id and r.user_id = m.user_id
    ), 1))::smallint,
    coalesce(m.active, true),
    coalesce(m.joined_at, now()),
    coalesce(m.updated_at, now())
from public.school_memberships m
where exists (select 1 from sparks.profiles p where p.user_id = m.user_id)
on conflict (school_id, user_id) do nothing;

-- 5. Subjects (from teacher_subjects; backfill null school_id from owner's school)
insert into sparks.subjects (id, school_id, owner_id, slug, name, created_at)
select
    ts.id,
    coalesce(
        ts.school_id,
        (select m.school_id from sparks.school_memberships m where m.user_id = ts.owner_id and m.active limit 1),
        (select s.id from sparks.schools s limit 1)
    ),
    ts.owner_id,
    trim(both '-' from lower(regexp_replace(ts.name, '[^a-zA-Z0-9]+', '-', 'g'))),
    ts.name,
    coalesce(ts.created_at, now())
from public.teacher_subjects ts
on conflict (id) do nothing;

-- 6. Classes
insert into sparks.classes (id, school_id, subject_id, owner_id, name, school_year, archived, created_at)
select
    c.id,
    c.school_id,
    c.subject_id,
    c.owner_id,
    c.name,
    coalesce(c.school_year, extract(year from now())::int)::smallint,
    coalesce(c.archived, false),
    coalesce(c.created_at, now())
from public.teaching_classes c
where exists (select 1 from sparks.schools s where s.id = c.school_id)
  and exists (select 1 from sparks.profiles p where p.user_id = c.owner_id)
on conflict (id) do nothing;

-- 7. Class members (students role=1 + active co-teachers role=2)
insert into sparks.class_members (class_id, user_id, role, joined_at)
select cm.class_id, cm.student_id, 1::smallint, coalesce(cm.joined_at, now())
from public.class_memberships cm
where coalesce(cm.active, true)
  and exists (select 1 from sparks.classes c where c.id = cm.class_id)
  and exists (select 1 from sparks.profiles p where p.user_id = cm.student_id)
on conflict (class_id, user_id) do nothing;

insert into sparks.class_members (class_id, user_id, role, joined_at)
select ct.class_id, ct.teacher_id, 2::smallint, coalesce(ct.assigned_at, now())
from public.class_teachers ct
where coalesce(ct.active, true)
  and exists (select 1 from sparks.classes c where c.id = ct.class_id)
  and exists (select 1 from sparks.profiles p where p.user_id = ct.teacher_id)
on conflict (class_id, user_id) do update set role = 2;

-- 8. Group pair restrictions
insert into sparks.group_pair_restrictions (teacher_id, school_id, student_a_id, student_b_id, created_at)
select
    teacher_id,
    school_id,
    least(student_a_id, student_b_id),
    greatest(student_a_id, student_b_id),
    coalesce(created_at, now())
from public.teacher_group_pair_restrictions
where student_a_id <> student_b_id
on conflict do nothing;

-- 9. Materials: Vocabularies (kind = 1) + their topics
insert into sparks.materials (
    school_id, owner_id, subject_id, slug, kind, title, description,
    grades, topics, schedule_date, trimester, month, week, status,
    content, content_revision, created_at, updated_at, archived_at
)
select
    v.school_id,
    v.owner_id,
    v.teacher_subject_id,
    v.id,
    1::smallint,
    coalesce(v.name, ''),
    coalesce(v.description, ''),
    coalesce((select array_agg(g::smallint) from unnest(v.grades) g where g ~ '^[0-9]+$'), '{}'::smallint[]),
    coalesce((
        select array_agg(distinct topic_item order by topic_item)
        from public.library_material_topics t, unnest(t.topics) as topic_item
        where t.school_id = v.school_id and t.vocabulary_id = v.id
    ), '{}'::text[]),
    v.assigned_date,
    coalesce(v.trimester, ''),
    coalesce(v.month, ''),
    v.week::smallint,
    case when v.archived_at is not null then 2::smallint else 1::smallint end,
    jsonb_build_object(
        'words', coalesce(v.words, '[]'::jsonb),
        'activitySettings', coalesce(v.activity_settings, '{}'::jsonb)
    ),
    greatest(1, coalesce(v.content_revision, 1)),
    coalesce(v.created_at, now()),
    coalesce(v.updated_at, now()),
    v.archived_at
from public.vocabularies v
where exists (select 1 from sparks.schools s where s.id = v.school_id)
on conflict (school_id, slug) do nothing;

-- 10. Materials: Weekly Sparks (kind = 2) + their topics
insert into sparks.materials (
    school_id, owner_id, subject_id, slug, kind, title, description,
    grades, topics, schedule_date, status, content, content_revision,
    created_at, updated_at
)
select
    w.school_id,
    w.owner_id,
    w.teacher_subject_id,
    'spark:' || w.id,
    2::smallint,
    coalesce(w.title, ''),
    '',
    coalesce((select array_agg(g::smallint) from unnest(w.target_grades) g where g ~ '^[0-9]+$'), '{}'::smallint[]),
    coalesce((
        select array_agg(distinct topic_item order by topic_item)
        from public.library_material_topics t, unnest(t.topics) as topic_item
        where t.school_id = w.school_id and t.spark_id = w.id
    ), '{}'::text[]),
    w.scheduled_date,
    case w.status when 'draft' then 0::smallint when 'archived' then 2::smallint else 1::smallint end,
    jsonb_build_object(
        'sparkType', coalesce(w.spark_type, 'cool_fact'),
        'sparkText', coalesce(w.spark_text, ''),
        'whyItMatters', coalesce(w.why_it_matters, ''),
        'question', coalesce(w.question, ''),
        'gradeQuestions', coalesce(w.grade_questions, '{}'::jsonb),
        'checkMode', coalesce(w.check_mode, 'open'),
        'questions', coalesce(w.questions, '[]'::jsonb),
        'sourceTitle', coalesce(w.source_title, ''),
        'sourceUrl', coalesce(w.source_url, '')
    ),
    1,
    coalesce(w.created_at, now()),
    coalesce(w.updated_at, now())
from public.weekly_sparks w
where exists (select 1 from sparks.schools s where s.id = w.school_id)
on conflict (school_id, slug) do nothing;

-- 11. Initialize fresh wallets for every profile (new school year = clean 0 balances)
insert into sparks.student_wallets (user_id)
select user_id from sparks.profiles
on conflict (user_id) do nothing;

commit;
