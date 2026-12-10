-- ============================================================================
-- Sparks v2 — Slice 2B: Student Progress Snapshots, Sessions, Unit Work & Sparks
-- Runs cleanly on top of 01..09 using ONLY the 25 sparks.* tables.
-- Zero raw click-by-click evidence stored (Decision A1); active_sessions are
-- overwritten in place and deleted on completion.
-- ============================================================================

begin;

-- 1) Helper: parse 'assignment:<uuid>' -> uuid (or null)
create or replace function sparks.parse_assignment_unit_key(p_unit_key text)
returns uuid
language plpgsql
immutable
set search_path = ''
as $$
declare
    v_raw text := trim(coalesce(p_unit_key, ''));
begin
    if v_raw ~* '^assignment:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        return substring(v_raw from 12)::uuid;
    end if;
    if v_raw ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        return v_raw::uuid;
    end if;
    return null;
end;
$$;

-- 2) Helper: deterministic UUID from arbitrary text event/edit IDs (MD5-formatted UUID)
create or replace function sparks.text_to_op_uuid(p_text text)
returns uuid
language sql
immutable
set search_path = ''
as $$
    select (
        substr(md5(coalesce(p_text, '')), 1, 8) || '-' ||
        substr(md5(coalesce(p_text, '')), 9, 4) || '-' ||
        substr(md5(coalesce(p_text, '')), 13, 4) || '-' ||
        substr(md5(coalesce(p_text, '')), 17, 4) || '-' ||
        substr(md5(coalesce(p_text, '')), 21, 12)
    )::uuid;
$$;

-- 3) Helper: compact unit progress JSON for a single student × assignment
create or replace function sparks.build_unit_progress_json(
    p_user_id uuid,
    p_assignment_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_meta record;
    v_sa sparks.student_assignments;
    v_scores jsonb := '{}'::jsonb;
    v_states jsonb := '{}'::jsonb;
    v_work jsonb := '{}'::jsonb;
begin
    select a.id, a.school_id, coalesce(m.slug, a.id::text) as material_slug, a.title,
           coalesce(m.trimester, '') as trimester, c.school_year,
           coalesce(s.slug, 'assignment') as subject_slug,
           coalesce(m.grades[1]::text, '') as grade_str
    into v_meta
    from sparks.assignments a
    join sparks.classes c on c.id = a.class_id
    left join sparks.materials m on m.id = a.material_id
    left join sparks.subjects s on s.id = coalesce(m.subject_id, c.subject_id)
    where a.id = p_assignment_id;

    if not found then
        return jsonb_build_object('scores', '{}'::jsonb, 'states', '{}'::jsonb);
    end if;

    select * into v_sa
    from sparks.student_assignments
    where assignment_id = p_assignment_id and user_id = p_user_id;

    if found then
        select coalesce(jsonb_object_agg(
            sparks.activity_type_name(ap.activity_type_id),
            jsonb_build_object(
                'score', ap.score,
                'bestScore', ap.score,
                'accuracy', coalesce(ap.best_accuracy, ap.score),
                'isComplete', ap.is_complete,
                'isFinished', (ap.is_complete or ap.finished_runs > 0),
                'verified', ap.verified,
                'mastered', (ap.mastered_runs > 0),
                'attempts', ap.plays,
                'earnedXp', ap.xp_awarded,
                'coinsEarned', ap.coins_earned,
                'updatedAt', ap.last_played_at
            )
        ), '{}'::jsonb)
        into v_scores
        from sparks.activity_progress ap
        where ap.student_assignment_id = v_sa.id;

        select coalesce(jsonb_object_agg(sparks.activity_type_name(sess.activity_type_id), sess.state), '{}'::jsonb)
        into v_states
        from (
            select distinct on (activity_type_id) activity_type_id, state
            from sparks.active_sessions
            where student_assignment_id = v_sa.id
              and expires_at > now()
            order by activity_type_id, updated_at desc
        ) sess;

        v_work := coalesce(v_sa.unit_work, '{}'::jsonb);
    end if;

    return jsonb_strip_nulls(jsonb_build_object(
        'unitKey', 'assignment:' || p_assignment_id::text,
        'unitId', v_meta.material_slug,
        'unitName', v_meta.title,
        'subjectSlug', v_meta.subject_slug,
        'trimester', v_meta.trimester,
        'schoolYear', v_meta.school_year,
        'grade', v_meta.grade_str,
        'scores', v_scores,
        'states', coalesce(v_work->'states', '{}'::jsonb) || v_states,
        'wordHunt', v_work->'wordHunt',
        'images', v_work->'images'
    ));
end;
$$;

-- 4) Helper: full student progress snapshot in the exact UI shape
create or replace function sparks.build_student_progress_snapshot(
    p_user_id uuid,
    p_school_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_profile sparks.profiles;
    v_wallet sparks.student_wallets;
    v_wallet_j jsonb;
    v_units jsonb;
begin
    select * into v_profile from sparks.profiles where user_id = p_user_id;
    if not found then
        return null;
    end if;

    v_wallet := sparks.ensure_wallet(p_user_id);
    v_wallet_j := sparks.wallet_json(v_wallet);

    select coalesce(jsonb_object_agg(
        'assignment:' || sa.assignment_id::text,
        sparks.build_unit_progress_json(p_user_id, sa.assignment_id)
    ), '{}'::jsonb)
    into v_units
    from sparks.student_assignments sa
    join sparks.assignments a on a.id = sa.assignment_id
    where sa.user_id = p_user_id
      and (p_school_id is null or a.school_id = p_school_id);

    return jsonb_build_object(
        'id', v_profile.user_id,
        'userId', v_profile.user_id,
        'email', v_profile.email,
        'role', case v_profile.role when 3 then 'admin' when 2 then 'teacher' else 'student' end,
        'mustChangePassword', v_profile.must_change_password,
        'studentProfile', jsonb_build_object(
            'firstName', v_profile.first_name,
            'lastName', v_profile.last_name,
            'email', v_profile.email,
            'grade', coalesce(v_profile.grade_level::text, ''),
            'group', coalesce(v_profile.section_letter, '')
        ),
        'units', coalesce(v_units, '{}'::jsonb),
        'coins', v_wallet.coins,
        'coinData', v_wallet_j->'coinData',
        'coinUpdatedAt', v_wallet.updated_at,
        'canClaimWelcomeBonus', (not v_wallet.welcome_claimed and v_wallet.total_coins_earned = 0 and v_wallet.coins = 0),
        'totalXp', v_wallet.total_xp,
        'version', v_wallet.version,
        'createdAt', v_profile.created_at,
        'updatedAt', greatest(v_profile.updated_at, v_wallet.updated_at)
    );
end;
$$;

-- 5) Student own progress snapshot (replaces get_own_student_progress_v2)
create or replace function sparks.v2_get_own_student_progress()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
begin
    if v_user is null then
        raise exception 'Authentication required.' using errcode = '42501';
    end if;
    return sparks.build_student_progress_snapshot(v_user, null);
