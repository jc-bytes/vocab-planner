-- Sparks v2 Complete Read/Write Views & Domain RPCs
-- Zero-storage views (no heap, no indexes) over the 25 lean sparks.* tables
-- plus complete domain RPCs for Student Dashboard, Teacher Roster/Analytics,
-- School Admin, Word Hunt, Wallet, and Gradebook.

begin;

-- ============================================================================
-- 1. Zero-Storage Views over sparks.* (for direct repository queries)
-- ============================================================================

create or replace view sparks.v_profiles as
select
    user_id,
    case role when 3 then 'teacher' when 2 then 'teacher' else 'student' end as role,
    (role = 3) as is_platform_admin,
    first_name,
    last_name,
    email::text as email,
    grade_level,
    section_letter::text as section_letter,
    must_change_password,
    created_at,
    updated_at
from sparks.profiles;

create or replace view sparks.v_teacher_subjects as
select
    id,
    school_id,
    owner_id,
    slug,
    name,
    color,
    sort_order,
    archived,
    created_at,
    updated_at
from sparks.subjects;

create or replace view sparks.v_teaching_classes as
select
    id,
    school_id,
    subject_id,
    owner_id,
    name,
    school_year,
    archived,
    created_at,
    updated_at
from sparks.classes;

create or replace view sparks.v_vocabularies as
select
    m.slug as id,
    m.id as material_id,
    m.school_id,
    m.owner_id,
    m.subject_id as teacher_subject_id,
    'technology'::text as subject_slug,
    m.title as name,
    m.description,
    array(select g::text from unnest(m.grades) g) as grades,
    m.topics,
    m.schedule_date as assigned_date,
    m.trimester,
    m.month,
    m.week,
    coalesce(m.content -> 'activitySettings', '{}'::jsonb) as activity_settings,
    coalesce(m.content -> 'words', '[]'::jsonb) as words,
    m.content_revision,
    m.archived_at,
    m.created_at,
    m.updated_at
from sparks.materials m
where m.kind = 1;

create or replace view sparks.v_weekly_sparks as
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
    m.updated_at
from sparks.materials m
where m.kind = 2;

create or replace view sparks.v_class_assignments as
select
    a.id,
    a.school_id,
    a.class_id,
    a.owner_id,
    a.material_id,
    a.body_id,
    a.title,
    case a.kind when 1 then 'vocabulary' else 'spark' end as kind,
    a.release_at,
    a.due_at,
    a.close_at,
    a.withdrawn,
    a.grading_config,
    a.learning_config,
    a.publication_key,
    a.created_at,
    a.updated_at
from sparks.assignments a;

create or replace view sparks.v_class_assignment_responses as
select
    ws.id,
    sa.assignment_id,
    sa.user_id as student_id,
    ws.attempt_id,
    ws.revision,
    ws.answers,
    ws.auto_score,
    ws.needs_teacher_review,
    ws.submitted_at
from sparks.written_submissions ws
join sparks.student_assignments sa on sa.id = ws.student_assignment_id;

create or replace view sparks.v_scores as
select
    sc.user_id,
    sc.game_id,
    sc.best_score as score,
    trim(concat_ws(' ', p.first_name, p.last_name)) as name,
    p.grade_level,
    sc.metadata,
    sc.updated_at as timestamp,
    sc.updated_at
from sparks.arcade_scores sc
join sparks.profiles p on p.user_id = sc.user_id;

create or replace view sparks.v_teacher_group_pair_restrictions as
select
    id,
    school_id,
    teacher_id,
    student_a_id,
    student_b_id,
    created_at
from sparks.group_pair_restrictions;

create or replace view sparks.v_export_logs as
select
    id,
    school_id,
    actor_id as teacher_id,
    details -> 'dataTypes' as data_types,
    coalesce((details ->> 'studentCount')::int, 0) as student_count,
    coalesce(details ->> 'format', 'json') as format,
    coalesce(details ->> 'filename', '') as filename,
    details as metadata,
    created_at as timestamp
from sparks.audit_logs
where kind = 2;

-- ============================================================================
-- 2. Student Dashboard, Unit Work & Wallet RPCs
-- ============================================================================

