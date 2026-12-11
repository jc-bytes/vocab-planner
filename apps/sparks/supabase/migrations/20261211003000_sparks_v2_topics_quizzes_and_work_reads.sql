-- Sparks v2: Topic-Based Library (backed by sparks.materials.topics),
-- Teacher Quiz Cloud Drafts & Versions, Spark grade_questions_version compatibility,
-- and v2 classroom work-evidence read RPCs.

begin;

-- ============================================================================
-- 1. Topic-Based Library on sparks.materials.topics
-- ============================================================================
alter table sparks.materials
    add column if not exists topics_revision integer not null default 0 check (topics_revision >= 0);

update sparks.materials
set topics_revision = 1
where topics_revision = 0 and cardinality(topics) > 0;

drop view if exists sparks.v_library_material_topics;
create view sparks.v_library_material_topics
with (security_invoker = true) as
select
    m.id::text as id,
    m.school_id,
    case when m.kind = 1 then m.slug end as vocabulary_id,
    case when m.kind = 2 then regexp_replace(m.slug, '^spark:', '') end as spark_id,
    m.topics,
    m.topics_revision as revision
from sparks.materials m
where m.archived_at is null
  and (cardinality(m.topics) > 0 or m.topics_revision > 0);

grant select on sparks.v_library_material_topics to authenticated, service_role;

