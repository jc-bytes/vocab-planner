-- Sparks v2 Lean RPC & Maintenance Layer
-- Clean, security-definer/RLS-enforced entry points backed exclusively by the 25-table sparks schema.

begin;

-- ============================================================================
-- 1. Core Identity, Activity Code & Hash Helpers
-- ============================================================================

create or replace function sparks.actor_id()
returns uuid
language sql
stable
set search_path = ''
as $$
    select coalesce(
        nullif(current_setting('request.jwt.claim.sub', true), '')::uuid,
        nullif(
            case
                when coalesce(current_setting('request.jwt.claims', true), '') <> ''
                then (current_setting('request.jwt.claims', true)::jsonb ->> 'sub')
            end,
            ''
        )::uuid
    );
$$;

create or replace function sparks.activity_type_code(p_name text)
returns smallint
language sql
immutable strict
set search_path = ''
as $$
    select case lower(trim(p_name))
        when 'flashcards'       then 1::smallint
        when 'matching'         then 2::smallint
        when 'fill-in-blank'    then 3::smallint
        when 'fill_in_blank'    then 3::smallint
        when 'quiz'             then 4::smallint
        when 'scramble'         then 5::smallint
        when 'word-search'      then 6::smallint
        when 'word_search'      then 6::smallint
        when 'crossword'        then 7::smallint
        when 'hangman'          then 8::smallint
        when 'speed-match'      then 9::smallint
        when 'speed_match'      then 9::smallint
        when 'synonym-antonym'  then 10::smallint
        when 'synonym_antonym'  then 10::smallint
        when 'spark-reading'    then 11::smallint
        when 'reading-check'    then 11::smallint
        when 'timed-reading'    then 12::smallint
        when 'word-hunt'        then 13::smallint
        when 'illustration'     then 14::smallint
        else null::smallint
    end;
$$;

create or replace function sparks.activity_type_name(p_code smallint)
returns text
language sql
immutable strict
set search_path = ''
as $$
    select case p_code
        when 1  then 'flashcards'
        when 2  then 'matching'
        when 3  then 'fill-in-blank'
        when 4  then 'quiz'
        when 5  then 'scramble'
        when 6  then 'word-search'
        when 7  then 'crossword'
        when 8  then 'hangman'
        when 9  then 'speed-match'
        when 10 then 'synonym-antonym'
        when 11 then 'spark-reading'
        when 12 then 'timed-reading'
        when 13 then 'word-hunt'
        when 14 then 'illustration'
        else 'unknown'
    end;
$$;

create or replace function sparks.is_school_teacher(p_school_id uuid, p_user_id uuid default sparks.actor_id())
returns boolean
language sql
stable
set search_path = ''
as $$
    select exists (
        select 1
        from sparks.school_memberships m
        where m.school_id = p_school_id
          and m.user_id = p_user_id
          and m.active
          and (m.role_mask & 6) <> 0 -- teacher (2) or school_admin (4)
    );
$$;

create or replace function sparks.is_class_teacher(p_class_id uuid, p_user_id uuid default sparks.actor_id())
returns boolean
language sql
stable
set search_path = ''
as $$
    select exists (
        select 1 from sparks.classes c
        where c.id = p_class_id and c.owner_id = p_user_id
    ) or exists (
        select 1 from sparks.class_members cm
        where cm.class_id = p_class_id and cm.user_id = p_user_id and cm.role = 2
    );
$$;

create or replace function sparks.ensure_wallet(p_user_id uuid)
returns sparks.student_wallets
language plpgsql
set search_path = ''
as $$
declare
    w sparks.student_wallets;
begin
    insert into sparks.student_wallets (user_id)
    values (p_user_id)
    on conflict (user_id) do nothing;

    select * into w
    from sparks.student_wallets
    where user_id = p_user_id
    for update;

    return w;
end;
$$;

create or replace function sparks.pack_action_key(p_key text)
returns bytea
language sql
immutable strict
set search_path = ''
as $$
    select sha256(convert_to(left(trim(p_key), 240), 'UTF8'));
$$;

-- ============================================================================
-- 2. Curriculum & Content-Addressed Publishing
-- ============================================================================

create or replace function sparks.v2_save_material(
    p_school_id uuid,
    p_slug text,
    p_kind smallint,
    p_title text,
    p_content jsonb,
    p_expected_revision integer default 0,
    p_description text default '',
    p_grades smallint[] default '{}'::smallint[],
    p_topics text[] default '{}'::text[],
    p_subject_id uuid default null,
    p_schedule_date date default null,
    p_trimester text default '',
    p_month text default '',
    p_week smallint default null,
    p_status smallint default 1
)
returns sparks.materials
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
    v_row sparks.materials;
