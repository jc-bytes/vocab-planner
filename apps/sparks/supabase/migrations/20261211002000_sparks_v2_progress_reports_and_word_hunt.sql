-- Sparks v2: Classroom Progress Reports, Student My Progress, fixed Class Progress summary,
-- private Word Hunt review notes, and legacy Word Hunt image read restoration.

begin;

-- ============================================================================
-- 1. Private Teacher Word Hunt Review Notes (replaces dropped public.teacher_settings)
-- ============================================================================
create table if not exists sparks.teacher_word_hunt_notes (
    owner_id uuid not null references sparks.profiles(user_id) on delete cascade,
    class_id uuid not null references sparks.classes(id) on delete cascade,
    note_key text not null check (length(trim(note_key)) > 0 and length(note_key) <= 300),
    value jsonb not null default '{}'::jsonb check (jsonb_typeof(value) = 'object' and octet_length(value::text) <= 18000),
    updated_at timestamptz not null default now(),
    primary key (owner_id, class_id, note_key)
);

alter table sparks.teacher_word_hunt_notes enable row level security;

drop policy if exists teacher_word_hunt_notes_owner on sparks.teacher_word_hunt_notes;
create policy teacher_word_hunt_notes_owner on sparks.teacher_word_hunt_notes
    for all to authenticated
    using (owner_id = sparks.actor_id() and sparks.is_class_teacher(class_id))
    with check (owner_id = sparks.actor_id() and sparks.is_class_teacher(class_id));

create or replace function sparks.v2_list_word_hunt_review_notes(p_class_id uuid)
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
        raise exception 'Word Hunt note access denied.' using errcode = '42501';
    end if;

    return coalesce((
        select jsonb_object_agg(n.note_key, n.value)
        from sparks.teacher_word_hunt_notes n
        where n.owner_id = v_actor and n.class_id = p_class_id
    ), '{}'::jsonb);
end;
$$;