end;
$$;

-- 6) Single student progress snapshot (self OR teacher in school; replaces get_student_progress_v3 / _school_v3)
create or replace function sparks.v2_get_student_progress(
    p_user_id uuid,
    p_school_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
begin
    if v_actor is null then
        raise exception 'Authentication required.' using errcode = '42501';
    end if;
    if v_actor <> p_user_id then
        if p_school_id is not null then
            if not sparks.is_school_teacher(p_school_id, v_actor) then
                raise exception 'Not authorized to inspect student progress.' using errcode = '42501';
            end if;
            if not exists (
                select 1 from sparks.school_memberships
                where school_id = p_school_id and user_id = p_user_id and active
            ) then
                return null;
            end if;
        else
            if not exists (
                select 1
                from sparks.school_memberships mt
                join sparks.school_memberships ms on ms.school_id = mt.school_id
                where mt.user_id = v_actor and mt.active and (mt.role_mask & 6) <> 0
                  and ms.user_id = p_user_id and ms.active
            ) then
                raise exception 'Not authorized to inspect student progress.' using errcode = '42501';
            end if;
        end if;
    end if;
    return sparks.build_student_progress_snapshot(p_user_id, p_school_id);
end;
$$;

-- 7) Batch student progress for teacher exports & views (replaces get_students_progress_by_ids_school_v1)
create or replace function sparks.v2_get_students_progress_batch(
    p_school_id uuid,
    p_user_ids uuid[]
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
begin
    if v_actor is null or not sparks.is_school_teacher(p_school_id, v_actor) then
        raise exception 'Not authorized to inspect school student progress.' using errcode = '42501';
    end if;
    if coalesce(array_length(p_user_ids, 1), 0) > 200 then
        raise exception 'A maximum of 200 students can be loaded at once.';
    end if;

    return coalesce((
        select jsonb_agg(sparks.build_student_progress_snapshot(m.user_id, p_school_id) order by p.last_name, p.first_name)
        from sparks.school_memberships m
        join sparks.profiles p on p.user_id = m.user_id
        where m.school_id = p_school_id
          and m.active
          and m.user_id = any(coalesce(p_user_ids, '{}'::uuid[]))
    ), '[]'::jsonb);
end;
$$;

-- 8) Start or resume verified activity session (replaces start_versioned_activity_progress_owned_v1 & start_student_activity_attempt_owned_v1)
create or replace function sparks.v2_start_activity_attempt(
    p_expected_user_id uuid,
    p_unit_key text,
    p_vocabulary_id text default '',
    p_activity_type text default ''
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_asgn_id uuid := sparks.parse_assignment_unit_key(p_unit_key);
    v_activity text := trim(coalesce(p_activity_type, ''));
    v_act_code smallint := sparks.activity_type_code(v_activity);
    v_sa_id bigint;
    v_sess sparks.active_sessions;
    v_writer uuid := gen_random_uuid();
begin
    if v_user is null then
        raise exception 'Authentication required.' using errcode = '42501';
    end if;
    if p_expected_user_id is not null and p_expected_user_id <> v_user then
        raise exception 'The authenticated student does not own this activity session.' using errcode = '42501';
    end if;
    if v_activity = '' then
        raise exception 'An activity type is required.';
    end if;

    -- Non-assignment practice mode or unknown activity code (no DB row needed)
    if v_asgn_id is null or v_act_code is null then
        return jsonb_build_object(
            'attemptId', v_writer,
            'progressProtocol', 1,
            'progressRevision', 0,
            'startedAt', now(),
            'activeSeconds', 0,
            'timeLimitSeconds', null,
            'unitKey', p_unit_key,
            'activityType', v_activity
        );
    end if;

    if not exists (
        select 1
        from sparks.assignments a
        join sparks.class_members cm on cm.class_id = a.class_id and cm.user_id = v_user
        where a.id = v_asgn_id
          and not a.withdrawn
    ) then
        raise exception 'Not enrolled in this assignment.' using errcode = '42501';
    end if;

    insert into sparks.student_assignments (assignment_id, user_id)
    values (v_asgn_id, v_user)
    on conflict (user_id, assignment_id) do update set updated_at = now()
    returning id into v_sa_id;

    -- Resume latest active session for this student_assignment × activity if present
    select * into v_sess
    from sparks.active_sessions
    where student_assignment_id = v_sa_id
      and activity_type_id = v_act_code
      and expires_at > now()
    order by updated_at desc
    limit 1;

    if not found then
        insert into sparks.active_sessions (student_assignment_id, activity_type_id, writer_id, revision, state)
        values (v_sa_id, v_act_code, v_writer, 0, '{}'::jsonb)
        returning * into v_sess;
    else
        update sparks.active_sessions
        set updated_at = now(), expires_at = now() + interval '7 days'
        where student_assignment_id = v_sess.student_assignment_id
          and activity_type_id = v_sess.activity_type_id
          and writer_id = v_sess.writer_id
        returning * into v_sess;
    end if;

    return jsonb_build_object(
        'attemptId', v_sess.writer_id,
        'progressProtocol', 1,
        'progressRevision', v_sess.revision,
        'startedAt', v_sess.started_at,
        'activeSeconds', v_sess.active_seconds,
        'timeLimitSeconds', null,
        'unitKey', p_unit_key,
        'activityType', v_activity,
        'state', v_sess.state
    );
end;
$$;

-- 9) Report active time heartbeat (single integer update on active_sessions; replaces report_student_activity_time_v1)
create or replace function sparks.v2_report_activity_time(
    p_attempt_id uuid,
    p_active_seconds integer
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_sec integer := greatest(0, least(14400, coalesce(p_active_seconds, 0)));
    v_updated integer;
begin
    if v_user is null then
        raise exception 'Authentication required.' using errcode = '42501';
    end if;

    update sparks.active_sessions s
    set active_seconds = greatest(s.active_seconds, v_sec),
        updated_at = now()
    from sparks.student_assignments sa
    where sa.id = s.student_assignment_id
      and sa.user_id = v_user
      and s.writer_id = p_attempt_id
    returning s.active_seconds into v_updated;

    return jsonb_build_object(
        'attemptId', p_attempt_id,
        'activeSeconds', coalesce(v_updated, v_sec)
    );
end;
$$;

-- 10) Save versioned activity progress (checkpoint or completion; ZERO raw click evidence saved!)
create or replace function sparks.v2_save_versioned_activity_progress(
    p_expected_user_id uuid,
    p_base_revision integer,
    p_payload jsonb,
    p_predecessor jsonb default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_unit_key text := coalesce(p_payload->>'unitKey', '');
    v_asgn_id uuid := sparks.parse_assignment_unit_key(v_unit_key);
    v_activity text := trim(coalesce(p_payload->>'activityType', ''));
    v_act_code smallint := sparks.activity_type_code(v_activity);
    v_attempt_txt text := trim(coalesce(p_payload->>'attemptId', ''));
    v_writer uuid := case when v_attempt_txt ~* '^[0-9a-f-]{36}$' then v_attempt_txt::uuid else gen_random_uuid() end;
    v_event_id text := coalesce(p_payload->>'eventId', v_attempt_txt || ':' || coalesce(p_base_revision, 0)::text);
    v_op_id uuid := sparks.text_to_op_uuid(v_event_id);
    v_score smallint := greatest(0, least(100, coalesce((p_payload->>'score')::int, 0)))::smallint;
    v_accuracy smallint := greatest(0, least(100, coalesce((p_payload->'details'->>'accuracy')::int, (p_payload->>'score')::int, 0)))::smallint;
    v_correct smallint := case when (p_payload->'metrics'->>'correctActions') ~ '^\d+$' then least(32767, (p_payload->'metrics'->>'correctActions')::int)::smallint else 0::smallint end;
    v_total smallint := case when (p_payload->'metrics'->>'attemptedActions') ~ '^\d+$' then least(32767, (p_payload->'metrics'->>'attemptedActions')::int)::smallint else 0::smallint end;
    v_is_complete boolean := coalesce((p_payload->>'isComplete')::boolean, false);
    v_is_finished boolean := coalesce((p_payload->>'isFinished')::boolean, false);
    v_is_required boolean := coalesce((p_payload->>'isRequired')::boolean, true);
    v_state jsonb := coalesce(p_payload->'stateSnapshot', '{}'::jsonb);
    v_sa_id bigint;
    v_sess sparks.active_sessions;
    v_wallet sparks.student_wallets;
    v_comp jsonb;
    v_progress jsonb;
    v_new_rev integer;
begin
    if v_user is null then
        raise exception 'Authentication required.' using errcode = '42501';
    end if;
    if p_expected_user_id is not null and p_expected_user_id <> v_user then
        raise exception 'The authenticated student does not own this activity progress.' using errcode = '42501';
    end if;
    if v_activity = '' then
        raise exception 'An activity type is required.';
    end if;

    v_wallet := sparks.ensure_wallet(v_user);

    -- Practice (non-assignment) fast acknowledgement without DB bloat
    if v_asgn_id is null or v_act_code is null then
        v_progress := jsonb_build_object(
            'version', v_wallet.version,
            'totalXp', v_wallet.total_xp,
            'coins', v_wallet.coins,
            'coinData', sparks.wallet_json(v_wallet)->'coinData',
            'arcadeTime', sparks.arcade_time_json(v_wallet),
            'activity', jsonb_build_object(
                'unitKey', v_unit_key, 'activityType', v_activity,
                'score', v_score, 'accuracy', v_accuracy,
                'isComplete', v_is_complete, 'isFinished', v_is_finished
            )
        );
        return jsonb_build_object('status', 'saved', 'revision', coalesce(p_base_revision, 0) + 1, 'progress', v_progress);
    end if;

    -- Completion / finish path: commit compact 0-JSONB attempt + progress, delete active_session, award XP/coins/Arcade once
    if v_is_complete or v_is_finished then
        v_comp := sparks.v2_complete_activity(
            p_assignment_id => v_asgn_id,
            p_activity_type => v_activity,
            p_writer_id => v_writer,
            p_op_id => v_op_id,
            p_score => v_score,
            p_accuracy => v_accuracy,
            p_correct_count => v_correct,
            p_attempted_count => v_total,
            p_active_seconds => coalesce((p_payload->>'activeSeconds')::int, 0),
            p_points => 0,
            p_stars => 0::smallint,
            p_longest_combo => 0::smallint,
            p_is_complete => v_is_complete,
            p_is_required => v_is_required
        );
        v_wallet := sparks.ensure_wallet(v_user);
        v_progress := jsonb_build_object(
            'version', v_wallet.version,
            'totalXp', v_wallet.total_xp,
            'coins', v_wallet.coins,
            'coinData', sparks.wallet_json(v_wallet)->'coinData',
            'arcadeTime', sparks.arcade_time_json(v_wallet),
            'xpAwarded', coalesce((v_comp->>'xpAwarded')::int, 0),
            'coinsAwarded', coalesce((v_comp->>'coinsAwarded')::int, 0),
            'arcadeSecondsAdded', coalesce((v_comp->>'arcadeSecondsAdded')::int, 0),
            'activity', jsonb_build_object(
                'unitKey', v_unit_key, 'activityType', v_activity,
                'score', v_score, 'accuracy', v_accuracy,
                'isComplete', v_is_complete, 'isFinished', true
            )
        );
        return jsonb_build_object(
            'status', case when v_comp->>'status' = 'replayed' then 'duplicate' else 'saved' end,
            'revision', coalesce(p_base_revision, 0) + 1,
            'acceptedRevision', coalesce(p_base_revision, 0) + 1,
            'progress', v_progress
        );
    end if;

    -- Ensure student_assignment exists
    insert into sparks.student_assignments (assignment_id, user_id)
    values (v_asgn_id, v_user)
    on conflict (user_id, assignment_id) do update set updated_at = now()
    returning id into v_sa_id;

    -- In-progress checkpoint path (overwrites single active_sessions row in place)
    select * into v_sess
    from sparks.active_sessions
    where student_assignment_id = v_sa_id
      and activity_type_id = v_act_code
      and writer_id = v_writer
    for update;

    if not found then
        insert into sparks.active_sessions (student_assignment_id, activity_type_id, writer_id, revision, last_op_id, state)
        values (v_sa_id, v_act_code, v_writer, coalesce(p_base_revision, 0) + 1, v_op_id, v_state)
        returning * into v_sess;
        v_new_rev := v_sess.revision;
    elsif v_sess.last_op_id = v_op_id then
        v_progress := jsonb_build_object(
            'version', v_wallet.version,
            'totalXp', v_wallet.total_xp,
            'coins', v_wallet.coins,
            'coinData', sparks.wallet_json(v_wallet)->'coinData',
            'activity', jsonb_build_object(
                'unitKey', v_unit_key, 'activityType', v_activity,
                'score', v_score, 'accuracy', v_accuracy,
                'isComplete', false, 'isFinished', false
            )
        );
        return jsonb_build_object(
            'status', 'duplicate',
            'revision', v_sess.revision,
            'acceptedRevision', coalesce(p_base_revision, 0) + 1,
            'progress', v_progress
        );
    elsif p_base_revision is not null and v_sess.revision <> p_base_revision then
        v_progress := sparks.build_student_progress_snapshot(v_user, null);
        return jsonb_build_object(
            'status', 'stale',
            'revision', v_sess.revision,
            'progress', v_progress
        );
    else
        update sparks.active_sessions
        set revision = revision + 1,
            last_op_id = v_op_id,
            state = v_state,
            active_seconds = greatest(active_seconds, greatest(0, least(14400, coalesce((p_payload->>'activeSeconds')::int, 0)))),
            expires_at = now() + interval '7 days',
            updated_at = now()
        where student_assignment_id = v_sa_id
          and activity_type_id = v_act_code
          and writer_id = v_writer
        returning * into v_sess;
        v_new_rev := v_sess.revision;
    end if;

    v_progress := jsonb_build_object(
        'version', v_wallet.version,
        'totalXp', v_wallet.total_xp,
        'coins', v_wallet.coins,
        'coinData', sparks.wallet_json(v_wallet)->'coinData',
        'activity', jsonb_build_object(
            'unitKey', v_unit_key, 'activityType', v_activity,
            'score', v_score, 'accuracy', v_accuracy,
            'isComplete', false, 'isFinished', false
        )
    );
    return jsonb_build_object(
        'status', 'saved',
        'revision', v_new_rev,
        'progress', v_progress
    );
end;
$$;

-- 11) Direct (non-versioned) activity progress submit (replaces submit_student_activity_progress_owned_v1)
create or replace function sparks.v2_submit_activity_progress(
    p_expected_user_id uuid,
    p_event_id text,
    p_unit_key text,
    p_unit_context jsonb default '{}'::jsonb,
    p_activity_type text default '',
    p_score integer default 0,
    p_is_complete boolean default false,
    p_is_finished boolean default false,
    p_details jsonb default '{}'::jsonb,
    p_metrics jsonb default '{}'::jsonb,
    p_state_snapshot jsonb default null,
    p_activity_settings jsonb default '{}'::jsonb,
    p_client_id text default '',
    p_is_required boolean default false,
    p_attempt_id text default ''
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_reply jsonb;
begin
    v_reply := sparks.v2_save_versioned_activity_progress(
        p_expected_user_id => p_expected_user_id,
        p_base_revision => null,
        p_payload => jsonb_build_object(
            'eventId', coalesce(p_event_id, ''),
            'unitKey', coalesce(p_unit_key, ''),
            'unitContext', coalesce(p_unit_context, '{}'::jsonb),
            'activityType', coalesce(p_activity_type, ''),
            'score', coalesce(p_score, 0),
            'isComplete', coalesce(p_is_complete, false),
            'isFinished', coalesce(p_is_finished, false),
            'details', coalesce(p_details, '{}'::jsonb),
            'metrics', coalesce(p_metrics, '{}'::jsonb),
            'stateSnapshot', p_state_snapshot,
            'activitySettings', coalesce(p_activity_settings, '{}'::jsonb),
            'clientId', coalesce(p_client_id, ''),
            'isRequired', coalesce(p_is_required, false),
            'attemptId', coalesce(p_attempt_id, '')
        )
    );
    return v_reply->'progress';
end;
$$;

-- 12) Student unit draft read / save / resolve & sync (single-row optimistic locking on student_assignments)
create or replace function sparks.v2_read_unit_draft(
    p_expected_user_id uuid,
    p_unit_key text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_asgn_id uuid := sparks.parse_assignment_unit_key(p_unit_key);
    v_sa sparks.student_assignments;
    v_states jsonb := '{}'::jsonb;
    v_work jsonb := '{}'::jsonb;
begin
    if v_user is null then raise exception 'Authentication required.' using errcode = '42501'; end if;
    if p_expected_user_id is not null and p_expected_user_id <> v_user then
        raise exception 'The authenticated student does not own this draft.' using errcode = '42501';
    end if;
    if v_asgn_id is null then
        return jsonb_build_object('status', 'ready', 'revision', 0, 'work', jsonb_build_object('states', '{}'::jsonb), 'conflicts', '[]'::jsonb);
    end if;

    select * into v_sa from sparks.student_assignments where assignment_id = v_asgn_id and user_id = v_user;
    if found then
        select coalesce(jsonb_object_agg(sparks.activity_type_name(sess.activity_type_id), sess.state), '{}'::jsonb)
        into v_states
        from (
            select distinct on (activity_type_id) activity_type_id, state
            from sparks.active_sessions
            where student_assignment_id = v_sa.id
              and expires_at > now()
            order by activity_type_id, updated_at desc
        ) sess;
        v_work := coalesce(v_sa.unit_work, '{}'::jsonb);
    end if;

    v_work := jsonb_set(v_work, '{states}', coalesce(v_work->'states', '{}'::jsonb) || v_states, true);

    return jsonb_build_object(
        'status', 'ready',
        'revision', coalesce(v_sa.draft_revision, 0),
        'work', v_work,
        'conflicts', '[]'::jsonb
    );
end;
$$;

create or replace function sparks.v2_save_unit_draft(
    p_expected_user_id uuid,
    p_unit_key text,
    p_edit_id text,
    p_expected_revision integer default null,
    p_work jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_asgn_id uuid := sparks.parse_assignment_unit_key(p_unit_key);
    v_op_id uuid := sparks.text_to_op_uuid(p_edit_id);
    v_clean_work jsonb := coalesce(p_work, '{}'::jsonb);
    v_sa sparks.student_assignments;
begin
    if v_user is null then raise exception 'Authentication required.' using errcode = '42501'; end if;
    if p_expected_user_id is not null and p_expected_user_id <> v_user then
        raise exception 'The authenticated student does not own this draft.' using errcode = '42501';
    end if;
    if not (v_clean_work ? 'states') or jsonb_typeof(v_clean_work->'states') <> 'object' then
        v_clean_work := jsonb_set(v_clean_work, '{states}', '{}'::jsonb, true);
    end if;
    if v_asgn_id is null then
        return jsonb_build_object('status', 'saved', 'revision', coalesce(p_expected_revision, 0) + 1, 'work', v_clean_work, 'conflicts', '[]'::jsonb);
    end if;

    if not exists (
        select 1 from sparks.assignments a
        join sparks.class_members cm on cm.class_id = a.class_id and cm.user_id = v_user
        where a.id = v_asgn_id
    ) then
        raise exception 'Not enrolled in this assignment.' using errcode = '42501';
    end if;

    insert into sparks.student_assignments (assignment_id, user_id)
    values (v_asgn_id, v_user)
    on conflict (user_id, assignment_id) do nothing;

    select * into v_sa
    from sparks.student_assignments
    where assignment_id = v_asgn_id and user_id = v_user
    for update;

    if v_sa.last_op_id = v_op_id then
        return jsonb_build_object(
            'status', 'unchanged',
            'revision', v_sa.draft_revision,
            'work', jsonb_set(coalesce(v_sa.unit_work, '{}'::jsonb), '{states}', coalesce(v_sa.unit_work->'states', '{}'::jsonb), true),
            'conflicts', '[]'::jsonb
        );
    end if;

    if p_expected_revision is not null and v_sa.draft_revision <> p_expected_revision then
        return jsonb_build_object(
            'status', 'conflict',
            'revision', v_sa.draft_revision,
            'work', jsonb_set(coalesce(v_sa.unit_work, '{}'::jsonb), '{states}', coalesce(v_sa.unit_work->'states', '{}'::jsonb), true),
            'conflicts', jsonb_build_array(jsonb_build_object('editId', p_edit_id, 'work', v_clean_work))
        );
    end if;

    update sparks.student_assignments
    set unit_work = v_clean_work,
        draft_revision = draft_revision + 1,
        last_op_id = v_op_id,
        updated_at = now()
    where id = v_sa.id
    returning * into v_sa;

    return jsonb_build_object(
        'status', 'saved',
        'revision', v_sa.draft_revision,
        'work', jsonb_set(coalesce(v_sa.unit_work, '{}'::jsonb), '{states}', coalesce(v_sa.unit_work->'states', '{}'::jsonb), true),
        'conflicts', '[]'::jsonb
    );
end;
$$;

create or replace function sparks.v2_resolve_unit_draft(
    p_expected_user_id uuid,
    p_unit_key text,
    p_edit_id text,
    p_expected_revision integer,
    p_choice text default 'server'
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_asgn_id uuid := sparks.parse_assignment_unit_key(p_unit_key);
    v_sa sparks.student_assignments;
begin
    if v_user is null then raise exception 'Authentication required.' using errcode = '42501'; end if;
    if p_expected_user_id is not null and p_expected_user_id <> v_user then
        raise exception 'The authenticated student does not own this draft.' using errcode = '42501';
    end if;
    if v_asgn_id is null then
        return jsonb_build_object('status', 'resolved', 'revision', coalesce(p_expected_revision, 0), 'work', jsonb_build_object('states', '{}'::jsonb), 'conflicts', '[]'::jsonb);
    end if;

    select * into v_sa
    from sparks.student_assignments
    where assignment_id = v_asgn_id and user_id = v_user
    for update;

    if not found then
        return jsonb_build_object('status', 'already_resolved', 'revision', 0, 'work', jsonb_build_object('states', '{}'::jsonb), 'conflicts', '[]'::jsonb);
    end if;

    if p_expected_revision is not null and v_sa.draft_revision <> p_expected_revision then
        return jsonb_build_object(
            'status', 'needs_refresh',
            'revision', v_sa.draft_revision,
            'work', jsonb_set(coalesce(v_sa.unit_work, '{}'::jsonb), '{states}', coalesce(v_sa.unit_work->'states', '{}'::jsonb), true),
            'conflicts', '[]'::jsonb
        );
    end if;

    return jsonb_build_object(
        'status', 'resolved',
        'revision', v_sa.draft_revision,
        'work', jsonb_set(coalesce(v_sa.unit_work, '{}'::jsonb), '{states}', coalesce(v_sa.unit_work->'states', '{}'::jsonb), true),
        'conflicts', '[]'::jsonb
    );
end;
$$;

create or replace function sparks.v2_sync_unit_work(
    p_expected_user_id uuid,
    p_event_id text,
    p_unit_key text,
    p_unit_context jsonb default '{}'::jsonb,
    p_work_patch jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_asgn_id uuid := sparks.parse_assignment_unit_key(p_unit_key);
    v_op_id uuid := sparks.text_to_op_uuid(p_event_id);
    v_sa sparks.student_assignments;
    v_wallet sparks.student_wallets;
    v_merged jsonb;
begin
    if v_user is null then raise exception 'Authentication required.' using errcode = '42501'; end if;
    if p_expected_user_id is not null and p_expected_user_id <> v_user then
        raise exception 'The authenticated student does not own this unit work.' using errcode = '42501';
    end if;

    v_wallet := sparks.ensure_wallet(v_user);
    if v_asgn_id is null then
        return jsonb_build_object(
            'version', v_wallet.version,
            'unit', jsonb_build_object('unitKey', p_unit_key, 'states', coalesce(p_work_patch->'states', '{}'::jsonb)) || coalesce(p_work_patch, '{}'::jsonb)
        );
    end if;

    insert into sparks.student_assignments (assignment_id, user_id)
    values (v_asgn_id, v_user)
    on conflict (user_id, assignment_id) do nothing;

    select * into v_sa
    from sparks.student_assignments
    where assignment_id = v_asgn_id and user_id = v_user
    for update;

    if v_sa.last_op_id is distinct from v_op_id then
        v_merged := coalesce(v_sa.unit_work, '{}'::jsonb) || coalesce(p_work_patch, '{}'::jsonb);
        update sparks.student_assignments
        set unit_work = v_merged,
            draft_revision = draft_revision + 1,
            last_op_id = v_op_id,
            updated_at = now()
        where id = v_sa.id
        returning * into v_sa;
    end if;

    return jsonb_build_object(
        'version', v_wallet.version,
        'unit', sparks.build_unit_progress_json(v_user, v_asgn_id)
    );
end;
$$;

-- 13) Spark responses backed by sparks.written_submissions (zero standalone bloat table)
create or replace function sparks.v2_list_own_spark_responses(
    p_spark_ids text[]
)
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
            'version', 2,
            'userId', sa.user_id,
            'sparkId', m.slug,
            'answers', ws.answers,
            'questionSnapshot', '[]'::jsonb,
            'evaluation', jsonb_build_object(
                'autoScore', ws.auto_score,
                'needsTeacherReview', ws.needs_teacher_review
            ),
            'isComplete', true,
            'completedAt', ws.submitted_at,
            'createdAt', ws.submitted_at,
            'updatedAt', ws.submitted_at
        ) order by ws.submitted_at desc)
        from sparks.written_submissions ws
        join sparks.student_assignments sa on sa.id = ws.student_assignment_id
        join sparks.assignments a on a.id = sa.assignment_id
        join sparks.materials m on m.id = a.material_id
        where sa.user_id = v_user
          and m.kind = 2
          and m.slug = any(coalesce(p_spark_ids, '{}'::text[]))
    ), '[]'::jsonb);