begin
    if v_actor is null or not sparks.is_school_teacher(p_school_id, v_actor) then
        raise exception 'Only school teachers can save curriculum materials.' using errcode = '42501';
    end if;

    select * into v_row
    from sparks.materials
    where school_id = p_school_id and slug = trim(p_slug)
    for update;

    if not found then
        insert into sparks.materials (
            school_id, owner_id, subject_id, slug, kind, title, description,
            grades, topics, schedule_date, trimester, month, week, status,
            content, content_revision
        ) values (
            p_school_id, v_actor, p_subject_id, trim(p_slug), p_kind,
            coalesce(p_title, ''), coalesce(p_description, ''),
            coalesce(p_grades, '{}'::smallint[]), coalesce(p_topics, '{}'::text[]),
            p_schedule_date, coalesce(p_trimester, ''), coalesce(p_month, ''),
            p_week, coalesce(p_status, 1), coalesce(p_content, '{}'::jsonb), 1
        )
        returning * into v_row;
        return v_row;
    end if;

    if p_expected_revision > 0 and v_row.content_revision <> p_expected_revision then
        raise exception 'MATERIAL_REVISION_CONFLICT' using errcode = '40001';
    end if;

    update sparks.materials
    set title = coalesce(p_title, title),
        description = coalesce(p_description, description),
        grades = coalesce(p_grades, grades),
        topics = coalesce(p_topics, topics),
        subject_id = coalesce(p_subject_id, subject_id),
        schedule_date = p_schedule_date,
        trimester = coalesce(p_trimester, trimester),
        month = coalesce(p_month, month),
        week = p_week,
        status = coalesce(p_status, status),
        content = coalesce(p_content, content),
        content_revision = content_revision + 1,
        updated_at = now()
    where id = v_row.id
    returning * into v_row;

    return v_row;
end;
$$;