create or replace function sparks.v2_save_word_hunt_review_note(
    p_owner_id uuid,
    p_class_id uuid,
    p_key text,
    p_patch jsonb,
    p_initial jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
    v_saved jsonb;
begin
    if v_actor is null or v_actor is distinct from p_owner_id
        or not sparks.is_class_teacher(p_class_id, v_actor) then
        raise exception 'Word Hunt note access denied.' using errcode = '42501';
    end if;
    if p_key is null or length(trim(p_key)) = 0 or length(p_key) > 300 then
        raise exception 'Invalid Word Hunt note key.' using errcode = '22023';
    end if;
    if jsonb_typeof(coalesce(p_patch, '{}'::jsonb)) <> 'object'
        or jsonb_typeof(coalesce(p_initial, '{}'::jsonb)) <> 'object' then
        raise exception 'Invalid Word Hunt note payload.' using errcode = '22023';
    end if;

    insert into sparks.teacher_word_hunt_notes as setting (owner_id, class_id, note_key, value, updated_at)
    values (v_actor, p_class_id, p_key, coalesce(p_initial, '{}'::jsonb) || coalesce(p_patch, '{}'::jsonb), now())
    on conflict (owner_id, class_id, note_key) do update
        set value = setting.value || coalesce(p_patch, '{}'::jsonb),
            updated_at = now()
    returning value into v_saved;

    return v_saved;
end;
$$;

-- ============================================================================
-- 2. Legacy Word Hunt Image Read Restoration (sparks.* schema)
-- ============================================================================
create or replace function sparks.can_read_legacy_word_hunt_image(p_name text)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
    v_student_id uuid;
begin
    if v_actor is null or p_name is null or p_name !~
        '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/[a-z0-9_-]+/[a-z0-9_-]+/subject-[a-z0-9_-]+/grade-[a-z0-9_-]+/[a-z0-9_-]+/[a-z0-9_-]+\.webp$'
    then
        return false;
    end if;

    v_student_id := split_part(p_name, '/', 1)::uuid;
    return exists (
        select 1
        from sparks.student_assignments sa
        join sparks.assignments a on a.id = sa.assignment_id
        where sa.user_id = v_student_id
          and a.kind = 1
          and sa.unit_work is not null
          and jsonb_path_exists(
              sa.unit_work,
              '$.wordHunt.*.imagePath ? (@ == $path)',
              jsonb_build_object('path', p_name)
          )
          and (
              sa.user_id = v_actor
              or sparks.is_class_teacher(a.class_id, v_actor)
          )
    );
end;
$$;

create or replace function sparks.can_access_assignment_file(p_name text, p_write boolean default false)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_parts text[] := string_to_array(coalesce(p_name, ''), '/');
    v_asgn_id uuid;
    v_student_id uuid;
    v_user uuid := sparks.actor_id();
    v_asgn sparks.assignments;
begin
    if v_user is null then return false; end if;
    if cardinality(v_parts) <> 3
       or v_parts[1] !~ '^[0-9a-f-]{36}$'
       or v_parts[2] !~ '^[0-9a-f-]{36}$'
       or v_parts[3] !~ '^[a-z0-9_-]+\.webp$' then
        if not coalesce(p_write, false) then
            return sparks.can_read_legacy_word_hunt_image(p_name);
        end if;
        return false;
    end if;

    begin
        v_asgn_id := v_parts[1]::uuid;
        v_student_id := v_parts[2]::uuid;
    exception when invalid_text_representation then
        return false;
    end;

    select * into v_asgn
    from sparks.assignments
    where id = v_asgn_id and kind = 1;

    if not found then return false; end if;

    if not coalesce(p_write, false) and sparks.is_class_teacher(v_asgn.class_id, v_user) then
        return true;
    end if;

    if v_student_id is distinct from v_user then
        return false;
    end if;
    if v_asgn.withdrawn or v_asgn.release_at > now() then
        return false;
    end if;
    if coalesce(p_write, false) and v_asgn.close_at is not null and v_asgn.close_at < now() then
        return false;
    end if;

    return exists (
        select 1 from sparks.class_members cm
        where cm.class_id = v_asgn.class_id and cm.user_id = v_user
    );
end;
$$;

-- ============================================================================
-- 3. Classroom Progress Reports & Unified Class Progress Summary (sparks.*)
-- ============================================================================
create or replace function sparks.class_progress_report_assignments(
    p_class_id uuid,
    p_school_id uuid,
    p_timezone text,
    p_from date,
    p_to date
)
returns table(
    id uuid,
    title text,
    kind text,
    release_at timestamptz,
    due_at timestamptz,
    close_at timestamptz,
    vocabulary_id text,
    student_content jsonb
)
language sql
stable
set search_path = ''
as $$
    select
        a.id,
        a.title,
        case a.kind when 1 then 'vocabulary' else 'spark' end as kind,
        a.release_at,
        a.due_at,
        a.close_at,
        coalesce(m.slug, case when a.material_id is not null then a.material_id::text end) as vocabulary_id,
        mb.student_content
    from sparks.assignments a
    join sparks.material_bodies mb on mb.id = a.body_id and mb.school_id = p_school_id
    left join sparks.materials m on m.id = a.material_id
    where a.class_id = p_class_id
      and a.school_id = p_school_id
      and not a.withdrawn
      and a.release_at <= now()
      and a.release_at >= p_from::timestamp at time zone p_timezone
      and a.release_at < (p_to::timestamp + interval '1 day') at time zone p_timezone
      and coalesce(mb.student_content#>'{activitySettings,retiredWeeklySet}', 'null'::jsonb)
          in ('null'::jsonb, 'false'::jsonb, '0'::jsonb, '""'::jsonb);
$$;

create or replace function sparks.class_vocabulary_completion_status(
    p_verified boolean,
    p_complete boolean,
    p_score smallint,
    p_has_credit boolean
)
returns text
language sql
immutable
set search_path = ''
as $$
    select case
        when p_verified and p_complete then 'Completed'
        when p_has_credit then 'Replacement credit'
        when p_complete and coalesce(p_score, 0) >= 100 then 'Completed'
    end;
$$;

create or replace function sparks.running_attempt_accuracy(p_scores numeric[])
returns text
language plpgsql
immutable
set search_path = ''
as $$
declare
    v_score numeric;
    v_current numeric;
begin
    if p_scores is null then return null; end if;
    foreach v_score in array p_scores loop
        v_current := coalesce((v_current + v_score) * 0.5::numeric, v_score);
    end loop;
    return trim_scale(v_current)::text;
end;
$$;

create or replace function sparks.assignment_replacement_credits_for_assignments(
    p_assignment_ids uuid[],
    p_student_id uuid default null
)
returns table(
    assignment_id uuid,
    student_id uuid,
    activity_type text,
    completed_at timestamptz
)
language sql
stable
set search_path = ''
as $$
    select
        rc.target_assignment_id as assignment_id,
        sa.user_id as student_id,
        sparks.activity_type_name(rc.activity_type_id) as activity_type,
        min(coalesce(t.finished_at, ap.last_played_at)) as completed_at
    from sparks.assignment_replacement_credits rc
    join sparks.student_assignments sa on sa.assignment_id = rc.source_assignment_id
    join sparks.activity_progress ap
      on ap.student_assignment_id = sa.id
     and ap.activity_type_id = rc.activity_type_id
     and ap.verified
     and ap.is_complete
    left join sparks.attempts t
      on t.student_assignment_id = sa.id
     and t.activity_type_id = rc.activity_type_id
     and t.mastered
    where rc.target_assignment_id = any(coalesce(p_assignment_ids, '{}'::uuid[]))
      and (p_student_id is null or sa.user_id = p_student_id)
    group by rc.target_assignment_id, sa.user_id, rc.activity_type_id;
$$;

create or replace function sparks.v2_class_progress_report(
    p_class_id uuid,
    p_from date,
    p_to date,
    p_activity text default null,
    p_vocabulary_id text default null,
    p_student_id uuid default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
    v_class sparks.classes;
    v_student_id uuid := coalesce(p_student_id, v_actor);
    v_timezone text;
    v_student_profile jsonb;
    v_assignments jsonb;
    v_vocabulary_name text;
begin
    if v_actor is null then
        raise exception 'This progress report is not available.' using errcode = '42501';
    end if;

    select c.* into v_class
    from sparks.classes c
    where c.id = p_class_id
      and not c.archived
      and case
          when p_student_id is null then exists (
              select 1 from sparks.class_members cm
              where cm.class_id = c.id and cm.user_id = v_actor and cm.role = 1
          )
          else sparks.is_class_teacher(c.id, v_actor)
      end;

    if v_class.id is null or not exists (
        select 1 from sparks.school_memberships sm
        where sm.school_id = v_class.school_id
          and sm.user_id = v_student_id
          and sm.active
          and (sm.role_mask & 1) <> 0
    ) then
        raise exception 'This progress report is not available.' using errcode = '42501';
    end if;

    select jsonb_build_object(
        'id', cm.user_id,
        'name', coalesce(nullif(trim(concat_ws(' ', p.first_name, p.last_name)), ''), 'Student'),
        'section', nullif(trim(concat(p.grade_level::text, p.section_letter)), '')
    ) into v_student_profile
    from sparks.class_members cm
    left join sparks.profiles p on p.user_id = cm.user_id
    where cm.class_id = v_class.id and cm.user_id = v_student_id and cm.role = 1;

    if v_student_profile is null then
        raise exception 'This progress report is not available.' using errcode = '42501';
    end if;

    if p_from is null or p_to is null or not isfinite(p_from) or not isfinite(p_to) or p_to < p_from then
        raise exception 'Invalid progress report dates.' using errcode = '22023';
    end if;

    select coalesce(s.timezone, 'America/Panama') into v_timezone
    from sparks.schools s where s.id = v_class.school_id;

    if p_vocabulary_id is not null then
        select coalesce(nullif(a.student_content->>'name', ''), a.title) into v_vocabulary_name
        from sparks.class_progress_report_assignments(p_class_id, v_class.school_id, v_timezone, p_from, p_to) a
        where a.vocabulary_id = p_vocabulary_id
        order by a.release_at desc, a.id desc
        limit 1;
    end if;

    with matched_assignments as materialized (
        select *
        from sparks.class_progress_report_assignments(p_class_id, v_class.school_id, v_timezone, p_from, p_to) a
        where (p_vocabulary_id is null or a.vocabulary_id = p_vocabulary_id)
          and (p_activity is null or (p_activity = 'reading-check') = (a.kind = 'spark'))
    ), credits as materialized (
        select * from sparks.assignment_replacement_credits_for_assignments(
            array(select id from matched_assignments where kind = 'vocabulary'),
            v_student_id
        )
    )
    select coalesce(jsonb_agg(jsonb_build_object(
        'id', a.id,
        'title', a.title,
        'kind', a.kind,
        'vocabularyId', a.vocabulary_id,
        'vocabularyName', case when a.vocabulary_id is not null then coalesce(nullif(a.student_content->>'name', ''), a.title) end,
        'releaseAt', a.release_at,
        'dueAt', a.due_at,
        'closeAt', a.close_at,
        'enrolled', true,
        'content', case when a.kind = 'vocabulary' then jsonb_build_object(
            'activitySettings', jsonb_build_object('requiredActivities', a.student_content#>'{activitySettings,requiredActivities}'))
            else jsonb_build_object('checkMode', coalesce(a.student_content->'checkMode', a.student_content->'check_mode')) end,
        'response', case when ws.student_assignment_id is not null then jsonb_build_object(
            'revision', ws.revision,
            'submitted_at', ws.submitted_at,
            'evaluation', jsonb_build_object(
                'isComplete', coalesce(reading_ap.is_complete, not ws.needs_teacher_review),
                'needsTeacherReview', ws.needs_teacher_review
            )
        ) end,
        'feedback', case when fb.review_status is null then '[]'::jsonb else jsonb_build_array(jsonb_build_object(
            'activity_type', '',
            'review_status', case fb.review_status when 1 then 'reviewed' when 2 then 'needs_revision' when 3 then 'approved' else 'unreviewed' end,
            'response_revision', fb.submission_revision
        )) end,
        'progress', evidence.facts
    ) order by a.release_at, a.id), '[]'::jsonb) into v_assignments
    from matched_assignments a
    left join sparks.student_assignments sa on sa.assignment_id = a.id and sa.user_id = v_student_id
    left join sparks.written_submissions ws on a.kind = 'spark' and ws.student_assignment_id = sa.id
    left join sparks.activity_progress reading_ap on a.kind = 'spark' and reading_ap.student_assignment_id = sa.id and reading_ap.activity_type_id = 11
    left join lateral (
        select fr.review_status, fr.submission_revision
        from sparks.feedback_revisions fr
        where a.kind = 'spark' and fr.student_assignment_id = sa.id and fr.activity_type_id = 0
        order by fr.revision desc
        limit 1
    ) fb on true
    cross join lateral (
        select coalesce(jsonb_agg(jsonb_build_object(
            'activity_type', types.activity_type,
            'completionStatus', decision.status,
            'completedAt', case when decision.status = 'Replacement credit' then credit.completed_at else completion.completed_at end,
            'accuracy', measurement.accuracy,
            'metricLabel', case when measurement.accuracy is not null then 'First-attempt accuracy' end
        ) order by types.activity_type), '[]'::jsonb) as facts
        from (
            select sparks.activity_type_name(ap.activity_type_id) as activity_type, ap.activity_type_id
            from sparks.activity_progress ap
            where sa.id is not null and ap.student_assignment_id = sa.id
            union
            select sparks.activity_type_name(t.activity_type_id) as activity_type, t.activity_type_id
            from sparks.attempts t
            where sa.id is not null and t.student_assignment_id = sa.id
            union
            select c.activity_type, sparks.activity_type_code(c.activity_type) as activity_type_id
            from credits c
            where c.assignment_id = a.id
        ) types
        left join sparks.activity_progress p
          on sa.id is not null and p.student_assignment_id = sa.id and p.activity_type_id = types.activity_type_id
        left join credits credit
          on credit.assignment_id = a.id and credit.activity_type = types.activity_type
        cross join lateral (
            select sparks.class_vocabulary_completion_status(
                p.verified, p.is_complete, p.score, credit.assignment_id is not null
            ) as status
        ) decision
        left join lateral (
            select min(t.finished_at) as completed_at
            from sparks.attempts t
            where sa.id is not null
              and t.student_assignment_id = sa.id
              and t.activity_type_id = types.activity_type_id
              and t.mastered
        ) completion on true
        left join lateral (
            select sparks.running_attempt_accuracy(
                array_agg(t.accuracy::numeric order by t.finished_at, t.id)
            ) as accuracy
            from sparks.attempts t
            where sa.id is not null
              and t.student_assignment_id = sa.id
              and t.activity_type_id = types.activity_type_id
              and t.accuracy is not null
        ) measurement on true
        where a.kind = 'vocabulary'
          and (p_activity is null or p_activity = types.activity_type)
    ) evidence;

    return jsonb_build_object(
        'class', jsonb_build_object('id', v_class.id, 'name', v_class.name, 'timezone', v_timezone),
        'student', v_student_profile,
        'asOf', now(),
        'assignments', v_assignments,
        'vocabularyName', v_vocabulary_name
    );
end;
$$;

create or replace function sparks.v2_teacher_class_report_page(
    p_class_id uuid,
    p_from date,
    p_to date,
    p_activity text,
    p_vocabulary_id text,
    p_student_ids uuid[]
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
    v_school_id uuid;
    v_timezone text;
    v_units jsonb;
    v_reports jsonb;
begin
    select c.school_id, coalesce(s.timezone, 'America/Panama')
    into v_school_id, v_timezone
    from sparks.classes c
    join sparks.schools s on s.id = c.school_id
    where c.id = p_class_id
      and not c.archived
      and sparks.is_class_teacher(c.id, v_actor);

    if v_school_id is null then
        raise exception 'This progress report is not available.' using errcode = '42501';
    end if;
    if p_from is null or p_to is null or not isfinite(p_from) or not isfinite(p_to) or p_to < p_from
        or p_student_ids is null or cardinality(p_student_ids) > 15 then
        raise exception 'Invalid progress report page.' using errcode = '22023';
    end if;

    select coalesce(jsonb_agg(jsonb_build_object('id', u.vocabulary_id, 'name', u.name) order by lower(u.name), u.vocabulary_id), '[]'::jsonb)
    into v_units
    from (
        select distinct on (a.vocabulary_id)
            a.vocabulary_id,
            coalesce(nullif(a.student_content->>'name', ''), a.title) as name
        from sparks.class_progress_report_assignments(p_class_id, v_school_id, v_timezone, p_from, p_to) a
        where a.vocabulary_id is not null
        order by a.vocabulary_id, a.release_at desc, a.id desc
    ) u;

    select coalesce(jsonb_agg(
        sparks.v2_class_progress_report(p_class_id, p_from, p_to, p_activity, p_vocabulary_id, cm.user_id)
    ), '[]'::jsonb)
    into v_reports
    from sparks.class_members cm
    join sparks.school_memberships sm
      on sm.school_id = v_school_id
     and sm.user_id = cm.user_id
     and sm.active
     and (sm.role_mask & 1) <> 0
    where cm.class_id = p_class_id
      and cm.role = 1
      and cm.user_id = any(p_student_ids);

    return jsonb_build_object('units', v_units, 'reports', v_reports);
end;
$$;

-- Align v2_teacher_class_progress with teacherClassProgressView.js array contract:
-- [{ studentId, required, completed, credited, review, unknown }]
create or replace function sparks.v2_teacher_class_progress(
    p_school_id uuid,
    p_class_id uuid,
    p_from date default null,
    p_to date default null,
    p_activity_type text default null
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
    v_result jsonb;
begin
    if v_actor is null or not exists (
        select 1 from sparks.classes c
        where c.id = p_class_id
          and c.school_id = p_school_id
          and sparks.is_class_teacher(c.id, v_actor)
    ) then
        raise exception 'Class progress unavailable.' using errcode = '42501';
    end if;
    if v_from > v_to then
        raise exception 'Invalid progress date range.' using errcode = '22023';
    end if;

    select coalesce(s.timezone, 'America/Panama') into v_zone
    from sparks.schools s where s.id = p_school_id;

    with assignments as materialized (
        select a.id, case a.kind when 1 then 'vocabulary' else 'spark' end as kind, mb.student_content as content
        from sparks.assignments a
        join sparks.classes c on c.id = a.class_id
        join sparks.material_bodies mb on mb.id = a.body_id
        where a.class_id = p_class_id
          and a.school_id = p_school_id
          and not c.archived
          and not a.withdrawn
          and a.release_at <= now()
          and a.release_at >= (v_from::timestamp at time zone v_zone)
          and a.release_at < ((v_to + 1)::timestamp at time zone v_zone)
          and coalesce(mb.student_content#>>'{activitySettings,retiredWeeklySet}', 'false') <> 'true'
    ), roster as materialized (
        select cm.user_id as student_id
        from sparks.class_members cm
        where cm.class_id = p_class_id and cm.role = 1
    ), tasks as materialized (
        select a.id, a.kind, required.activity_type, sparks.activity_type_code(required.activity_type) as activity_type_id
        from assignments a
        cross join lateral (
            select distinct value as activity_type
            from jsonb_array_elements_text(
                case when a.kind = 'vocabulary' and jsonb_typeof(a.content#>'{activitySettings,requiredActivities}') = 'array'
                     then a.content#>'{activitySettings,requiredActivities}' else '[]'::jsonb end
            )
            union all
            select '' where a.kind = 'spark' and coalesce(a.content->>'checkMode', a.content->>'check_mode') = 'required'
        ) required
        where p_activity_type is null or required.activity_type = p_activity_type
    ), credits as materialized (
        select * from sparks.assignment_replacement_credits_for_assignments(array(select id from assignments))
    ), statuses as (
        select
            m.student_id,
            t.id,
            case when t.kind = 'vocabulary' then
                coalesce(
                    sparks.class_vocabulary_completion_status(
                        p.verified, p.is_complete, p.score, credit.student_id is not null
                    ),
                    case when p.student_assignment_id is not null then 'In progress' else 'Not started' end
                )
            else
                case
                    when ws.student_assignment_id is null then 'Not started'
                    when fb.review_status is not null and fb.review_status <> 0 then
                        case
                            when not coalesce(fb.submission_revision > 0 and fb.submission_revision = ws.revision, false) then 'Needs review'
                            when fb.review_status = 2 then 'Needs revision'
                            when fb.review_status in (1, 3) then
                                case when coalesce(reading_ap.is_complete, true) then 'Completed' else 'In progress' end
                            else 'Needs review'
                        end
                    when ws.needs_teacher_review is false then
                        case when coalesce(reading_ap.is_complete, true) then 'Completed' else 'In progress' end
                    else 'Needs review'
                end
            end as status
        from roster m
        cross join tasks t
        left join sparks.student_assignments sa on sa.assignment_id = t.id and sa.user_id = m.student_id
        left join sparks.activity_progress p
          on t.kind = 'vocabulary' and sa.id is not null and p.student_assignment_id = sa.id and p.activity_type_id = t.activity_type_id
        left join credits credit
          on credit.assignment_id = t.id and credit.student_id = m.student_id and credit.activity_type = t.activity_type
        left join sparks.written_submissions ws
          on t.kind = 'spark' and sa.id is not null and ws.student_assignment_id = sa.id
        left join sparks.activity_progress reading_ap
          on t.kind = 'spark' and sa.id is not null and reading_ap.student_assignment_id = sa.id and reading_ap.activity_type_id = 11
        left join lateral (
            select fr.review_status, fr.submission_revision
            from sparks.feedback_revisions fr
            where t.kind = 'spark' and sa.id is not null and fr.student_assignment_id = sa.id and fr.activity_type_id = 0
            order by fr.revision desc
            limit 1
        ) fb on true
    ), counts as (
        select
            student_id,
            count(*) as required,
            count(*) filter (where status in ('Completed', 'Replacement credit')) as completed,
            count(*) filter (where status = 'Replacement credit') as credited,
            count(*) filter (where status = 'Needs review') as review
        from statuses
        group by student_id
    ), unknown as (
        select count(*) as total
        from assignments
        where (p_activity_type is distinct from '' and kind = 'vocabulary'
               and coalesce(jsonb_typeof(content#>'{activitySettings,requiredActivities}'), 'null') <> 'array')
           or ((p_activity_type is null or p_activity_type = '') and kind = 'spark'
               and coalesce(content->>'checkMode', content->>'check_mode', '') not in ('required', 'optional', 'reading_only'))
    )
    select coalesce(jsonb_agg(jsonb_build_object(
        'studentId', m.student_id,
        'required', coalesce(c.required, 0),
        'completed', coalesce(c.completed, 0),
        'credited', coalesce(c.credited, 0),
        'review', coalesce(c.review, 0),
        'unknown', u.total
    ) order by m.student_id), '[]'::jsonb)
    into v_result
    from roster m
    left join counts c using (student_id)
    cross join unknown u;

    return v_result;
end;
$$;

-- ============================================================================
-- 4. Permissions
-- ============================================================================
revoke all on function
    sparks.class_progress_report_assignments(uuid, uuid, text, date, date),
    sparks.class_vocabulary_completion_status(boolean, boolean, smallint, boolean),
    sparks.running_attempt_accuracy(numeric[]),
    sparks.assignment_replacement_credits_for_assignments(uuid[], uuid)
from public, anon, authenticated;

revoke all on function
    sparks.can_read_legacy_word_hunt_image(text),
    sparks.v2_list_word_hunt_review_notes(uuid),
    sparks.v2_save_word_hunt_review_note(uuid, uuid, text, jsonb, jsonb),
    sparks.v2_class_progress_report(uuid, date, date, text, text, uuid),
    sparks.v2_teacher_class_report_page(uuid, date, date, text, text, uuid[]),
    sparks.v2_teacher_class_progress(uuid, uuid, date, date, text)
from public, anon;

grant execute on function
    sparks.can_read_legacy_word_hunt_image(text),
    sparks.v2_list_word_hunt_review_notes(uuid),
    sparks.v2_save_word_hunt_review_note(uuid, uuid, text, jsonb, jsonb),
    sparks.v2_class_progress_report(uuid, date, date, text, text, uuid),
    sparks.v2_teacher_class_report_page(uuid, date, date, text, text, uuid[]),
    sparks.v2_teacher_class_progress(uuid, uuid, date, date, text)
to authenticated, service_role;

grant select, insert, update, delete on sparks.teacher_word_hunt_notes to authenticated, service_role;

commit;