end;
$$;

create or replace function sparks.v2_submit_spark_response(
    p_expected_user_id uuid,
    p_spark_id text,
    p_answers jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_asgn_id uuid;
    v_res jsonb;
begin
    if v_user is null then raise exception 'Authentication required.' using errcode = '42501'; end if;
    if p_expected_user_id is not null and p_expected_user_id <> v_user then
        raise exception 'The authenticated student does not own this Spark response.' using errcode = '42501';
    end if;

    select a.id into v_asgn_id
    from sparks.assignments a
    join sparks.materials m on m.id = a.material_id
    join sparks.class_members cm on cm.class_id = a.class_id and cm.user_id = v_user
    where m.kind = 2
      and m.slug = trim(coalesce(p_spark_id, ''))
      and not a.withdrawn
    order by a.release_at desc
    limit 1;

    if v_asgn_id is not null then
        v_res := sparks.v2_submit_written_response(
            p_assignment_id => v_asgn_id,
            p_writer_id => gen_random_uuid(),
            p_op_id => gen_random_uuid(),
            p_answers => coalesce(p_answers, '{}'::jsonb),
            p_text_answer => null,
            p_activity_type => 'spark-reading',
            p_active_seconds => 0
        );
        return jsonb_build_object(
            'version', 2,
            'userId', v_user,
            'sparkId', p_spark_id,
            'answers', coalesce(p_answers, '{}'::jsonb),
            'questionSnapshot', '[]'::jsonb,
            'evaluation', jsonb_build_object(
                'autoScore', v_res->'autoScore',
                'needsTeacherReview', v_res->'needsTeacherReview'
            ),
            'isComplete', true,
            'completedAt', now(),
            'createdAt', now(),
            'updatedAt', now()
        );
    end if;

    return jsonb_build_object(
        'version', 2,
        'userId', v_user,
        'sparkId', p_spark_id,
        'answers', coalesce(p_answers, '{}'::jsonb),
        'questionSnapshot', '[]'::jsonb,
        'evaluation', '{}'::jsonb,
        'isComplete', true,
        'completedAt', now(),
        'createdAt', now(),
        'updatedAt', now()
    );
end;
$$;

revoke all on function
    sparks.parse_assignment_unit_key(text),
    sparks.text_to_op_uuid(text),
    sparks.build_unit_progress_json(uuid, uuid),
    sparks.build_student_progress_snapshot(uuid, uuid)
from public, anon, authenticated;

revoke all on function
    sparks.v2_get_own_student_progress(),
    sparks.v2_get_student_progress(uuid, uuid),
    sparks.v2_get_students_progress_batch(uuid, uuid[]),
    sparks.v2_start_activity_attempt(uuid, text, text, text),
    sparks.v2_report_activity_time(uuid, integer),
    sparks.v2_save_versioned_activity_progress(uuid, integer, jsonb, jsonb),
    sparks.v2_submit_activity_progress(uuid, text, text, jsonb, text, integer, boolean, boolean, jsonb, jsonb, jsonb, jsonb, text, boolean, text),
    sparks.v2_read_unit_draft(uuid, text),
    sparks.v2_save_unit_draft(uuid, text, text, integer, jsonb),
    sparks.v2_resolve_unit_draft(uuid, text, text, integer, text),
    sparks.v2_sync_unit_work(uuid, text, text, jsonb, jsonb),
    sparks.v2_list_own_spark_responses(text[]),
    sparks.v2_submit_spark_response(uuid, text, jsonb)
from public, anon, authenticated;

grant execute on function
    sparks.v2_get_own_student_progress(),
    sparks.v2_get_student_progress(uuid, uuid),
    sparks.v2_get_students_progress_batch(uuid, uuid[]),
    sparks.v2_start_activity_attempt(uuid, text, text, text),
    sparks.v2_report_activity_time(uuid, integer),
    sparks.v2_save_versioned_activity_progress(uuid, integer, jsonb, jsonb),
    sparks.v2_submit_activity_progress(uuid, text, text, jsonb, text, integer, boolean, boolean, jsonb, jsonb, jsonb, jsonb, text, boolean, text),
    sparks.v2_read_unit_draft(uuid, text),
    sparks.v2_save_unit_draft(uuid, text, text, integer, jsonb),
    sparks.v2_resolve_unit_draft(uuid, text, text, integer, text),
    sparks.v2_sync_unit_work(uuid, text, text, jsonb, jsonb),
    sparks.v2_list_own_spark_responses(text[]),
    sparks.v2_submit_spark_response(uuid, text, jsonb)
to authenticated, service_role;

commit;

notify pgrst, 'reload schema';