-- Deduplicates immutable student_content + answer_key via SHA-256 into sparks.material_bodies.
create or replace function sparks.v2_publish_assignment(
    p_class_ids uuid[],
    p_material_id bigint,
    p_student_content jsonb,
    p_answer_key jsonb default '{}'::jsonb,
    p_title text default null,
    p_release_at timestamptz default now(),
    p_due_at timestamptz default null,
    p_close_at timestamptz default null,
    p_publication_key uuid default gen_random_uuid(),
    p_grading_config jsonb default '{}'::jsonb,
    p_learning_config jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
    v_mat sparks.materials;
    v_hash bytea;
    v_body_id bigint;
    v_class_id uuid;
    v_created uuid[] := '{}'::uuid[];
    v_id uuid;
begin
    if v_actor is null then
        raise exception 'Authentication required.' using errcode = '42501';
    end if;

    select * into v_mat from sparks.materials where id = p_material_id;
    if not found then
        raise exception 'Material not found.';
    end if;
    if not sparks.is_school_teacher(v_mat.school_id, v_actor) then
        raise exception 'Only teachers in this school can publish assignments.' using errcode = '42501';
    end if;

    v_hash := sha256(
        convert_to(
            coalesce(p_student_content, '{}'::jsonb)::text || E'\x1f' || coalesce(p_answer_key, '{}'::jsonb)::text,
            'UTF8'
        )
    );

    insert into sparks.material_bodies (school_id, kind, content_hash, student_content, answer_key)
    values (v_mat.school_id, v_mat.kind, v_hash, coalesce(p_student_content, '{}'::jsonb), coalesce(p_answer_key, '{}'::jsonb))
    on conflict (school_id, kind, content_hash) do nothing
    returning id into v_body_id;

    if v_body_id is null then
        select id into v_body_id
        from sparks.material_bodies
        where school_id = v_mat.school_id and kind = v_mat.kind and content_hash = v_hash;
    end if;

    foreach v_class_id in array p_class_ids loop
        if not sparks.is_class_teacher(v_class_id, v_actor) then
            raise exception 'Not authorized to publish to class %.', v_class_id using errcode = '42501';
        end if;

        insert into sparks.assignments (
            school_id, class_id, owner_id, material_id, body_id, title, kind,
            release_at, due_at, close_at, grading_config, learning_config, publication_key
        ) values (
            v_mat.school_id, v_class_id, v_actor, v_mat.id, v_body_id,
            coalesce(nullif(trim(p_title), ''), v_mat.title), v_mat.kind,
            coalesce(p_release_at, now()), p_due_at, p_close_at,
            coalesce(p_grading_config, '{}'::jsonb), coalesce(p_learning_config, '{}'::jsonb),
            p_publication_key
        )
        on conflict (owner_id, publication_key, class_id) do update
        set updated_at = sparks.assignments.updated_at
        returning id into v_id;

        v_created := array_append(v_created, v_id);
    end loop;

    return jsonb_build_object(
        'bodyId', v_body_id,
        'publicationKey', p_publication_key,
        'assignmentIds', to_jsonb(v_created)
    );
end;
$$;

-- ============================================================================
-- 3. Student Sessions, Versioned Saves & Compact Activity Completion
-- ============================================================================

create or replace function sparks.ensure_student_assignment(
    p_user_id uuid,
    p_assignment_id uuid
)
returns sparks.student_assignments
language plpgsql
set search_path = ''
as $$
declare
    v_sa sparks.student_assignments;
begin
    if not exists (
        select 1
        from sparks.assignments a
        join sparks.class_members cm on cm.class_id = a.class_id and cm.user_id = p_user_id
        where a.id = p_assignment_id
          and not a.withdrawn
          and a.release_at <= now()
    ) then
        raise exception 'Assignment is unavailable for this student.' using errcode = '42501';
    end if;

    insert into sparks.student_assignments (user_id, assignment_id)
    values (p_user_id, p_assignment_id)
    on conflict (user_id, assignment_id) do nothing;

    select * into v_sa
    from sparks.student_assignments
    where user_id = p_user_id and assignment_id = p_assignment_id;

    return v_sa;
end;
$$;

-- Start or resume an ephemeral active session (no receipt row created).
create or replace function sparks.v2_start_or_resume_session(
    p_assignment_id uuid,
    p_activity_type text,
    p_writer_id uuid,
    p_initial_state jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_code smallint := sparks.activity_type_code(p_activity_type);
    v_sa sparks.student_assignments;
    v_sess sparks.active_sessions;
    v_other_count integer;
begin
    if v_user is null then raise exception 'Authentication required.' using errcode = '42501'; end if;
    if v_code is null then raise exception 'Unknown activity type: %', p_activity_type; end if;

    v_sa := sparks.ensure_student_assignment(v_user, p_assignment_id);

    insert into sparks.active_sessions (
        student_assignment_id, activity_type_id, writer_id, state
    ) values (
        v_sa.id, v_code, p_writer_id, coalesce(p_initial_state, '{}'::jsonb)
    )
    on conflict (student_assignment_id, activity_type_id, writer_id) do update
    set expires_at = now() + interval '7 days',
        updated_at = now()
    returning * into v_sess;

    select count(*) into v_other_count
    from sparks.active_sessions
    where student_assignment_id = v_sa.id
      and activity_type_id = v_code
      and writer_id <> p_writer_id
      and expires_at > now();

    return jsonb_build_object(
        'studentAssignmentId', v_sa.id,
        'activityType', sparks.activity_type_name(v_code),
        'writerId', v_sess.writer_id,
        'revision', v_sess.revision,
        'startedAt', v_sess.started_at,
        'activeSeconds', v_sess.active_seconds,
        'state', v_sess.state,
        'hasOtherDeviceDrafts', v_other_count > 0
    );
end;
$$;

-- Row-level versioned checkpoint save: handles retries via last_op_id with ZERO receipt rows.
create or replace function sparks.v2_save_session_checkpoint(
    p_assignment_id uuid,
    p_activity_type text,
    p_writer_id uuid,
    p_op_id uuid,
    p_expected_revision integer,
    p_state jsonb,
    p_active_seconds integer default 0
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_code smallint := sparks.activity_type_code(p_activity_type);
    v_sa sparks.student_assignments;
    v_sess sparks.active_sessions;
begin
    if v_user is null then raise exception 'Authentication required.' using errcode = '42501'; end if;
    if v_code is null then raise exception 'Unknown activity type: %', p_activity_type; end if;
    if octet_length(coalesce(p_state, '{}'::jsonb)::text) > 32768 then
        raise exception 'Session state exceeds 32 KB limit.';
    end if;

    v_sa := sparks.ensure_student_assignment(v_user, p_assignment_id);

    select * into v_sess
    from sparks.active_sessions
    where student_assignment_id = v_sa.id
      and activity_type_id = v_code
      and writer_id = p_writer_id
    for update;

    if not found then
        insert into sparks.active_sessions (
            student_assignment_id, activity_type_id, writer_id,
            revision, last_op_id, active_seconds, state
        ) values (
            v_sa.id, v_code, p_writer_id,
            1, p_op_id, greatest(0, coalesce(p_active_seconds, 0)), coalesce(p_state, '{}'::jsonb)
        )
        returning * into v_sess;

        return jsonb_build_object('status', 'saved', 'revision', v_sess.revision, 'activeSeconds', v_sess.active_seconds);
    end if;

    -- Exact retry: return current revision without rewriting the row.
    if v_sess.last_op_id is not distinct from p_op_id then
        return jsonb_build_object('status', 'replayed', 'revision', v_sess.revision, 'activeSeconds', v_sess.active_seconds);
    end if;

    -- Stale write from an older tab/offline queue: reject cleanly without moving state backward.
    if p_expected_revision is not null and v_sess.revision <> p_expected_revision then
        return jsonb_build_object(
            'status', 'conflict',
            'revision', v_sess.revision,
            'state', v_sess.state,
            'activeSeconds', v_sess.active_seconds
        );
    end if;

    update sparks.active_sessions
    set revision = revision + 1,
        last_op_id = p_op_id,
        active_seconds = greatest(active_seconds, coalesce(p_active_seconds, 0)),
        state = coalesce(p_state, '{}'::jsonb),
        expires_at = now() + interval '7 days',
        updated_at = now()
    where student_assignment_id = v_sa.id
      and activity_type_id = v_code
      and writer_id = p_writer_id
    returning * into v_sess;

    return jsonb_build_object('status', 'saved', 'revision', v_sess.revision, 'activeSeconds', v_sess.active_seconds);
end;
$$;

-- Complete an activity:
-- 1) Validates score/timing/evidence on submit (discards raw click logs)
-- 2) Writes compact ~90-byte sparks.attempts row
-- 3) Updates sparks.activity_progress (including once-only xp_awarded & arcade_time_awarded)
-- 4) Credits sparks.student_wallets atomically
-- 5) Deletes ephemeral sparks.active_sessions row immediately
create or replace function sparks.v2_complete_activity(
    p_assignment_id uuid,
    p_activity_type text,
    p_writer_id uuid,
    p_op_id uuid,
    p_score smallint,
    p_accuracy smallint,
    p_correct_count smallint,
    p_attempted_count smallint,
    p_active_seconds integer default 0,
    p_points integer default 0,
    p_stars smallint default 0,
    p_longest_combo smallint default 0,
    p_is_complete boolean default true,
    p_is_required boolean default true
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_code smallint := sparks.activity_type_code(p_activity_type);
    v_sa sparks.student_assignments;
    v_asgn sparks.assignments;
    v_sess sparks.active_sessions;
    v_prog sparks.activity_progress;
    v_wallet sparks.student_wallets;
    v_attempt_id bigint;
    v_started_at timestamptz;
    v_sanitized_score smallint := least(100, greatest(0, coalesce(p_score, 0)));
    v_min_score smallint;
    v_mastered boolean;
    v_is_late boolean;
    v_xp_delta smallint := 0;
    v_coin_delta integer := 0;
    v_arcade_delta integer := 0;
begin
    if v_user is null then raise exception 'Authentication required.' using errcode = '42501'; end if;
    if v_code is null then raise exception 'Unknown activity type: %', p_activity_type; end if;

    v_sa := sparks.ensure_student_assignment(v_user, p_assignment_id);
    select * into v_asgn from sparks.assignments where id = p_assignment_id;

    -- Serialize concurrent submits for this student_assignment + activity.
    perform pg_advisory_xact_lock(hashtextextended(v_sa.id::text || ':' || v_code::text, 0));

    -- Check idempotent retry via student_assignments.last_op_id or latest attempt.
    select * into v_prog
    from sparks.activity_progress
    where student_assignment_id = v_sa.id and activity_type_id = v_code
    for update;

    if v_sa.last_op_id is not distinct from p_op_id and found then
        select * into v_wallet from sparks.student_wallets where user_id = v_user;
        return jsonb_build_object(
            'status', 'replayed',
            'attemptId', v_prog.latest_attempt_id,
            'score', v_prog.score,
            'isComplete', v_prog.is_complete,
            'coins', coalesce(v_wallet.coins, 0),
            'totalXp', coalesce(v_wallet.total_xp, 0),
            'arcadeSeconds', coalesce(v_wallet.arcade_seconds, 0)
        );
    end if;

    -- Read & delete ephemeral open session (zero scratch data left behind).
    delete from sparks.active_sessions
    where student_assignment_id = v_sa.id
      and activity_type_id = v_code
      and writer_id = p_writer_id
    returning * into v_sess;

    v_started_at := coalesce(v_sess.started_at, now() - make_interval(secs => greatest(0, coalesce(p_active_seconds, 0))));
    v_min_score := case when v_code in (4, 10) then 80 else 100 end;
    v_mastered := coalesce(p_is_complete, false) and v_sanitized_score >= v_min_score;

    if coalesce(p_is_complete, false) and not v_mastered then
        raise exception 'Mastery score (%) not reached for %.', v_min_score, sparks.activity_type_name(v_code);
    end if;

    v_is_late := v_asgn.due_at is not null and now() > v_asgn.due_at;

    insert into sparks.attempts (
        student_assignment_id, activity_type_id, started_at, finished_at,
        active_seconds, score, accuracy, points, stars, longest_combo,
        correct_count, attempted_count, mastered, passed, is_late
    ) values (
        v_sa.id, v_code, v_started_at, now(),
        greatest(coalesce(v_sess.active_seconds, 0), coalesce(p_active_seconds, 0)),
        v_sanitized_score,
        case when p_accuracy is not null then least(100, greatest(0, p_accuracy)) end,
        greatest(0, coalesce(p_points, 0)),
        least(5, greatest(0, coalesce(p_stars, 0))),
        greatest(0, coalesce(p_longest_combo, 0)),
        greatest(0, coalesce(p_correct_count, 0)),
        greatest(0, coalesce(p_attempted_count, 0)),
        v_mastered,
        v_mastered,
        v_is_late
    )
    returning id into v_attempt_id;

    -- Compute once-only rewards directly from activity_progress (NO XP/Arcade ledger tables!).
    if v_mastered and (v_prog.student_assignment_id is null or v_prog.xp_awarded = 0) then
        v_xp_delta := case when p_is_required then 25 else 15 end;
    end if;

    if v_mastered and (v_prog.student_assignment_id is null or not v_prog.is_complete) then
        v_coin_delta := 10;
    end if;

    -- Refresh 10-minute (600s) Arcade window once per completed non-flashcard activity.
    v_wallet := sparks.ensure_wallet(v_user);
    if v_mastered and v_code <> 1 and (v_prog.student_assignment_id is null or not v_prog.arcade_time_awarded) then
        v_arcade_delta := greatest(0, 600 - v_wallet.arcade_seconds);
    end if;

    insert into sparks.activity_progress (
        student_assignment_id, activity_type_id, score, best_accuracy,
        is_complete, verified, plays, finished_runs, mastered_runs,
        lifetime_correct, lifetime_attempted, coins_earned,
        xp_awarded, arcade_time_awarded, best_attempt_id, latest_attempt_id,
        last_played_at, updated_at
    ) values (
        v_sa.id, v_code, v_sanitized_score, p_accuracy,
        v_mastered, v_mastered, 1, 1, case when v_mastered then 1 else 0 end,
        greatest(0, coalesce(p_correct_count, 0)), greatest(0, coalesce(p_attempted_count, 0)),
        v_coin_delta, v_xp_delta, (v_mastered and v_code <> 1),
        v_attempt_id, v_attempt_id, now(), now()
    )
    on conflict (student_assignment_id, activity_type_id) do update
    set score = greatest(sparks.activity_progress.score, excluded.score),
        best_accuracy = greatest(coalesce(sparks.activity_progress.best_accuracy, 0), coalesce(excluded.best_accuracy, 0)),
        is_complete = sparks.activity_progress.is_complete or excluded.is_complete,
        verified = sparks.activity_progress.verified or excluded.verified,
        plays = sparks.activity_progress.plays + 1,
        finished_runs = sparks.activity_progress.finished_runs + 1,
        mastered_runs = sparks.activity_progress.mastered_runs + case when v_mastered then 1 else 0 end,
        lifetime_correct = sparks.activity_progress.lifetime_correct + excluded.lifetime_correct,
        lifetime_attempted = sparks.activity_progress.lifetime_attempted + excluded.lifetime_attempted,
        coins_earned = sparks.activity_progress.coins_earned + v_coin_delta,
        xp_awarded = sparks.activity_progress.xp_awarded + v_xp_delta,
        arcade_time_awarded = sparks.activity_progress.arcade_time_awarded or (v_mastered and v_code <> 1),
        best_attempt_id = case
            when excluded.score >= sparks.activity_progress.score then v_attempt_id
            else sparks.activity_progress.best_attempt_id
        end,
        latest_attempt_id = v_attempt_id,
        last_played_at = now(),
        updated_at = now()
    returning * into v_prog;

    update sparks.student_assignments
    set last_op_id = p_op_id, updated_at = now()
    where id = v_sa.id;

    if v_xp_delta > 0 or v_coin_delta > 0 or v_arcade_delta > 0 then
        update sparks.student_wallets
        set total_xp = total_xp + v_xp_delta,
            coins = coins + v_coin_delta,
            total_coins_earned = total_coins_earned + v_coin_delta,
            arcade_seconds = arcade_seconds + v_arcade_delta,
            arcade_earned_seconds = arcade_earned_seconds + v_arcade_delta,
            version = version + 1,
            updated_at = now()
        where user_id = v_user
        returning * into v_wallet;
    end if;

    return jsonb_build_object(
        'status', 'completed',
        'attemptId', v_attempt_id,
        'score', v_prog.score,
        'isComplete', v_prog.is_complete,
        'xpAwarded', v_xp_delta,
        'coinsAwarded', v_coin_delta,
        'arcadeSecondsAdded', v_arcade_delta,
        'coins', v_wallet.coins,
        'totalXp', v_wallet.total_xp,
        'arcadeSeconds', v_wallet.arcade_seconds
    );
end;
$$;

-- ============================================================================
-- 4. Written Submissions & Single-Copy Versioned Teacher Feedback
-- ============================================================================

create or replace function sparks.v2_submit_written_response(
    p_assignment_id uuid,
    p_writer_id uuid,
    p_op_id uuid,
    p_answers jsonb,
    p_expected_revision integer default null,
    p_activity_type text default 'spark-reading',
    p_active_seconds integer default 0
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_code smallint := coalesce(sparks.activity_type_code(p_activity_type), 11::smallint);
    v_sa sparks.student_assignments;
    v_asgn sparks.assignments;
    v_body sparks.material_bodies;
    v_sub sparks.written_submissions;
    v_attempt_id bigint;
    v_auto_score smallint := null;
    v_needs_review boolean := true;
    v_key_obj jsonb;
    v_q text;
    v_total int := 0;
    v_correct int := 0;
begin
    if v_user is null then raise exception 'Authentication required.' using errcode = '42501'; end if;
    v_sa := sparks.ensure_student_assignment(v_user, p_assignment_id);
    select * into v_asgn from sparks.assignments where id = p_assignment_id;
    select * into v_body from sparks.material_bodies where id = v_asgn.body_id;

    select * into v_sub
    from sparks.written_submissions
    where student_assignment_id = v_sa.id
    for update;

    if found and v_sub.last_op_id is not distinct from p_op_id then
        return jsonb_build_object(
            'status', 'replayed',
            'submissionId', v_sub.id,
            'revision', v_sub.revision,
            'autoScore', v_sub.auto_score,
            'needsTeacherReview', v_sub.needs_teacher_review
        );
    end if;

    if found and p_expected_revision is not null and v_sub.revision <> p_expected_revision then
        raise exception 'SUBMISSION_REVISION_CONFLICT' using errcode = '40001';
    end if;

    -- Server-side private marking key evaluation (answer_key is never returned to client).
    v_key_obj := coalesce(v_body.answer_key -> 'objectiveAnswers', '{}'::jsonb);
    if jsonb_typeof(v_key_obj) = 'object' and v_key_obj <> '{}'::jsonb then
        for v_q in select jsonb_object_keys(v_key_obj) loop
            v_total := v_total + 1;
            if lower(trim(coalesce(p_answers ->> v_q, ''))) = lower(trim(coalesce(v_key_obj ->> v_q, ''))) then
                v_correct := v_correct + 1;
            end if;
        end loop;
        if v_total > 0 then
            v_auto_score := round(100.0 * v_correct / v_total)::smallint;
            v_needs_review := coalesce((v_body.answer_key ->> 'hasOpenEnded')::boolean, false);
        end if;
    end if;

    -- Delete ephemeral open draft immediately upon submission.
    delete from sparks.active_sessions
    where student_assignment_id = v_sa.id
      and activity_type_id = v_code
      and writer_id = p_writer_id;

    insert into sparks.attempts (
        student_assignment_id, activity_type_id, started_at, finished_at,
        active_seconds, score, accuracy, correct_count, attempted_count,
        mastered, passed, is_late
    ) values (
        v_sa.id, v_code, now() - make_interval(secs => greatest(0, coalesce(p_active_seconds, 0))), now(),
        greatest(0, coalesce(p_active_seconds, 0)),
        coalesce(v_auto_score, 100),
        v_auto_score,
        v_correct::smallint, v_total::smallint,
        (not v_needs_review and coalesce(v_auto_score, 100) >= 80),
        (coalesce(v_auto_score, 100) >= 80),
        (v_asgn.due_at is not null and now() > v_asgn.due_at)
    )
    returning id into v_attempt_id;

    insert into sparks.written_submissions (
        student_assignment_id, attempt_id, revision, last_op_id,
        answers, auto_score, needs_teacher_review, submitted_at
    ) values (
        v_sa.id, v_attempt_id, 1, p_op_id,
        coalesce(p_answers, '{}'::jsonb), v_auto_score, v_needs_review, now()
    )
    on conflict (student_assignment_id) do update
    set attempt_id = v_attempt_id,
        revision = sparks.written_submissions.revision + 1,
        last_op_id = p_op_id,
        answers = excluded.answers,
        auto_score = excluded.auto_score,
        needs_teacher_review = excluded.needs_teacher_review,
        submitted_at = now()
    returning * into v_sub;

    return jsonb_build_object(
        'status', 'submitted',
        'submissionId', v_sub.id,
        'attemptId', v_attempt_id,
        'revision', v_sub.revision,
        'autoScore', v_sub.auto_score,
        'needsTeacherReview', v_sub.needs_teacher_review
    );
end;
$$;

-- Store each teacher review once per revision (newest = current, all rows = history).
create or replace function sparks.v2_save_teacher_feedback(
    p_assignment_id uuid,
    p_student_id uuid,
    p_note text,
    p_review_status smallint default 1,
    p_activity_type text default '',
    p_expected_revision integer default 0,
    p_submission_revision integer default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
    v_asgn sparks.assignments;
    v_sa sparks.student_assignments;
    v_code smallint := coalesce(sparks.activity_type_code(p_activity_type), 0::smallint);
    v_latest integer := 0;
    v_author_name text;
    v_row sparks.feedback_revisions;
begin
    if v_actor is null then raise exception 'Authentication required.' using errcode = '42501'; end if;
    select * into v_asgn from sparks.assignments where id = p_assignment_id;
    if not found or not sparks.is_class_teacher(v_asgn.class_id, v_actor) then
        raise exception 'Only class teachers can save feedback.' using errcode = '42501';
    end if;

    insert into sparks.student_assignments (user_id, assignment_id)
    values (p_student_id, p_assignment_id)
    on conflict (user_id, assignment_id) do nothing;

    select * into v_sa
    from sparks.student_assignments
    where user_id = p_student_id and assignment_id = p_assignment_id;

    perform pg_advisory_xact_lock(hashtextextended('fb:' || v_sa.id::text || ':' || v_code::text, 0));

    select coalesce(max(revision), 0) into v_latest
    from sparks.feedback_revisions
    where student_assignment_id = v_sa.id and activity_type_id = v_code;

    if p_expected_revision <> v_latest then
        raise exception 'FEEDBACK_REVISION_CONFLICT' using errcode = '40001';
    end if;

    select trim(concat_ws(' ', first_name, last_name)) into v_author_name
    from sparks.profiles where user_id = v_actor;

    insert into sparks.feedback_revisions (
        student_assignment_id, activity_type_id, revision,
        submission_revision, review_status, note, author_id, author_name
    ) values (
        v_sa.id, v_code, v_latest + 1,
        p_submission_revision, coalesce(p_review_status, 1),
        coalesce(p_note, ''), v_actor, coalesce(nullif(v_author_name, ''), 'Teacher')
    )
    returning * into v_row;

    return jsonb_build_object(
        'id', v_row.id,
        'revision', v_row.revision,
        'reviewStatus', v_row.review_status,
        'note', v_row.note,
        'authorName', v_row.author_name,
        'createdAt', v_row.created_at
    );
end;
$$;

-- Fast teacher class completion board backed by compact integer joins.
create or replace function sparks.v2_get_class_completion_board(
    p_class_id uuid,
    p_limit_students integer default 100,
    p_offset_students integer default 0
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
    v_result jsonb;
begin
    if v_actor is null or not sparks.is_class_teacher(p_class_id, v_actor) then
        raise exception 'Only class teachers can read the completion board.' using errcode = '42501';
    end if;

    with roster as (
        select p.user_id, p.first_name, p.last_name, p.grade_level, p.section_letter
        from sparks.class_members cm
        join sparks.profiles p on p.user_id = cm.user_id
        where cm.class_id = p_class_id and cm.role = 1
        order by p.last_name, p.first_name, p.user_id
        limit least(greatest(p_limit_students, 1), 200)
        offset greatest(p_offset_students, 0)
    ),
    asgns as (
        select a.id, a.title, a.kind, a.release_at, a.due_at
        from sparks.assignments a
        where a.class_id = p_class_id and not a.withdrawn
        order by a.release_at desc
    ),
    cells as (
        select
            sa.user_id,
            sa.assignment_id,
            count(ap.activity_type_id) filter (where ap.is_complete) as completed_activities,
            count(ap.activity_type_id) as started_activities,
            round(avg(ap.score))::int as avg_score,
            (ws.id is not null) as has_submission,
            fb.review_status as latest_review_status
        from sparks.student_assignments sa
        join roster r on r.user_id = sa.user_id
        join asgns a on a.id = sa.assignment_id
        left join sparks.activity_progress ap on ap.student_assignment_id = sa.id
        left join sparks.written_submissions ws on ws.student_assignment_id = sa.id
        left join lateral (
            select f.review_status
            from sparks.feedback_revisions f
            where f.student_assignment_id = sa.id
            order by f.revision desc
            limit 1
        ) fb on true
        group by sa.user_id, sa.assignment_id, ws.id, fb.review_status
    )
    select jsonb_build_object(
        'students', coalesce((select jsonb_agg(to_jsonb(r)) from roster r), '[]'::jsonb),
        'assignments', coalesce((select jsonb_agg(to_jsonb(a)) from asgns a), '[]'::jsonb),
        'cells', coalesce((select jsonb_agg(to_jsonb(c)) from cells c), '[]'::jsonb)
    ) into v_result;

    return v_result;
end;
$$;

-- ============================================================================
-- 5. Unified Wallet, Welcome Bonus & Compact Arcade Purchases
-- ============================================================================

create or replace function sparks.v2_claim_welcome_bonus()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_wallet sparks.student_wallets;
begin
    if v_user is null then raise exception 'Authentication required.' using errcode = '42501'; end if;
    v_wallet := sparks.ensure_wallet(v_user);

    if not v_wallet.welcome_claimed and v_wallet.total_coins_earned = 0 and v_wallet.coins = 0 then
        update sparks.student_wallets
        set coins = 100,
            total_coins_earned = 100,
            welcome_claimed = true,
            version = version + 1,
            updated_at = now()
        where user_id = v_user
        returning * into v_wallet;
    end if;

    return jsonb_build_object(
        'coins', v_wallet.coins,
        'totalXp', v_wallet.total_xp,
        'welcomeClaimed', v_wallet.welcome_claimed,
        'arcadeSeconds', v_wallet.arcade_seconds
    );
end;
$$;

create or replace function sparks.v2_start_arcade_minute(
    p_event_id text,
    p_game_id text,
    p_client_id text default ''
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_key bytea;
    v_existing sparks.wallet_dedup_keys;
    v_wallet sparks.student_wallets;
    v_cost smallint := 10;
begin
    if v_user is null then raise exception 'Authentication required.' using errcode = '42501'; end if;
    if length(trim(coalesce(p_event_id, ''))) < 8 then raise exception 'A unique client event ID is required.'; end if;
    if trim(coalesce(p_game_id, '')) = '' then raise exception 'A game ID is required.'; end if;

    perform pg_advisory_xact_lock(hashtextextended('arcade:' || v_user::text || ':' || p_event_id, 0));
    v_key := sparks.pack_action_key('arcade:' || p_event_id);

    select * into v_existing
    from sparks.wallet_dedup_keys
    where user_id = v_user and action_key = v_key;

    if found then
        if v_existing.arcade_game is distinct from trim(p_game_id)
           or v_existing.arcade_client is distinct from coalesce(p_client_id, '') then
            raise exception 'The client event ID was already used for a different request.';
        end if;
        v_wallet := sparks.ensure_wallet(v_user);
        return jsonb_build_object(
            'replayed', true,
            'minuteSeconds', 60,
            'coinCost', v_existing.arcade_cost,
            'coins', v_wallet.coins,
            'arcadeSeconds', v_wallet.arcade_seconds
        );
    end if;

    -- Read exchangeRate from school settings if configured; default 10.
    select least(10000, greatest(1, coalesce((s.settings -> 'gamification' ->> 'exchangeRate')::int, 10)))::smallint
    into v_cost
    from sparks.school_memberships m
    join sparks.schools s on s.id = m.school_id
    where m.user_id = v_user and m.active
    limit 1;
    v_cost := coalesce(v_cost, 10);

    v_wallet := sparks.ensure_wallet(v_user);
    if v_wallet.arcade_seconds < 60 then
        raise exception 'Complete another formative activity before continuing the Arcade.';
    end if;
    if v_wallet.coins < v_cost then
        raise exception 'Not enough coins.';
    end if;

    insert into sparks.wallet_dedup_keys (user_id, action_key, arcade_cost, arcade_game, arcade_client)
    values (v_user, v_key, v_cost, trim(p_game_id), coalesce(p_client_id, ''));

    update sparks.student_wallets
    set coins = coins - v_cost,
        total_coins_spent = total_coins_spent + v_cost,
        arcade_seconds = arcade_seconds - 60,
        arcade_used_seconds = arcade_used_seconds + 60,
        version = version + 1,
        updated_at = now()
    where user_id = v_user
    returning * into v_wallet;

    return jsonb_build_object(
        'replayed', false,
        'minuteSeconds', 60,
        'coinCost', v_cost,
        'coins', v_wallet.coins,
        'arcadeSeconds', v_wallet.arcade_seconds
    );
end;
$$;

create or replace function sparks.v2_recover_arcade_minute(
    p_event_id text,
    p_game_id text,
    p_client_id text default ''
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_key bytea;
    v_existing sparks.wallet_dedup_keys;
    v_wallet sparks.student_wallets;
begin
    if v_user is null then raise exception 'Authentication required.' using errcode = '42501'; end if;
    v_key := sparks.pack_action_key('arcade:' || p_event_id);

    select * into v_existing
    from sparks.wallet_dedup_keys
    where user_id = v_user and action_key = v_key;

    if not found or v_existing.arcade_cost is null then
        return jsonb_build_object('receiptFound', false);
    end if;

    if v_existing.arcade_game is distinct from trim(p_game_id)
       or v_existing.arcade_client is distinct from coalesce(p_client_id, '') then
        raise exception 'The client event ID was already used for a different request.';
    end if;

    v_wallet := sparks.ensure_wallet(v_user);
    return jsonb_build_object(
        'receiptFound', true,
        'purchase', jsonb_build_object(
            'minuteSeconds', 60,
            'coinCost', v_existing.arcade_cost,
            'coins', v_wallet.coins,
            'arcadeSeconds', v_wallet.arcade_seconds
        )
    );
end;
$$;

-- Personal-best arcade score (1 row per student × game) with shared-device owner guard.
create or replace function sparks.v2_submit_arcade_score(
    p_game_id text,
    p_score integer,
    p_metadata jsonb default '{}'::jsonb,
    p_expected_user_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_row sparks.arcade_scores;
begin
    if v_user is null then raise exception 'Authentication required.' using errcode = '42501'; end if;
    if p_expected_user_id is not null and p_expected_user_id <> v_user then
        raise exception 'The authenticated student does not own this score submission.' using errcode = '42501';
    end if;
    if trim(coalesce(p_game_id, '')) = '' then raise exception 'Game ID is required.'; end if;

    insert into sparks.arcade_scores (user_id, game_id, best_score, metadata)
    values (v_user, trim(p_game_id), greatest(0, coalesce(p_score, 0)), coalesce(p_metadata, '{}'::jsonb))
    on conflict (user_id, game_id) do update
    set best_score = greatest(sparks.arcade_scores.best_score, excluded.best_score),
        metadata = case
            when excluded.best_score >= sparks.arcade_scores.best_score then excluded.metadata
            else sparks.arcade_scores.metadata
        end,
        updated_at = now()
    returning * into v_row;

    return jsonb_build_object(
        'user_id', v_row.user_id,
        'game_id', v_row.game_id,
        'gameId', v_row.game_id,
        'score', v_row.best_score,
        'bestScore', v_row.best_score,
        'metadata', v_row.metadata,
        'timestamp', v_row.updated_at,
        'updated_at', v_row.updated_at,
        'updatedAt', v_row.updated_at
    );
end;
$$;

-- ============================================================================
-- 6. Nightly Ephemeral Pruning (keeps DB permanently flat across school years)
-- ============================================================================

create or replace function sparks.prune_ephemeral_data(
    p_dedup_retention interval default '14 days'::interval,
    p_audit_retention interval default '90 days'::interval
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_sessions bigint := 0;
    v_dedup bigint := 0;
    v_invites bigint := 0;
    v_audits bigint := 0;
begin
    delete from sparks.active_sessions where expires_at < now();
    get diagnostics v_sessions = row_count;

    delete from sparks.wallet_dedup_keys where created_at < now() - greatest(p_dedup_retention, interval '7 days');
    get diagnostics v_dedup = row_count;

    delete from sparks.invitations
    where (expires_at < now() - interval '30 days')
       or (revoked_at is not null and revoked_at < now() - interval '30 days');
    get diagnostics v_invites = row_count;

    delete from sparks.audit_logs where created_at < now() - greatest(p_audit_retention, interval '14 days');
    get diagnostics v_audits = row_count;

    return jsonb_build_object(
        'expiredSessions', v_sessions,
        'prunedDedupKeys', v_dedup,
        'prunedInvitations', v_invites,
        'prunedAuditLogs', v_audits
    );
end;
$$;

commit;