-- Row-level versioned Word Hunt / unit work save (ZERO receipt table rows).
create or replace function sparks.v2_save_unit_work(
    p_assignment_id uuid,
    p_op_id uuid,
    p_expected_revision integer,
    p_work_patch jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_sa sparks.student_assignments;
begin
    if v_user is null then raise exception 'Authentication required.' using errcode = '42501'; end if;
    if octet_length(coalesce(p_work_patch, '{}'::jsonb)::text) > 65536 then
        raise exception 'Unit work payload exceeds 64 KB limit.';
    end if;

    v_sa := sparks.ensure_student_assignment(v_user, p_assignment_id);

    select * into v_sa
    from sparks.student_assignments
    where id = v_sa.id
    for update;

    if v_sa.last_op_id is not distinct from p_op_id then
        return jsonb_build_object(
            'status', 'replayed',
            'revision', v_sa.draft_revision,
            'unitWork', coalesce(v_sa.unit_work, '{}'::jsonb)
        );
    end if;

    if p_expected_revision is not null and v_sa.draft_revision <> p_expected_revision then
        return jsonb_build_object(
            'status', 'conflict',
            'revision', v_sa.draft_revision,
            'unitWork', coalesce(v_sa.unit_work, '{}'::jsonb)
        );
    end if;

    update sparks.student_assignments
    set unit_work = coalesce(unit_work, '{}'::jsonb) || coalesce(p_work_patch, '{}'::jsonb),
        draft_revision = draft_revision + 1,
        last_op_id = p_op_id,
        updated_at = now()
    where id = v_sa.id
    returning * into v_sa;

    return jsonb_build_object(
        'status', 'saved',
        'revision', v_sa.draft_revision,
        'unitWork', coalesce(v_sa.unit_work, '{}'::jsonb)
    );
end;
$$;

-- Single-query own wallet + XP + Arcade summary.
create or replace function sparks.v2_get_own_summary()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_p sparks.profiles;
    v_w sparks.student_wallets;
begin
    if v_user is null then raise exception 'Authentication required.' using errcode = '42501'; end if;
    select * into v_p from sparks.profiles where user_id = v_user;
    select * into v_w from sparks.student_wallets where user_id = v_user;

    return jsonb_build_object(
        'userId', v_user,
        'studentProfile', jsonb_build_object(
            'firstName', coalesce(v_p.first_name, ''),
            'lastName', coalesce(v_p.last_name, ''),
            'email', coalesce(v_p.email::text, ''),
            'grade', coalesce(v_p.grade_level::text, ''),
            'group', coalesce(v_p.section_letter::text, '')
        ),
        'coins', coalesce(v_w.coins, 0),
        'coinData', jsonb_build_object(
            'balance', coalesce(v_w.coins, 0),
            'giftCoins', coalesce(v_w.gift_coins, 0),
            'totalEarned', coalesce(v_w.total_coins_earned, 0),
            'totalSpent', coalesce(v_w.total_coins_spent, 0),
            'totalGifted', coalesce(v_w.total_coins_gifted, 0)
        ),
        'canClaimWelcomeBonus', (
            not coalesce(v_w.welcome_claimed, false)
            and coalesce(v_w.coins, 0) = 0
            and coalesce(v_w.total_coins_earned, 0) = 0
        ),
        'totalXp', coalesce(v_w.total_xp, 0),
        'arcadeTime', jsonb_build_object(
            'availableSeconds', coalesce(v_w.arcade_seconds, 0),
            'availableMinutes', floor(coalesce(v_w.arcade_seconds, 0) / 60.0)::int,
            'lifetimeEarnedSeconds', coalesce(v_w.arcade_earned_seconds, 0),
            'lifetimeUsedSeconds', coalesce(v_w.arcade_used_seconds, 0)
        ),
        'version', coalesce(v_w.version, 1)
    );
end;
$$;

-- Full own student dashboard: assignments, progress summaries, open sessions, and wallet.
create or replace function sparks.v2_get_student_dashboard(p_target_user_id uuid default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
    v_target uuid := coalesce(p_target_user_id, v_actor);
    v_summary jsonb;
    v_assignments jsonb;
begin
    if v_actor is null then raise exception 'Authentication required.' using errcode = '42501'; end if;
    if v_target <> v_actor then
        if not exists (
            select 1
            from sparks.class_members cm_student
            join sparks.classes c on c.id = cm_student.class_id
            where cm_student.user_id = v_target and cm_student.role = 1
              and sparks.is_class_teacher(c.id, v_actor)
        ) then
            raise exception 'Not authorized to read this student dashboard.' using errcode = '42501';
        end if;
    end if;

    select jsonb_build_object(
        'coins', coalesce(w.coins, 0),
        'totalXp', coalesce(w.total_xp, 0),
        'arcadeSeconds', coalesce(w.arcade_seconds, 0),
        'welcomeClaimed', coalesce(w.welcome_claimed, false),
        'version', coalesce(w.version, 1)
    ) into v_summary
    from sparks.student_wallets w
    where w.user_id = v_target;

    select coalesce(jsonb_agg(jsonb_build_object(
        'studentAssignmentId', sa.id,
        'assignmentId', a.id,
        'classId', a.class_id,
        'title', a.title,
        'kind', case a.kind when 1 then 'vocabulary' else 'spark' end,
        'dueAt', a.due_at,
        'draftRevision', sa.draft_revision,
        'unitWork', sa.unit_work,
        'activities', coalesce((
            select jsonb_object_agg(
                sparks.activity_type_name(ap.activity_type_id),
                jsonb_build_object(
                    'score', ap.score,
                    'bestAccuracy', ap.best_accuracy,
                    'isComplete', ap.is_complete,
                    'verified', ap.verified,
                    'plays', ap.plays,
                    'finishedRuns', ap.finished_runs,
                    'masteredRuns', ap.mastered_runs,
                    'coinsEarned', ap.coins_earned,
                    'xpAwarded', ap.xp_awarded,
                    'arcadeTimeAwarded', ap.arcade_time_awarded,
                    'lastPlayedAt', ap.last_played_at
                )
            )
            from sparks.activity_progress ap
            where ap.student_assignment_id = sa.id
        ), '{}'::jsonb),
        'openSessions', coalesce((
            select jsonb_agg(jsonb_build_object(
                'activityType', sparks.activity_type_name(s.activity_type_id),
                'writerId', s.writer_id,
                'revision', s.revision,
                'activeSeconds', s.active_seconds,
                'state', s.state,
                'updatedAt', s.updated_at
            ))
            from sparks.active_sessions s
            where s.student_assignment_id = sa.id and s.expires_at > now()
        ), '[]'::jsonb),
        'submission', (
            select jsonb_build_object(
                'revision', ws.revision,
                'answers', ws.answers,
                'autoScore', ws.auto_score,
                'needsTeacherReview', ws.needs_teacher_review,
                'submittedAt', ws.submitted_at
            )
            from sparks.written_submissions ws
            where ws.student_assignment_id = sa.id
        )
    ) order by a.release_at desc), '[]'::jsonb)
    into v_assignments
    from sparks.student_assignments sa
    join sparks.assignments a on a.id = sa.assignment_id
    where sa.user_id = v_target and not a.withdrawn;

    return jsonb_build_object(
        'userId', v_target,
        'wallet', coalesce(v_summary, '{"coins":0,"totalXp":0,"arcadeSeconds":0,"welcomeClaimed":false,"version":1}'::jsonb),
        'assignments', v_assignments
    );
end;
$$;

-- ============================================================================
-- 3. Teacher Analytics, Gradebook, Late Overrides & Coin Gifts
-- ============================================================================

create or replace function sparks.v2_set_late_override(
    p_attempt_id bigint,
    p_excused boolean,
    p_reason text default ''
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
    v_class_id uuid;
    v_row sparks.attempts;
begin
    if v_actor is null then raise exception 'Authentication required.' using errcode = '42501'; end if;

    select a.class_id into v_class_id
    from sparks.attempts att
    join sparks.student_assignments sa on sa.id = att.student_assignment_id
    join sparks.assignments a on a.id = sa.assignment_id
    where att.id = p_attempt_id;

    if v_class_id is null or not sparks.is_class_teacher(v_class_id, v_actor) then
        raise exception 'Only class teachers can excuse late attempts.' using errcode = '42501';
    end if;

    update sparks.attempts
    set late_excused = coalesce(p_excused, false),
        late_excused_by = v_actor,
        late_excused_reason = left(trim(coalesce(p_reason, '')), 500)
    where id = p_attempt_id
    returning * into v_row;

    return jsonb_build_object(
        'attemptId', v_row.id,
        'isLate', v_row.is_late,
        'lateExcused', v_row.late_excused,
        'reason', v_row.late_excused_reason
    );
end;
$$;

create or replace function sparks.v2_gift_coins(
    p_event_id text,
    p_student_id uuid,
    p_amount integer
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
    v_key bytea;
    v_wallet sparks.student_wallets;
begin
    if v_actor is null then raise exception 'Authentication required.' using errcode = '42501'; end if;
    if p_amount is null or p_amount not between 1 and 10000 then
        raise exception 'Gift amount must be between 1 and 10000.';
    end if;
    if not exists (
        select 1
        from sparks.school_memberships mt
        join sparks.school_memberships ms on ms.school_id = mt.school_id
        where mt.user_id = v_actor and mt.active and (mt.role_mask & 6) <> 0
          and ms.user_id = p_student_id and ms.active
    ) then
        raise exception 'Only school teachers can gift coins to students in their school.' using errcode = '42501';
    end if;

    v_key := sparks.pack_action_key('gift:' || p_event_id);
    insert into sparks.wallet_dedup_keys (user_id, action_key)
    values (p_student_id, v_key)
    on conflict do nothing;

    if not found then
        select * into v_wallet from sparks.student_wallets where user_id = p_student_id;
        return jsonb_build_object('replayed', true, 'giftCoins', coalesce(v_wallet.gift_coins, 0), 'coins', coalesce(v_wallet.coins, 0));
    end if;

    perform sparks.ensure_wallet(p_student_id);
    update sparks.student_wallets
    set gift_coins = gift_coins + p_amount,
        total_coins_gifted = total_coins_gifted + p_amount,
        version = version + 1,
        updated_at = now()
    where user_id = p_student_id
    returning * into v_wallet;

    return jsonb_build_object('replayed', false, 'giftCoins', v_wallet.gift_coins, 'coins', v_wallet.coins);
end;
$$;

create or replace function sparks.v2_accept_gift_coins(p_event_id text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_key bytea;
    v_wallet sparks.student_wallets;
    v_claimed integer;
begin
    if v_user is null then raise exception 'Authentication required.' using errcode = '42501'; end if;

    v_key := sparks.pack_action_key('accept:' || p_event_id);
    insert into sparks.wallet_dedup_keys (user_id, action_key)
    values (v_user, v_key)
    on conflict do nothing;

    v_wallet := sparks.ensure_wallet(v_user);
    if not found then
        return jsonb_build_object('replayed', true, 'coins', v_wallet.coins, 'giftCoins', v_wallet.gift_coins);
    end if;

    v_claimed := v_wallet.gift_coins;
    if v_claimed > 0 then
        update sparks.student_wallets
        set coins = coins + v_claimed,
            gift_coins = 0,
            total_coins_earned = total_coins_earned + v_claimed,
            version = version + 1,
            updated_at = now()
        where user_id = v_user
        returning * into v_wallet;
    end if;

    return jsonb_build_object('replayed', false, 'claimed', v_claimed, 'coins', v_wallet.coins, 'giftCoins', v_wallet.gift_coins);
end;
$$;

create or replace function sparks.v2_publish_assignment_grades(
    p_assignment_id uuid,
    p_grading_policy jsonb,
    p_student_grades jsonb -- array of { studentId, score, breakdown }
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
    v_asgn sparks.assignments;
    v_pub_id bigint;
    v_count bigint := 0;
begin
    if v_actor is null then raise exception 'Authentication required.' using errcode = '42501'; end if;
    select * into v_asgn from sparks.assignments where id = p_assignment_id;
    if not found or not sparks.is_class_teacher(v_asgn.class_id, v_actor) then
        raise exception 'Only class teachers can publish assignment grades.' using errcode = '42501';
    end if;

    insert into sparks.grade_publications (assignment_id, school_id, published_by, grading_policy)
    values (v_asgn.id, v_asgn.school_id, v_actor, coalesce(p_grading_policy, '{}'::jsonb))
    returning id into v_pub_id;

    insert into sparks.published_grades (publication_id, student_id, score, breakdown)
    select
        v_pub_id,
        (item ->> 'studentId')::uuid,
        least(100, greatest(0, (item ->> 'score')::numeric(5,2))),
        coalesce(item -> 'breakdown', '{}'::jsonb)
    from jsonb_array_elements(coalesce(p_student_grades, '[]'::jsonb)) as item;
    get diagnostics v_count = row_count;

    return jsonb_build_object('publicationId', v_pub_id, 'publishedCount', v_count);
end;
$$;

create or replace function sparks.v2_list_feedback_history(
    p_assignment_id uuid,
    p_student_id uuid,
    p_activity_type text default ''
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
    v_asgn sparks.assignments;
    v_code smallint := coalesce(sparks.activity_type_code(p_activity_type), 0::smallint);
    v_items jsonb;
begin
    if v_actor is null then raise exception 'Authentication required.' using errcode = '42501'; end if;
    select * into v_asgn from sparks.assignments where id = p_assignment_id;
    if not found then return '[]'::jsonb; end if;

    if v_actor <> p_student_id and not sparks.is_class_teacher(v_asgn.class_id, v_actor) then
        raise exception 'Not authorized to read feedback history.' using errcode = '42501';
    end if;

    select coalesce(jsonb_agg(jsonb_build_object(
        'id', f.id,
        'revision', f.revision,
        'submissionRevision', f.submission_revision,
        'reviewStatus', f.review_status,
        'note', f.note,
        'authorName', f.author_name,
        'createdAt', f.created_at
    ) order by f.revision desc), '[]'::jsonb)
    into v_items
    from sparks.student_assignments sa
    join sparks.feedback_revisions f on f.student_assignment_id = sa.id
    where sa.assignment_id = p_assignment_id
      and sa.user_id = p_student_id
      and f.activity_type_id = v_code;

    return v_items;
end;
$$;

commit;