create or replace function sparks.v2_save_library_topics(
    p_school_id uuid,
    p_kind text,
    p_material_id text,
    p_topics text[],
    p_expected_revision integer
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
    v_kind smallint;
    v_material sparks.materials;
    v_topic text;
begin
    if v_actor is null or not sparks.is_school_teacher(p_school_id, v_actor) then
        raise exception 'School library unavailable.' using errcode = '42501';
    end if;

    if p_kind = 'vocabulary' then
        v_kind := 1;
    elsif p_kind = 'spark' then
        v_kind := 2;
    else
        raise exception 'Unsupported material type.' using errcode = '22023';
    end if;

    if p_topics is null or cardinality(p_topics) > 12 or p_expected_revision is null or p_expected_revision < 0 then
        raise exception 'Choose up to 12 topics.' using errcode = '22023';
    end if;

    foreach v_topic in array p_topics loop
        if v_topic is null or v_topic <> btrim(v_topic) or length(v_topic) not between 1 and 60 then
            raise exception 'Topics must contain 1 to 60 characters.' using errcode = '22023';
        end if;
    end loop;

    if (select count(distinct lower(val)) from unnest(p_topics) val) <> cardinality(p_topics) then
        raise exception 'Remove duplicate topics.' using errcode = '22023';
    end if;

    perform pg_advisory_xact_lock(hashtextextended(p_school_id::text || ':' || p_kind || ':' || coalesce(p_material_id, ''), 0));

    select * into v_material
    from sparks.materials m
    where m.school_id = p_school_id
      and m.kind = v_kind
      and m.archived_at is null
      and (
          (v_kind = 1 and m.slug = p_material_id)
          or (v_kind = 2 and m.slug in (p_material_id, 'spark:' || p_material_id))
      )
    order by m.id
    limit 1
    for update;

    if v_material.id is null then
        raise exception 'Material unavailable.' using errcode = '42501';
    end if;

    if coalesce(v_material.topics_revision, 0) <> p_expected_revision then
        raise exception 'Topics changed elsewhere. Reopen Topics and try again.' using errcode = '40001';
    end if;

    update sparks.materials
    set topics = p_topics,
        topics_revision = topics_revision + 1,
        updated_at = now()
    where id = v_material.id
    returning * into v_material;

    return jsonb_build_object(
        'id', v_material.id::text,
        'school_id', v_material.school_id,
        'vocabulary_id', case when v_material.kind = 1 then v_material.slug end,
        'spark_id', case when v_material.kind = 2 then regexp_replace(v_material.slug, '^spark:', '') end,
        'topics', to_jsonb(v_material.topics),
        'revision', v_material.topics_revision
    );
end;
$$;

-- ============================================================================
-- 2. Teacher Quiz Cloud Drafts & Versions
-- ============================================================================
create table if not exists sparks.teacher_quiz_drafts (
    school_id uuid not null references sparks.schools(id) on delete cascade,
    owner_id uuid not null references sparks.profiles(user_id) on delete cascade,
    quiz_id text not null check (length(quiz_id) between 1 and 200),
    draft jsonb not null,
    revision integer not null default 1 check (revision > 0),
    updated_at timestamptz not null default now(),
    primary key (school_id, owner_id, quiz_id),
    check (jsonb_typeof(draft) = 'object' and draft->>'quizId' = quiz_id)
);

alter table sparks.teacher_quiz_drafts enable row level security;

drop policy if exists teacher_quiz_owner_read on sparks.teacher_quiz_drafts;
create policy teacher_quiz_owner_read on sparks.teacher_quiz_drafts
    for select to authenticated
    using (owner_id = sparks.actor_id() and sparks.is_school_teacher(school_id));

revoke all on sparks.teacher_quiz_drafts from public, anon, authenticated;
grant select on sparks.teacher_quiz_drafts to authenticated, service_role;

create or replace function sparks.v2_save_teacher_quiz_draft(
    p_school_id uuid,
    p_quiz_id text,
    p_draft jsonb,
    p_expected_revision integer
)
returns sparks.teacher_quiz_drafts
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
    v_result sparks.teacher_quiz_drafts;
begin
    if v_actor is null or not sparks.is_school_teacher(p_school_id, v_actor) then
        raise exception 'Quiz storage unavailable.' using errcode = '42501';
    end if;

    if p_quiz_id is null or length(p_quiz_id) not between 1 and 200
        or p_expected_revision is null or p_expected_revision < 0
        or p_draft is null or jsonb_typeof(p_draft) is distinct from 'object'
        or p_draft->>'quizId' is distinct from p_quiz_id
        or jsonb_typeof(p_draft->'vocabSet') is distinct from 'object'
        or jsonb_typeof(p_draft->'state') is distinct from 'object'
        or jsonb_typeof(p_draft->'state'->'questions') is distinct from 'array'
        or jsonb_typeof(p_draft->'state'->'quizSections') is distinct from 'array' then
        raise exception 'Invalid quiz draft.' using errcode = '22023';
    end if;

    perform pg_advisory_xact_lock(hashtextextended(p_school_id::text || ':' || v_actor::text || ':' || p_quiz_id, 0));

    select * into v_result
    from sparks.teacher_quiz_drafts
    where school_id = p_school_id and owner_id = v_actor and quiz_id = p_quiz_id
    for update;

    if coalesce(v_result.revision, 0) <> p_expected_revision then
        raise exception 'This quiz changed on another device. Create a version to keep your changes.' using errcode = '40001';
    end if;

    if v_result.quiz_id is null then
        insert into sparks.teacher_quiz_drafts (school_id, owner_id, quiz_id, draft)
        values (p_school_id, v_actor, p_quiz_id, p_draft)
        returning * into v_result;
    else
        update sparks.teacher_quiz_drafts
        set draft = p_draft,
            revision = revision + 1,
            updated_at = now()
        where school_id = p_school_id and owner_id = v_actor and quiz_id = p_quiz_id
        returning * into v_result;
    end if;

    return v_result;
end;
$$;

-- ============================================================================
-- 3. v2 Read Helpers for Assignment Student Work & Word Hunt Evidence
-- ============================================================================
create or replace function sparks.v2_read_word_hunt_evidence(
    p_assignment_id uuid,
    p_student_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
    v_class_id uuid;
begin
    select a.class_id into v_class_id
    from sparks.assignments a
    where a.id = p_assignment_id;

    if v_actor is null or v_class_id is null or not sparks.is_class_teacher(v_class_id, v_actor) then
        raise exception 'Word Hunt evidence unavailable.' using errcode = '42501';
    end if;

    return coalesce((
        select jsonb_agg(jsonb_build_object(
            'unit_key', 'assignment:' || sa.assignment_id::text,
            'work_data', coalesce(sa.unit_work, '{}'::jsonb)
        ) order by sa.id)
        from sparks.student_assignments sa
        where sa.assignment_id = p_assignment_id
          and sa.user_id = p_student_id
    ), '[]'::jsonb);
end;
$$;

create or replace function sparks.v2_list_verified_vocabulary_completions(
    p_assignment_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
    v_class_id uuid;
begin
    select a.class_id into v_class_id
    from sparks.assignments a
    where a.id = p_assignment_id;

    if v_actor is null or v_class_id is null or not sparks.is_class_teacher(v_class_id, v_actor) then
        raise exception 'Assignment completions unavailable.' using errcode = '42501';
    end if;

    return coalesce((
        select jsonb_agg(jsonb_build_object(
            'user_id', sa.user_id,
            'activity_type', sparks.activity_type_name(ap.activity_type_id)
        ) order by sa.user_id, ap.activity_type_id)
        from sparks.student_assignments sa
        join sparks.activity_progress ap on ap.student_assignment_id = sa.id
        where sa.assignment_id = p_assignment_id
          and ap.verified
          and (ap.is_complete or ap.score >= 100)
    ), '[]'::jsonb);
end;
$$;

-- ============================================================================
-- 4. Expose grade_questions_version on sparks.v_weekly_sparks for client writes
-- ============================================================================
create or replace view sparks.v_weekly_sparks
with (security_invoker = true) as
select
    regexp_replace(m.slug, '^spark:', '') as id,
    m.id as material_id,
    m.school_id,
    m.owner_id,
    m.subject_id as teacher_subject_id,
    'technology'::text as subject_slug,
    coalesce(m.content ->> 'sparkType', 'cool_fact') as spark_type,
    m.title,
    coalesce(m.content ->> 'sparkText', '') as spark_text,
    coalesce(m.content ->> 'whyItMatters', '') as why_it_matters,
    coalesce(m.content ->> 'question', '') as question,
    coalesce(m.content -> 'gradeQuestions', '{}'::jsonb) as grade_questions,
    coalesce(m.content ->> 'checkMode', 'open') as check_mode,
    coalesce(m.content -> 'questions', '[]'::jsonb) as questions,
    array(select g::text from unnest(m.grades) g) as target_grades,
    m.topics,
    coalesce(m.content ->> 'sourceTitle', '') as source_title,
    coalesce(m.content ->> 'sourceUrl', '') as source_url,
    m.schedule_date as scheduled_date,
    case m.status when 0 then 'draft' when 2 then 'archived' else 'scheduled' end as status,
    m.created_at,
    m.updated_at,
    1::integer as grade_questions_version
from sparks.materials m
where m.kind = 2;

grant select, insert, update on sparks.v_weekly_sparks to authenticated, service_role;

-- ============================================================================
-- 5. Permissions
-- ============================================================================
revoke all on function
    sparks.v2_save_library_topics(uuid, text, text, text[], integer),
    sparks.v2_save_teacher_quiz_draft(uuid, text, jsonb, integer),
    sparks.v2_read_word_hunt_evidence(uuid, uuid),
    sparks.v2_list_verified_vocabulary_completions(uuid)
from public, anon;

grant execute on function
    sparks.v2_save_library_topics(uuid, text, text, text[], integer),
    sparks.v2_save_teacher_quiz_draft(uuid, text, jsonb, integer),
    sparks.v2_read_word_hunt_evidence(uuid, uuid),
    sparks.v2_list_verified_vocabulary_completions(uuid)
to authenticated, service_role;

commit;
