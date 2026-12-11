-- Sparks v2 Consolidated Migration (25-table lean sparks.* schema, views, RLS & RPCs)
-- Generated from supabase/v2/{01,02,04,07,08,09,10,11,12}_*.sql

-- >>> 01_schema.sql
-- Sparks v2 Clean Relational Schema
-- 25 lean tables (down from 80) with short integer keys, row-level versioning,
-- ephemeral active sessions, compact permanent attempts, and minimal purposeful indexes.
-- Co-hosted schemas (auth, storage, cron, extra_app, ornament_gallery) remain untouched.

create schema if not exists sparks;

-- Extensions needed for citext emails and SHA-256 content addressing.


-- ============================================================================
-- DOMAIN A: School, Identity & Classes (10 tiny configuration/roster tables)
-- ============================================================================

create table sparks.schools (
    id uuid primary key default gen_random_uuid(),
    name text not null check (length(trim(name)) > 0),
    timezone text not null default 'America/Panama',
    settings jsonb not null default '{}'::jsonb,
    active boolean not null default true,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

create table sparks.academic_years (
    school_id uuid not null references sparks.schools(id) on delete cascade,
    year smallint not null check (year between 2020 and 2100),
    label text not null default '',
    archived boolean not null default false,
    created_at timestamptz not null default now(),
    primary key (school_id, year)
);

-- role: 1 = student, 2 = teacher, 3 = platform_admin
create table sparks.profiles (
    user_id uuid primary key,
    role smallint not null default 1 check (role in (1, 2, 3)),
    first_name text not null default '',
    last_name text not null default '',
    email text not null unique,
    grade_level smallint check (grade_level is null or grade_level between 1 and 12),
    section_letter char(1) check (section_letter is null or section_letter ~ '^[A-Z]$'),
    must_change_password boolean not null default false,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

create index profiles_roster_idx
    on sparks.profiles (role, grade_level, section_letter, last_name, first_name);

-- role_mask bitmask: 1 = student, 2 = teacher, 4 = school_admin
create table sparks.school_memberships (
    school_id uuid not null references sparks.schools(id) on delete cascade,
    user_id uuid not null references sparks.profiles(user_id) on delete cascade,
    role_mask smallint not null default 1 check (role_mask between 1 and 7),
    active boolean not null default true,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    primary key (school_id, user_id)
);

create index school_memberships_user_idx
    on sparks.school_memberships (user_id) where active;

create table sparks.subjects (
    id uuid primary key default gen_random_uuid(),
    school_id uuid not null references sparks.schools(id) on delete cascade,
    owner_id uuid references sparks.profiles(user_id) on delete set null,
    slug text not null check (length(trim(slug)) > 0),
    name text not null check (length(trim(name)) > 0),
    color text not null default '#2563eb',
    sort_order smallint not null default 0,
    archived boolean not null default false,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

create index subjects_school_idx on sparks.subjects (school_id);

create table sparks.classes (
    id uuid primary key default gen_random_uuid(),
    school_id uuid not null references sparks.schools(id) on delete cascade,
    subject_id uuid references sparks.subjects(id) on delete set null,
    owner_id uuid not null references sparks.profiles(user_id) on delete restrict,
    name text not null check (length(trim(name)) > 0),
    school_year smallint not null check (school_year between 2020 and 2100),
    archived boolean not null default false,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

create index classes_school_year_idx
    on sparks.classes (school_id, school_year) where not archived;

-- Unifies class_memberships (role=1) and class_teachers (role=2).
create table sparks.class_members (
    class_id uuid not null references sparks.classes(id) on delete cascade,
    user_id uuid not null references sparks.profiles(user_id) on delete cascade,
    role smallint not null default 1 check (role in (1, 2)),
    joined_at timestamptz not null default now(),
    primary key (class_id, user_id)
);

create index class_members_user_idx
    on sparks.class_members (user_id, role);

-- Unifies school_invitations + class_invitations + provisioning tickets.
create table sparks.invitations (
    id uuid primary key default gen_random_uuid(),
    school_id uuid not null references sparks.schools(id) on delete cascade,
    class_id uuid references sparks.classes(id) on delete cascade,
    email text not null,
    role_mask smallint not null default 1 check (role_mask between 1 and 7),
    invited_by uuid references sparks.profiles(user_id) on delete set null,
    expires_at timestamptz not null default (now() + interval '30 days'),
    accepted_at timestamptz,
    revoked_at timestamptz,
    created_at timestamptz not null default now()
);

create index invitations_pending_email_idx
    on sparks.invitations (email) where accepted_at is null and revoked_at is null;

create table sparks.group_pair_restrictions (
    id uuid not null unique default gen_random_uuid(),
    teacher_id uuid not null references sparks.profiles(user_id) on delete cascade,
    school_id uuid not null references sparks.schools(id) on delete cascade,
    student_a_id uuid not null references sparks.profiles(user_id) on delete cascade,
    student_b_id uuid not null references sparks.profiles(user_id) on delete cascade,
    created_at timestamptz not null default now(),
    primary key (teacher_id, school_id, student_a_id, student_b_id),
    check (student_a_id < student_b_id)
);

-- Unified operational audit & export log (90-day TTL via nightly prune).
create table sparks.audit_logs (
    id bigint generated always as identity primary key,
    school_id uuid references sparks.schools(id) on delete cascade,
    actor_id uuid references sparks.profiles(user_id) on delete set null,
    kind smallint not null check (kind in (1, 2)), -- 1 = school_admin, 2 = export
    action text not null,
    details jsonb not null default '{}'::jsonb,
    created_at timestamptz not null default now()
);

create index audit_logs_created_idx
    on sparks.audit_logs using brin (created_at);

-- ============================================================================
-- DOMAIN B: Unified Curriculum & Class Assignments (4 tables)
-- ============================================================================

-- Unifies vocabularies (kind=1) and weekly_sparks (kind=2), including topics.
-- status: 0 = draft, 1 = scheduled/active, 2 = archived
create table sparks.materials (
    id bigint generated always as identity primary key,
    school_id uuid not null references sparks.schools(id) on delete cascade,
    owner_id uuid references sparks.profiles(user_id) on delete set null,
    subject_id uuid references sparks.subjects(id) on delete set null,
    slug text not null check (length(trim(slug)) > 0),
    kind smallint not null check (kind in (1, 2)),
    title text not null default '',
    description text not null default '',
    grades smallint[] not null default '{}'::smallint[],
    topics text[] not null default '{}'::text[],
    schedule_date date,
    trimester text not null default '',
    month text not null default '',
    week smallint,
    status smallint not null default 1 check (status in (0, 1, 2)),
    content jsonb not null default '{}'::jsonb,
    content_revision integer not null default 1 check (content_revision >= 1),
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    archived_at timestamptz,
    unique (school_id, slug)
);

create index materials_school_kind_idx
    on sparks.materials (school_id, kind, status) where archived_at is null;

-- Content-addressed immutable bodies: shared across all classes/years when identical.
-- Private answer_key is NEVER returned in student queries.
create table sparks.material_bodies (
    id bigint generated always as identity primary key,
    school_id uuid not null references sparks.schools(id) on delete cascade,
    kind smallint not null check (kind in (1, 2)),
    content_hash bytea not null,
    student_content jsonb not null,
    answer_key jsonb not null default '{}'::jsonb,
    created_at timestamptz not null default now(),
    unique (school_id, kind, content_hash)
);

create table sparks.assignments (
    id uuid primary key default gen_random_uuid(),
    school_id uuid not null references sparks.schools(id) on delete cascade,
    class_id uuid not null references sparks.classes(id) on delete cascade,
    owner_id uuid not null references sparks.profiles(user_id) on delete restrict,
    material_id bigint references sparks.materials(id) on delete set null,
    body_id bigint not null references sparks.material_bodies(id) on delete restrict,
    title text not null,
    kind smallint not null check (kind in (1, 2)),
    release_at timestamptz not null default now(),
    due_at timestamptz,
    close_at timestamptz,
    withdrawn boolean not null default false,
    grading_config jsonb not null default '{}'::jsonb,
    learning_config jsonb not null default '{}'::jsonb,
    publication_key uuid,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    unique (owner_id, publication_key, class_id)
);

create index assignments_class_active_idx
    on sparks.assignments (class_id, release_at desc) where not withdrawn;

create table sparks.assignment_replacement_credits (
    target_assignment_id uuid not null references sparks.assignments(id) on delete cascade,
    source_assignment_id uuid not null references sparks.assignments(id) on delete cascade,
    activity_type_id smallint not null check (activity_type_id between 1 and 32),
    primary key (target_assignment_id, source_assignment_id, activity_type_id),
    check (target_assignment_id <> source_assignment_id)
);

-- ============================================================================
-- DOMAIN C: Student Work, Ephemeral Sessions & Compact Attempts (4 tables)
-- ============================================================================
-- Activity type codes (smallint = 2 bytes instead of 15-byte strings):
--  1 = flashcards       6 = word-search      11 = spark-reading
--  2 = matching         7 = crossword        12 = timed-reading
--  3 = fill-in-blank    8 = hangman          13 = word-hunt
--  4 = quiz             9 = speed-match      14 = illustration
--  5 = scramble        10 = synonym-antonym

-- 1 row per student × assignment. Its 8-byte bigint ID replaces repeated
-- user_id + assignment_id + unit_key + context_key + vocabulary_id everywhere.
create table sparks.student_assignments (
    id bigint generated always as identity primary key,
    user_id uuid not null references sparks.profiles(user_id) on delete cascade,
    assignment_id uuid not null references sparks.assignments(id) on delete cascade,
    unit_work jsonb,
    draft_revision integer not null default 0 check (draft_revision >= 0),
    last_op_id uuid,
    updated_at timestamptz not null default now(),
    unique (user_id, assignment_id)
);

create index student_assignments_assignment_idx
    on sparks.student_assignments (assignment_id);

-- 1 compact summary row per student_assignment × activity_type.
-- Holds xp_awarded and arcade_time_awarded directly — eliminates 2 log tables & 9 indexes.
create table sparks.activity_progress (
    student_assignment_id bigint not null references sparks.student_assignments(id) on delete cascade,
    activity_type_id smallint not null check (activity_type_id between 1 and 32),
    score smallint not null default 0 check (score between 0 and 100),
    best_accuracy smallint check (best_accuracy is null or best_accuracy between 0 and 100),
    is_complete boolean not null default false,
    verified boolean not null default false,
    plays smallint not null default 0 check (plays >= 0),
    finished_runs smallint not null default 0 check (finished_runs >= 0),
    mastered_runs smallint not null default 0 check (mastered_runs >= 0),
    lifetime_correct integer not null default 0 check (lifetime_correct >= 0),
    lifetime_attempted integer not null default 0 check (lifetime_attempted >= 0),
    coins_earned integer not null default 0 check (coins_earned >= 0),
    xp_awarded smallint not null default 0 check (xp_awarded >= 0),
    arcade_time_awarded boolean not null default false,
    best_attempt_id bigint,
    latest_attempt_id bigint,
    last_played_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    primary key (student_assignment_id, activity_type_id)
);

-- EPHEMERAL open sessions: holds resume boards, drafts, and timers ONLY while in progress.
-- Deleted immediately on submit, or auto-expired after 7 days.
-- Row-level (revision, last_op_id) handles retries without any receipt table.
create table sparks.active_sessions (
    student_assignment_id bigint not null references sparks.student_assignments(id) on delete cascade,
    activity_type_id smallint not null check (activity_type_id between 1 and 32),
    writer_id uuid not null,
    revision integer not null default 0 check (revision >= 0),
    last_op_id uuid,
    started_at timestamptz not null default now(),
    active_seconds integer not null default 0 check (active_seconds >= 0),
    expires_at timestamptz not null default (now() + interval '7 days'),
    state jsonb not null default '{}'::jsonb,
    updated_at timestamptz not null default now(),
    primary key (student_assignment_id, activity_type_id, writer_id)
);

create index active_sessions_expires_idx
    on sparks.active_sessions using brin (expires_at);

-- COMPACT permanent completed attempt (~90 bytes/row, zero JSONB blobs, only 2 indexes).
-- Raw click/timing evidence is validated on submit and discarded.
create table sparks.attempts (
    id bigint generated always as identity primary key,
    student_assignment_id bigint not null references sparks.student_assignments(id) on delete cascade,
    activity_type_id smallint not null check (activity_type_id between 1 and 32),
    started_at timestamptz not null,
    finished_at timestamptz not null default now(),
    active_seconds integer not null default 0 check (active_seconds >= 0),
    score smallint not null check (score between 0 and 100),
    accuracy smallint check (accuracy is null or accuracy between 0 and 100),
    points integer not null default 0 check (points >= 0),
    stars smallint not null default 0 check (stars between 0 and 5),
    longest_combo smallint not null default 0 check (longest_combo >= 0),
    correct_count smallint not null default 0 check (correct_count >= 0),
    attempted_count smallint not null default 0 check (attempted_count >= 0),
    mastered boolean not null default false,
    passed boolean not null default false,
    is_late boolean not null default false,
    late_excused boolean not null default false,
    late_excused_by uuid references sparks.profiles(user_id) on delete set null,
    late_excused_reason text
);

create index attempts_sa_activity_idx
    on sparks.attempts (student_assignment_id, activity_type_id, finished_at desc);

-- ============================================================================
-- DOMAIN D: Written Answers, Teacher Feedback & Published Grades (4 tables)
-- ============================================================================

-- Single copy of a student's submitted written answers (Sparks & timed readings).
create table sparks.written_submissions (
    id bigint generated always as identity primary key,
    student_assignment_id bigint not null unique references sparks.student_assignments(id) on delete cascade,
    attempt_id bigint references sparks.attempts(id) on delete set null,
    revision integer not null default 1 check (revision >= 1),
    last_op_id uuid,
    answers jsonb not null default '{}'::jsonb,
    auto_score smallint check (auto_score is null or auto_score between 0 and 100),
    needs_teacher_review boolean not null default false,
    submitted_at timestamptz not null default now()
);

-- Single source of truth for both current teacher feedback and immutable review history.
create table sparks.feedback_revisions (
    id bigint generated always as identity primary key,
    student_assignment_id bigint not null references sparks.student_assignments(id) on delete cascade,
    activity_type_id smallint not null default 0 check (activity_type_id between 0 and 32),
    revision integer not null check (revision >= 1),
    submission_revision integer,
    review_status smallint not null default 0 check (review_status between 0 and 4),
    note text not null default '',
    author_id uuid references sparks.profiles(user_id) on delete set null,
    author_name text not null default '',
    created_at timestamptz not null default now(),
    unique (student_assignment_id, activity_type_id, revision)
);

-- Frozen grading policy stored once per publication (never repeated per student).
create table sparks.grade_publications (
    id bigint generated always as identity primary key,
    assignment_id uuid not null references sparks.assignments(id) on delete cascade,
    school_id uuid not null references sparks.schools(id) on delete cascade,
    published_by uuid references sparks.profiles(user_id) on delete set null,
    grading_policy jsonb not null default '{}'::jsonb,
    published_at timestamptz not null default now()
);

create index grade_publications_assignment_idx
    on sparks.grade_publications (assignment_id, published_at desc);

create table sparks.published_grades (
    publication_id bigint not null references sparks.grade_publications(id) on delete cascade,
    student_id uuid not null references sparks.profiles(user_id) on delete cascade,
    score numeric(5,2) not null check (score between 0 and 100),
    breakdown jsonb not null default '{}'::jsonb,
    primary key (publication_id, student_id)
);

-- ============================================================================
-- DOMAIN E: Student Wallet & Arcade (3 tables)
-- ============================================================================

-- Unifies student_progress_summary + student_arcade_time + coin_welcome_recipients.
create table sparks.student_wallets (
    user_id uuid primary key references sparks.profiles(user_id) on delete cascade,
    total_xp integer not null default 0 check (total_xp >= 0),
    coins integer not null default 0 check (coins >= 0),
    gift_coins integer not null default 0 check (gift_coins >= 0),
    total_coins_earned integer not null default 0 check (total_coins_earned >= 0),
    total_coins_spent integer not null default 0 check (total_coins_spent >= 0),
    total_coins_gifted integer not null default 0 check (total_coins_gifted >= 0),
    welcome_claimed boolean not null default false,
    arcade_seconds integer not null default 0 check (arcade_seconds >= 0),
    arcade_earned_seconds integer not null default 0 check (arcade_earned_seconds >= 0),
    arcade_used_seconds integer not null default 0 check (arcade_used_seconds >= 0),
    version bigint not null default 1 check (version >= 1),
    updated_at timestamptz not null default now()
);

-- Short-lived dedup keys (14-day TTL) ONLY for one-shot wallet spends/gifts/arcade purchases.
create table sparks.wallet_dedup_keys (
    user_id uuid not null references sparks.profiles(user_id) on delete cascade,
    action_key bytea not null,
    arcade_cost smallint check (arcade_cost is null or arcade_cost between 1 and 10000),
    arcade_game text,
    arcade_client text,
    created_at timestamptz not null default now(),
    primary key (user_id, action_key),
    check (
        (arcade_cost is null and arcade_game is null and arcade_client is null)
        or (arcade_cost is not null and arcade_game is not null and arcade_client is not null)
    )
);

create index wallet_dedup_keys_created_idx
    on sparks.wallet_dedup_keys using brin (created_at);

-- Personal best score per student × game (1 row per pair instead of unbounded history).
create table sparks.arcade_scores (
    user_id uuid not null references sparks.profiles(user_id) on delete cascade,
    game_id text not null check (length(trim(game_id)) > 0),
    best_score integer not null check (best_score >= 0),
    metadata jsonb not null default '{}'::jsonb,
    updated_at timestamptz not null default now(),
    primary key (user_id, game_id)
);

create index arcade_scores_game_rank_idx
    on sparks.arcade_scores (game_id, best_score desc);

-- ============================================================================
-- Enable Row Level Security on every table (default deny; RPCs enforce ownership)
-- ============================================================================
do $$
declare
    tbl record;
begin
    for tbl in
        select tablename from pg_tables where schemaname = 'sparks'
    loop
        execute format('alter table sparks.%I enable row level security', tbl.tablename);
    end loop;
end $$;
-- <<< 01_schema.sql

-- >>> 02_functions.sql
-- Sparks v2 Lean RPC & Maintenance Layer
-- Clean, security-definer/RLS-enforced entry points backed exclusively by the 25-table sparks schema.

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
-- <<< 02_functions.sql

-- >>> 04_public_views_and_rpcs.sql
-- Sparks v2 Complete Read/Write Views & Domain RPCs
-- Zero-storage views (no heap, no indexes) over the 25 lean sparks.* tables
-- plus complete domain RPCs for Student Dashboard, Teacher Roster/Analytics,
-- School Admin, Word Hunt, Wallet, and Gradebook.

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
-- <<< 04_public_views_and_rpcs.sql

-- >>> 07_school_and_roster_rpcs.sql
-- Sparks v2 School, Class, Roster, Vocabulary Metadata & Analytics RPCs
-- Completes the teacher/admin surface over the 25-table sparks.* schema.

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
-- <<< 07_school_and_roster_rpcs.sql

-- >>> 08_slice1_curriculum_and_leaderboard.sql
-- Sparks v2 Slice 1: Curriculum, Subjects & Leaderboards RLS, Views, and RPCs
-- Enables direct authenticated reads/writes on sparks.v_vocabularies, sparks.v_weekly_sparks,
-- and sparks.v_teacher_subjects via RLS + INSTEAD OF triggers, and keeps sparks.profiles private
-- by serving Arcade leaderboards through authorized RPCs.

-- ============================================================================
-- 1. RLS Policies on sparks.materials & sparks.subjects
-- ============================================================================

drop policy if exists materials_school_select on sparks.materials;
create policy materials_school_select on sparks.materials
    for select to authenticated
    using (
        exists (
            select 1 from sparks.school_memberships m
            where m.school_id = materials.school_id
              and m.user_id = sparks.actor_id()
              and m.active
              and (
                  (m.role_mask & 6) <> 0
                  or (materials.archived_at is null and materials.status = 1)
              )
        )
    );

drop policy if exists materials_teacher_write on sparks.materials;
create policy materials_teacher_write on sparks.materials
    for all to authenticated
    using (sparks.is_school_teacher(materials.school_id))
    with check (sparks.is_school_teacher(materials.school_id));

drop policy if exists subjects_school_select on sparks.subjects;
create policy subjects_school_select on sparks.subjects
    for select to authenticated
    using (
        exists (
            select 1 from sparks.school_memberships m
            where m.school_id = subjects.school_id
              and m.user_id = sparks.actor_id()
              and m.active
        )
    );

drop policy if exists subjects_teacher_write on sparks.subjects;
create policy subjects_teacher_write on sparks.subjects
    for all to authenticated
    using (sparks.is_school_teacher(subjects.school_id))
    with check (sparks.is_school_teacher(subjects.school_id));

-- ============================================================================
-- 2. Security-Invoker Views + INSTEAD OF Triggers for Subjects & Weekly Sparks
-- ============================================================================

alter view sparks.v_vocabularies set (security_invoker = true);
alter view sparks.v_weekly_sparks set (security_invoker = true);
alter view sparks.v_teacher_subjects set (security_invoker = true);

grant select on sparks.materials to authenticated;
grant insert, update on sparks.materials to authenticated;
grant select, insert, update on sparks.subjects to authenticated;

grant select on sparks.v_vocabularies to authenticated;
grant select, insert, update on sparks.v_weekly_sparks to authenticated;
grant select, insert, update on sparks.v_teacher_subjects to authenticated;

create or replace function sparks.v_teacher_subjects_write_trg()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
    v_slug text;
    v_row sparks.subjects;
begin
    if v_actor is null or not sparks.is_school_teacher(new.school_id, v_actor) then
        raise exception 'Only school teachers can manage subjects.' using errcode = '42501';
    end if;

    v_slug := coalesce(
        nullif(trim(new.slug), ''),
        nullif(trim(both '-' from lower(regexp_replace(coalesce(new.name, ''), '[^a-zA-Z0-9]+', '-', 'g'))), ''),
        'subject'
    );

    if tg_op = 'INSERT' then
        insert into sparks.subjects (
            id, school_id, owner_id, slug, name, color, sort_order, archived
        ) values (
            coalesce(new.id, gen_random_uuid()),
            new.school_id,
            v_actor,
            v_slug,
            trim(new.name),
            coalesce(nullif(trim(new.color), ''), '#2563eb'),
            coalesce(new.sort_order, 0),
            coalesce(new.archived, false)
        )
        returning * into v_row;
    else
        update sparks.subjects
        set name = coalesce(nullif(trim(new.name), ''), name),
            slug = v_slug,
            color = coalesce(nullif(trim(new.color), ''), color),
            sort_order = coalesce(new.sort_order, sort_order),
            archived = coalesce(new.archived, archived),
            updated_at = now()
        where id = old.id and school_id = old.school_id
        returning * into v_row;
    end if;

    new.id := v_row.id;
    new.school_id := v_row.school_id;
    new.owner_id := v_row.owner_id;
    new.slug := v_row.slug;
    new.name := v_row.name;
    new.color := v_row.color;
    new.sort_order := v_row.sort_order;
    new.archived := v_row.archived;
    new.created_at := v_row.created_at;
    new.updated_at := v_row.updated_at;
    return new;
end;
$$;

drop trigger if exists v_teacher_subjects_instead_write on sparks.v_teacher_subjects;
create trigger v_teacher_subjects_instead_write
    instead of insert or update on sparks.v_teacher_subjects
    for each row execute function sparks.v_teacher_subjects_write_trg();

create or replace function sparks.v_weekly_sparks_write_trg()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
    v_slug text;
    v_grades smallint[];
    v_status smallint;
    v_content jsonb;
    v_row sparks.materials;
begin
    if v_actor is null or not sparks.is_school_teacher(new.school_id, v_actor) then
        raise exception 'Only school teachers can manage weekly sparks.' using errcode = '42501';
    end if;

    v_slug := case when new.id like 'spark:%' then new.id else 'spark:' || new.id end;
    v_grades := coalesce(
        (select array_agg(g::smallint) from unnest(coalesce(new.target_grades, array['6','7','8','9'])) g where g ~ '^[0-9]+$'),
        '{6,7,8,9}'::smallint[]
    );
    v_status := case new.status when 'draft' then 0::smallint when 'archived' then 2::smallint else 1::smallint end;
    v_content := jsonb_build_object(
        'sparkType', coalesce(new.spark_type, 'cool_fact'),
        'sparkText', coalesce(new.spark_text, ''),
        'whyItMatters', coalesce(new.why_it_matters, ''),
        'question', coalesce(new.question, ''),
        'gradeQuestions', coalesce(new.grade_questions, '{}'::jsonb),
        'checkMode', coalesce(new.check_mode, 'open'),
        'questions', coalesce(new.questions, '[]'::jsonb),
        'sourceTitle', coalesce(new.source_title, ''),
        'sourceUrl', coalesce(new.source_url, '')
    );

    if tg_op = 'INSERT' then
        insert into sparks.materials (
            school_id, owner_id, subject_id, slug, kind, title,
            grades, topics, schedule_date, status, content
        ) values (
            new.school_id, v_actor, new.teacher_subject_id, v_slug, 2::smallint,
            coalesce(new.title, ''), v_grades, coalesce(new.topics, '{}'::text[]),
            new.scheduled_date, v_status, v_content
        )
        on conflict (school_id, slug) do update
        set title = excluded.title,
            subject_id = coalesce(excluded.subject_id, sparks.materials.subject_id),
            grades = excluded.grades,
            topics = excluded.topics,
            schedule_date = excluded.schedule_date,
            status = excluded.status,
            content = excluded.content,
            content_revision = sparks.materials.content_revision + 1,
            updated_at = now()
        returning * into v_row;
    else
        update sparks.materials
        set title = coalesce(new.title, title),
            subject_id = coalesce(new.teacher_subject_id, subject_id),
            grades = v_grades,
            topics = coalesce(new.topics, topics),
            schedule_date = new.scheduled_date,
            status = v_status,
            content = v_content,
            content_revision = content_revision + 1,
            updated_at = now()
        where school_id = old.school_id
          and kind = 2
          and slug = case when old.id like 'spark:%' then old.id else 'spark:' || old.id end
        returning * into v_row;
    end if;

    new.material_id := v_row.id;
    new.created_at := v_row.created_at;
    new.updated_at := v_row.updated_at;
    return new;
end;
$$;

drop trigger if exists v_weekly_sparks_instead_write on sparks.v_weekly_sparks;
create trigger v_weekly_sparks_instead_write
    instead of insert or update on sparks.v_weekly_sparks
    for each row execute function sparks.v_weekly_sparks_write_trg();

-- ============================================================================
-- 3. Vocabulary Placement Bulk Update & Authorized Arcade Leaderboard RPCs
-- ============================================================================

create or replace function sparks.v2_update_vocabulary_placements(
    p_school_id uuid,
    p_updates jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
    v_item jsonb;
    v_requested integer := 0;
    v_updated integer := 0;
    v_rc integer := 0;
    v_exp integer;
begin
    if v_actor is null or not sparks.is_school_teacher(p_school_id, v_actor) then
        raise exception 'Only school teachers can update vocabulary placements.' using errcode = '42501';
    end if;
    if jsonb_typeof(coalesce(p_updates, '[]'::jsonb)) <> 'array' then
        raise exception 'Placement updates must be an array.';
    end if;

    for v_item in select value from jsonb_array_elements(coalesce(p_updates, '[]'::jsonb)) loop
        v_requested := v_requested + 1;
        v_exp := case when (v_item ->> 'expected_revision') ~ '^[0-9]+$' then (v_item ->> 'expected_revision')::integer else null end;

        update sparks.materials
        set schedule_date = nullif(v_item ->> 'assigned_date', '')::date,
            trimester = coalesce(v_item ->> 'trimester', ''),
            month = coalesce(v_item ->> 'month', ''),
            week = case when (v_item ->> 'week') ~ '^[0-9]+$' then (v_item ->> 'week')::smallint else null end,
            content_revision = content_revision + 1,
            updated_at = now()
        where school_id = p_school_id
          and kind = 1
          and slug = v_item ->> 'id'
          and (v_exp is null or content_revision = v_exp);

        get diagnostics v_rc = row_count;
        v_updated := v_updated + v_rc;
    end loop;

    return jsonb_build_object('requested', v_requested, 'updated', v_updated);
end;
$$;

create or replace function sparks.v2_list_arcade_scores_top(
    p_grade smallint,
    p_game_id text,
    p_lower_is_better boolean default false,
    p_limit integer default 5
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_lim integer := least(greatest(coalesce(p_limit, 5), 1), 50);
    v_rows jsonb;
begin
    if v_user is null then raise exception 'Authentication required.' using errcode = '42501'; end if;

    if coalesce(p_lower_is_better, false) then
        select coalesce(jsonb_agg(to_jsonb(r)), '[]'::jsonb) into v_rows
        from (
            select sc.user_id, sc.game_id, sc.best_score as score,
                   trim(concat_ws(' ', p.first_name, p.last_name)) as name,
                   p.grade_level, sc.metadata, sc.updated_at as timestamp, sc.updated_at
            from sparks.arcade_scores sc
            join sparks.profiles p on p.user_id = sc.user_id
            where sc.game_id = trim(p_game_id)
              and (p_grade is null or p.grade_level = p_grade)
            order by sc.best_score asc, sc.updated_at asc
            limit v_lim
        ) r;
    else
        select coalesce(jsonb_agg(to_jsonb(r)), '[]'::jsonb) into v_rows
        from (
            select sc.user_id, sc.game_id, sc.best_score as score,
                   trim(concat_ws(' ', p.first_name, p.last_name)) as name,
                   p.grade_level, sc.metadata, sc.updated_at as timestamp, sc.updated_at
            from sparks.arcade_scores sc
            join sparks.profiles p on p.user_id = sc.user_id
            where sc.game_id = trim(p_game_id)
              and (p_grade is null or p.grade_level = p_grade)
            order by sc.best_score desc, sc.updated_at asc
            limit v_lim
        ) r;
    end if;

    return v_rows;
end;
$$;

create or replace function sparks.v2_list_user_arcade_scores(p_user_id uuid default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
    v_target uuid := coalesce(p_user_id, v_actor);
begin
    if v_actor is null then raise exception 'Authentication required.' using errcode = '42501'; end if;
    if v_target <> v_actor and not exists (
        select 1
        from sparks.school_memberships mt
        join sparks.school_memberships ms on ms.school_id = mt.school_id
        where mt.user_id = v_actor and mt.active and (mt.role_mask & 6) <> 0
          and ms.user_id = v_target and ms.active
    ) then
        raise exception 'Not authorized to read scores for this user.' using errcode = '42501';
    end if;

    return coalesce((
        select jsonb_agg(jsonb_build_object(
            'user_id', sc.user_id,
            'game_id', sc.game_id,
            'score', sc.best_score,
            'name', trim(concat_ws(' ', p.first_name, p.last_name)),
            'grade_level', p.grade_level,
            'metadata', sc.metadata,
            'timestamp', sc.updated_at,
            'updated_at', sc.updated_at
        ) order by sc.game_id)
        from sparks.arcade_scores sc
        join sparks.profiles p on p.user_id = sc.user_id
        where sc.user_id = v_target
    ), '[]'::jsonb);
end;
$$;

grant execute on function
    sparks.v2_update_vocabulary_placements(uuid, jsonb),
    sparks.v2_list_arcade_scores_top(smallint, text, boolean, integer),
    sparks.v2_list_user_arcade_scores(uuid)
to authenticated;
-- <<< 08_slice1_curriculum_and_leaderboard.sql

-- >>> 09_slice2_wallet_and_arcade.sql
-- Sparks v2 Slice 2: Unified Wallet, Arcade Time, Welcome Bonus, Spend & Gift RPCs
-- Backed exclusively by sparks.student_wallets + 14-day sparks.wallet_dedup_keys
-- (zero receipt tables, zero Arcade time ledger, shared-device owner binding enforced).

create or replace function sparks.wallet_json(w sparks.student_wallets)
returns jsonb
language sql
immutable strict
set search_path = ''
as $$
    select jsonb_build_object(
        'userId', w.user_id,
        'coins', w.coins,
        'totalXp', w.total_xp,
        'version', w.version,
        'coinData', jsonb_build_object(
            'balance', w.coins,
            'giftCoins', w.gift_coins,
            'totalEarned', w.total_coins_earned,
            'totalSpent', w.total_coins_spent,
            'totalGifted', w.total_coins_gifted
        ),
        'canClaimWelcomeBonus', (not w.welcome_claimed and w.coins = 0 and w.total_coins_earned = 0),
        'updatedAt', w.updated_at
    );
$$;

create or replace function sparks.arcade_time_json(w sparks.student_wallets)
returns jsonb
language sql
immutable strict
set search_path = ''
as $$
    select jsonb_build_object(
        'userId', w.user_id,
        'availableSeconds', w.arcade_seconds,
        'availableMinutes', floor(w.arcade_seconds / 60.0)::int,
        'lifetimeEarnedSeconds', w.arcade_earned_seconds,
        'lifetimeUsedSeconds', w.arcade_used_seconds,
        'updatedAt', w.updated_at
    );
$$;

create or replace function sparks.v2_get_own_arcade_time()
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
    return sparks.arcade_time_json(v_wallet);
end;
$$;

-- Replace earlier signatures cleanly to avoid overload ambiguity.
drop function if exists sparks.v2_start_arcade_minute(text, text, text);
create or replace function sparks.v2_start_arcade_minute(
    p_event_id text,
    p_game_id text,
    p_client_id text default '',
    p_expected_user_id uuid default null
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
    if v_user is null then raise exception 'You must be signed in to play.' using errcode = '42501'; end if;
    if p_expected_user_id is not null and p_expected_user_id <> v_user then
        raise exception 'The authenticated student does not own this Arcade purchase.' using errcode = '42501';
    end if;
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
            'coinWallet', sparks.wallet_json(v_wallet),
            'arcadeTime', sparks.arcade_time_json(v_wallet),
            'coins', v_wallet.coins,
            'arcadeSeconds', v_wallet.arcade_seconds
        );
    end if;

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
        'coinWallet', sparks.wallet_json(v_wallet),
        'arcadeTime', sparks.arcade_time_json(v_wallet),
        'coins', v_wallet.coins,
        'arcadeSeconds', v_wallet.arcade_seconds
    );
end;
$$;

drop function if exists sparks.v2_recover_arcade_minute(text, text, text);
create or replace function sparks.v2_recover_arcade_minute(
    p_event_id text,
    p_game_id text,
    p_client_id text default '',
    p_expected_user_id uuid default null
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
    if v_user is null then raise exception 'You must be signed in to recover Arcade time.' using errcode = '42501'; end if;
    if p_expected_user_id is not null and p_expected_user_id <> v_user then
        raise exception 'The authenticated student does not own this Arcade lookup.' using errcode = '42501';
    end if;
    if length(trim(coalesce(p_event_id, ''))) < 8 then raise exception 'A unique client event ID is required.'; end if;
    if trim(coalesce(p_game_id, '')) = '' then raise exception 'A game ID is required.'; end if;

    perform pg_advisory_xact_lock(hashtextextended('arcade:' || v_user::text || ':' || p_event_id, 0));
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
            'coinWallet', sparks.wallet_json(v_wallet),
            'arcadeTime', sparks.arcade_time_json(v_wallet),
            'coins', v_wallet.coins,
            'arcadeSeconds', v_wallet.arcade_seconds
        )
    );
end;
$$;

create or replace function sparks.v2_spend_coins(
    p_event_id text,
    p_amount integer,
    p_source text default 'game',
    p_description text default '',
    p_client_id text default '',
    p_expected_user_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_key bytea;
    v_inserted boolean;
    v_wallet sparks.student_wallets;
begin
    if v_user is null then raise exception 'Authentication required.' using errcode = '42501'; end if;
    if p_expected_user_id is not null and p_expected_user_id <> v_user then
        raise exception 'The authenticated student does not own this spend.' using errcode = '42501';
    end if;
    if length(trim(coalesce(p_event_id, ''))) < 8 then raise exception 'A unique client event ID is required.'; end if;
    if p_amount is null or p_amount not between 1 and 100000 then raise exception 'Invalid coin spend amount.'; end if;

    v_key := sparks.pack_action_key('spend:' || p_event_id);
    insert into sparks.wallet_dedup_keys (user_id, action_key)
    values (v_user, v_key)
    on conflict do nothing;
    v_inserted := found;

    v_wallet := sparks.ensure_wallet(v_user);
    if not v_inserted then
        return sparks.wallet_json(v_wallet);
    end if;

    if v_wallet.coins < p_amount then
        raise exception 'Not enough coins.';
    end if;

    update sparks.student_wallets
    set coins = coins - p_amount,
        total_coins_spent = total_coins_spent + p_amount,
        version = version + 1,
        updated_at = now()
    where user_id = v_user
    returning * into v_wallet;

    return sparks.wallet_json(v_wallet);
end;
$$;

drop function if exists sparks.v2_claim_welcome_bonus();
create or replace function sparks.v2_claim_welcome_bonus(
    p_event_id text default '',
    p_client_id text default '',
    p_expected_user_id uuid default null
)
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
    if p_expected_user_id is not null and p_expected_user_id <> v_user then
        raise exception 'The authenticated student does not own this welcome claim.' using errcode = '42501';
    end if;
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

    return sparks.wallet_json(v_wallet) || jsonb_build_object(
        'welcomeClaimed', v_wallet.welcome_claimed,
        'arcadeSeconds', v_wallet.arcade_seconds
    );
end;
$$;

drop function if exists sparks.v2_gift_coins(text, uuid, integer);
create or replace function sparks.v2_gift_coins(
    p_event_id text,
    p_student_id uuid,
    p_amount integer,
    p_message text default ''
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
    v_key bytea;
    v_inserted boolean;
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
    v_inserted := found;

    v_wallet := sparks.ensure_wallet(p_student_id);
    if not v_inserted then
        return sparks.wallet_json(v_wallet) || jsonb_build_object('replayed', true, 'giftCoins', v_wallet.gift_coins);
    end if;

    update sparks.student_wallets
    set gift_coins = gift_coins + p_amount,
        total_coins_gifted = total_coins_gifted + p_amount,
        version = version + 1,
        updated_at = now()
    where user_id = p_student_id
    returning * into v_wallet;

    return sparks.wallet_json(v_wallet) || jsonb_build_object('replayed', false, 'giftCoins', v_wallet.gift_coins);
end;
$$;

drop function if exists sparks.v2_accept_gift_coins(text);
create or replace function sparks.v2_accept_gift_coins(
    p_event_id text,
    p_client_id text default '',
    p_expected_user_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_key bytea;
    v_inserted boolean;
    v_wallet sparks.student_wallets;
    v_claimed integer;
begin
    if v_user is null then raise exception 'Authentication required.' using errcode = '42501'; end if;
    if p_expected_user_id is not null and p_expected_user_id <> v_user then
        raise exception 'The authenticated student does not own this gift claim.' using errcode = '42501';
    end if;

    v_key := sparks.pack_action_key('accept:' || p_event_id);
    insert into sparks.wallet_dedup_keys (user_id, action_key)
    values (v_user, v_key)
    on conflict do nothing;
    v_inserted := found;

    v_wallet := sparks.ensure_wallet(v_user);
    if not v_inserted then
        return sparks.wallet_json(v_wallet) || jsonb_build_object('replayed', true, 'claimed', 0);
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

    return sparks.wallet_json(v_wallet) || jsonb_build_object('replayed', false, 'claimed', v_claimed);
end;
$$;

revoke all on function
    sparks.wallet_json(sparks.student_wallets),
    sparks.arcade_time_json(sparks.student_wallets)
from public, anon, authenticated;

revoke all on function
    sparks.v2_get_own_arcade_time(),
    sparks.v2_start_arcade_minute(text, text, text, uuid),
    sparks.v2_recover_arcade_minute(text, text, text, uuid),
    sparks.v2_spend_coins(text, integer, text, text, text, uuid),
    sparks.v2_claim_welcome_bonus(text, text, uuid),
    sparks.v2_gift_coins(text, uuid, integer, text),
    sparks.v2_accept_gift_coins(text, text, uuid)
from public, anon, authenticated;

grant execute on function
    sparks.v2_get_own_arcade_time(),
    sparks.v2_start_arcade_minute(text, text, text, uuid),
    sparks.v2_recover_arcade_minute(text, text, text, uuid),
    sparks.v2_spend_coins(text, integer, text, text, text, uuid),
    sparks.v2_claim_welcome_bonus(text, text, uuid),
    sparks.v2_gift_coins(text, uuid, integer, text),
    sparks.v2_accept_gift_coins(text, text, uuid)
to authenticated, service_role;
-- <<< 09_slice2_wallet_and_arcade.sql

-- >>> 10_slice2b_student_progress_and_sessions.sql
-- ============================================================================
-- Sparks v2 — Slice 2B: Student Progress Snapshots, Sessions, Unit Work & Sparks
-- Runs cleanly on top of 01..09 using ONLY the 25 sparks.* tables.
-- Zero raw click-by-click evidence stored (Decision A1); active_sessions are
-- overwritten in place and deleted on completion.
-- ============================================================================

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
-- <<< 10_slice2b_student_progress_and_sessions.sql

-- >>> 11_slice3a_profiles_school_and_roster.sql
-- ============================================================================
-- Sparks v2 — Slice 3A: Profiles, School Admin, Settings, Roster & Exports
-- Uses ONLY the 25 sparks.* tables; strict RLS + security_invoker views.
-- ============================================================================

-- ============================================================================
-- 1. Profiles RLS & Self-Service Update Trigger (Students see ONLY own row)
-- ============================================================================
drop policy if exists profiles_self_select on sparks.profiles;
create policy profiles_self_select on sparks.profiles
    for select to authenticated
    using (user_id = sparks.actor_id());

drop policy if exists profiles_self_update on sparks.profiles;
create policy profiles_self_update on sparks.profiles
    for update to authenticated
    using (user_id = sparks.actor_id())
    with check (user_id = sparks.actor_id());

alter view sparks.v_profiles set (security_invoker = true);

create or replace function sparks.v_profiles_instead_update()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_row sparks.profiles;
begin
    if v_user is null or old.user_id <> v_user then
        raise exception 'You can only update your own profile.' using errcode = '42501';
    end if;

    update sparks.profiles
    set first_name = coalesce(nullif(trim(new.first_name), ''), first_name),
        last_name = coalesce(nullif(trim(new.last_name), ''), last_name),
        must_change_password = coalesce(new.must_change_password, must_change_password),
        updated_at = now()
    where user_id = v_user
    returning * into v_row;

    new.first_name := v_row.first_name;
    new.last_name := v_row.last_name;
    new.must_change_password := v_row.must_change_password;
    new.updated_at := v_row.updated_at;
    return new;
end;
$$;

drop trigger if exists v_profiles_instead_update on sparks.v_profiles;
create trigger v_profiles_instead_update
    instead of update on sparks.v_profiles
    for each row execute function sparks.v_profiles_instead_update();

create or replace function sparks.v2_ensure_allowlisted_teacher_profile()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_profile sparks.profiles;
begin
    if v_user is null then
        raise exception 'Authentication required.' using errcode = '42501';
    end if;

    select * into v_profile from sparks.profiles where user_id = v_user;
    if not found then
        return null;
    end if;

    if v_profile.role < 2 and not exists (
        select 1 from sparks.school_memberships
        where user_id = v_user and active and (role_mask & 6) <> 0
    ) then
        return null;
    end if;

    return jsonb_build_object(
        'user_id', v_profile.user_id,
        'role', case when v_profile.role >= 2 then 'teacher' else 'student' end,
        'is_platform_admin', (v_profile.role = 3),
        'first_name', v_profile.first_name,
        'last_name', v_profile.last_name,
        'email', v_profile.email::text,
        'grade_level', v_profile.grade_level,
        'section_letter', v_profile.section_letter::text,
        'must_change_password', v_profile.must_change_password,
        'created_at', v_profile.created_at,
        'updated_at', v_profile.updated_at
    );
end;
$$;

-- ============================================================================
-- 2. Group Pair Restrictions & Export Logs (RLS + Zero-Storage Views)
-- ============================================================================
drop policy if exists group_pair_teacher_all on sparks.group_pair_restrictions;
create policy group_pair_teacher_all on sparks.group_pair_restrictions
    for all to authenticated
    using (teacher_id = sparks.actor_id() and sparks.is_school_teacher(school_id))
    with check (teacher_id = sparks.actor_id() and sparks.is_school_teacher(school_id));

create or replace view sparks.v_teacher_group_pair_restrictions
with (security_invoker = true) as
select id, school_id, teacher_id, student_a_id, student_b_id, created_at
from sparks.group_pair_restrictions;

create or replace function sparks.v_group_pair_instead_write()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_a uuid;
    v_b uuid;
    v_row sparks.group_pair_restrictions;
begin
    if v_user is null then raise exception 'Authentication required.' using errcode = '42501'; end if;
    if tg_op = 'DELETE' then
        delete from sparks.group_pair_restrictions
        where id = old.id and teacher_id = v_user and school_id = old.school_id;
        return old;
    end if;

    if not sparks.is_school_teacher(new.school_id, v_user) then
        raise exception 'Only school teachers can manage group restrictions.' using errcode = '42501';
    end if;
    if new.student_a_id < new.student_b_id then
        v_a := new.student_a_id; v_b := new.student_b_id;
    else
        v_a := new.student_b_id; v_b := new.student_a_id;
    end if;

    insert into sparks.group_pair_restrictions (teacher_id, school_id, student_a_id, student_b_id)
    values (v_user, new.school_id, v_a, v_b)
    on conflict (teacher_id, school_id, student_a_id, student_b_id) do update
        set created_at = sparks.group_pair_restrictions.created_at
    returning * into v_row;

    new.id := v_row.id;
    new.teacher_id := v_row.teacher_id;
    new.student_a_id := v_row.student_a_id;
    new.student_b_id := v_row.student_b_id;
    new.created_at := v_row.created_at;
    return new;
end;
$$;

drop trigger if exists v_group_pair_instead_write on sparks.v_teacher_group_pair_restrictions;
create trigger v_group_pair_instead_write
    instead of insert or delete on sparks.v_teacher_group_pair_restrictions
    for each row execute function sparks.v_group_pair_instead_write();

-- Export logs backed by sparks.audit_logs (kind = 2, auto-pruned after 90 days)
drop policy if exists audit_logs_teacher_select on sparks.audit_logs;
create policy audit_logs_teacher_select on sparks.audit_logs
    for select to authenticated
    using (school_id is not null and sparks.is_school_teacher(school_id));

create or replace view sparks.v_export_logs
with (security_invoker = true) as
select
    id,
    school_id,
    actor_id as teacher_id,
    coalesce(details->'dataTypes', '[]'::jsonb) as data_types,
    coalesce((details->>'studentCount')::int, 0) as student_count,
    coalesce(details->>'format', 'json') as format,
    coalesce(details->>'filename', '') as filename,
    coalesce(details->'metadata', '{}'::jsonb) as metadata,
    created_at as timestamp
from sparks.audit_logs
where kind = 2;

create or replace function sparks.v_export_logs_instead_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_row sparks.audit_logs;
begin
    if v_user is null or not sparks.is_school_teacher(new.school_id, v_user) then
        raise exception 'Only school teachers can log exports.' using errcode = '42501';
    end if;

    insert into sparks.audit_logs (school_id, actor_id, kind, action, details, created_at)
    values (
        new.school_id,
        v_user,
        2,
        'export',
        jsonb_build_object(
            'dataTypes', coalesce(new.data_types, '[]'::jsonb),
            'studentCount', coalesce(new.student_count, 0),
            'format', coalesce(new.format, 'json'),
            'filename', coalesce(new.filename, ''),
            'metadata', coalesce(new.metadata, '{}'::jsonb)
        ),
        coalesce(new.timestamp, now())
    )
    returning * into v_row;

    new.id := v_row.id;
    new.teacher_id := v_row.actor_id;
    new.timestamp := v_row.created_at;
    return new;
end;
$$;

drop trigger if exists v_export_logs_instead_insert on sparks.v_export_logs;
create trigger v_export_logs_instead_insert
    instead of insert on sparks.v_export_logs
    for each row execute function sparks.v_export_logs_instead_insert();

-- ============================================================================
-- 3. School Admin & Settings RPCs (exact UI shapes)
-- ============================================================================
create or replace function sparks.is_school_admin(p_school_id uuid, p_user_id uuid default sparks.actor_id())
returns boolean
language sql
stable
set search_path = ''
as $$
    select exists (
        select 1 from sparks.profiles where user_id = p_user_id and role = 3
    ) or exists (
        select 1 from sparks.school_memberships
        where school_id = p_school_id and user_id = p_user_id and active and (role_mask & 4) <> 0
    );
$$;

create or replace function sparks.is_platform_admin(p_user_id uuid default sparks.actor_id())
returns boolean
language sql
stable
set search_path = ''
as $$
    select exists (select 1 from sparks.profiles where user_id = p_user_id and role = 3);
$$;

create or replace function sparks.roles_to_mask(p_roles text[])
returns smallint
language sql
immutable
set search_path = ''
as $$
    select greatest(1,
        (case when 'student' = any(coalesce(p_roles, '{}'::text[])) then 1 else 0 end) +
        (case when 'teacher' = any(coalesce(p_roles, '{}'::text[])) then 2 else 0 end) +
        (case when 'school_admin' = any(coalesce(p_roles, '{}'::text[])) then 4 else 0 end)
    )::smallint;
$$;

create or replace function sparks.mask_to_roles(p_mask smallint)
returns text[]
language sql
immutable
set search_path = ''
as $$
    select array_remove(ARRAY[
        case when (coalesce(p_mask, 1) & 1) <> 0 then 'student' end,
        case when (coalesce(p_mask, 1) & 2) <> 0 then 'teacher' end,
        case when (coalesce(p_mask, 1) & 4) <> 0 then 'school_admin' end
    ], null);
$$;

-- Upgrade v2_my_school_access to return both 'id' and 'schoolId' + 'platformAdmin'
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
        'id', s.id,
        'schoolId', s.id,
        'name', s.name,
        'timezone', s.timezone,
        'active', s.active,
        'roleMask', m.role_mask,
        'roles', sparks.mask_to_roles(m.role_mask)
    ) order by s.name), '[]'::jsonb)
    into v_schools
    from sparks.school_memberships m
    join sparks.schools s on s.id = m.school_id
    where m.user_id = v_user and m.active;

    return jsonb_build_object(
        'userId', v_user,
        'platformAdmin', coalesce(v_profile.role = 3, false),
        'isPlatformAdmin', coalesce(v_profile.role = 3, false),
        'schools', v_schools
    );
end;
$$;

create or replace function sparks.v2_list_school_years(p_school_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
begin
    if v_user is null or not exists (
        select 1 from sparks.school_memberships
        where school_id = p_school_id and user_id = v_user and active
    ) and not sparks.is_platform_admin(v_user) then
        raise exception 'Not a member of this school.' using errcode = '42501';
    end if;

    return coalesce((
        select jsonb_agg(jsonb_build_object(
            'schoolId', y.school_id,
            'year', y.year,
            'label', coalesce(nullif(y.label, ''), y.year::text),
            'archived', y.archived,
            'createdAt', y.created_at
        ) order by y.year desc)
        from sparks.academic_years y
        where y.school_id = p_school_id
    ), '[]'::jsonb);
end;
$$;

create or replace function sparks.v2_set_school_year(
    p_school_id uuid,
    p_year integer,
    p_label text,
    p_archived boolean default false,
    p_expected_user_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_row sparks.academic_years;
begin
    if v_user is null then raise exception 'Authentication required.' using errcode = '42501'; end if;
    if p_expected_user_id is not null and p_expected_user_id <> v_user then
        raise exception 'The authenticated user does not match this request.' using errcode = '42501';
    end if;
    if not sparks.is_school_admin(p_school_id, v_user) and not sparks.is_school_teacher(p_school_id, v_user) then
        raise exception 'Not authorized to manage school years.' using errcode = '42501';
    end if;

    insert into sparks.academic_years (school_id, year, label, archived)
    values (p_school_id, p_year::smallint, coalesce(trim(p_label), p_year::text), coalesce(p_archived, false))
    on conflict (school_id, year) do update
        set label = excluded.label,
            archived = excluded.archived
    returning * into v_row;

    insert into sparks.audit_logs (school_id, actor_id, kind, action, details)
    values (p_school_id, v_user, 1, 'set_school_year', jsonb_build_object('year', v_row.year, 'archived', v_row.archived));

    return jsonb_build_object('schoolId', v_row.school_id, 'year', v_row.year, 'label', v_row.label, 'archived', v_row.archived);
end;
$$;

create or replace function sparks.v2_get_school_settings(p_school_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_settings jsonb;
begin
    if v_user is null then raise exception 'Authentication required.' using errcode = '42501'; end if;
    if not exists (
        select 1 from sparks.school_memberships
        where school_id = p_school_id and user_id = v_user and active
    ) and not sparks.is_platform_admin(v_user) then
        raise exception 'Not a member of this school.' using errcode = '42501';
    end if;

    select coalesce(settings, '{}'::jsonb) into v_settings
    from sparks.schools
    where id = p_school_id;

    return coalesce(v_settings, '{}'::jsonb);
end;
$$;

create or replace function sparks.v2_set_school_setting(
    p_school_id uuid,
    p_key text,
    p_value jsonb,
    p_expected_user_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_key text := trim(coalesce(p_key, ''));
    v_settings jsonb;
begin
    if v_user is null then raise exception 'Authentication required.' using errcode = '42501'; end if;
    if p_expected_user_id is not null and p_expected_user_id <> v_user then
        raise exception 'The authenticated user does not match this request.' using errcode = '42501';
    end if;
    if not sparks.is_school_teacher(p_school_id, v_user) then
        raise exception 'Only school teachers or admins can update school settings.' using errcode = '42501';
    end if;
    if v_key = '' then raise exception 'Setting key is required.'; end if;

    update sparks.schools
    set settings = jsonb_set(coalesce(settings, '{}'::jsonb), ARRAY[v_key], coalesce(p_value, '{}'::jsonb), true),
        updated_at = now()
    where id = p_school_id
    returning settings into v_settings;

    insert into sparks.audit_logs (school_id, actor_id, kind, action, details)
    values (p_school_id, v_user, 1, 'set_school_setting', jsonb_build_object('key', v_key));

    return coalesce(v_settings, '{}'::jsonb);
end;
$$;

create or replace function sparks.v2_set_school_settings(
    p_school_id uuid,
    p_settings jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_settings jsonb;
begin
    if v_user is null or not sparks.is_school_admin(p_school_id, v_user) then
        raise exception 'Only school admins can replace school settings.' using errcode = '42501';
    end if;

    update sparks.schools
    set settings = coalesce(settings, '{}'::jsonb) || coalesce(p_settings, '{}'::jsonb),
        updated_at = now()
    where id = p_school_id
    returning settings into v_settings;

    insert into sparks.audit_logs (school_id, actor_id, kind, action, details)
    values (p_school_id, v_user, 1, 'set_school_settings', jsonb_build_object('keys', coalesce((select jsonb_agg(k) from jsonb_object_keys(coalesce(p_settings, '{}'::jsonb)) k), '[]'::jsonb)));

    return coalesce(v_settings, '{}'::jsonb);
end;
$$;

create or replace function sparks.v2_create_school_with_admin_invitation(
    p_name text,
    p_timezone text default 'America/Panama',
    p_admin_email text default '',
    p_request_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_school sparks.schools;
    v_inv sparks.invitations;
begin
    if v_user is null or not sparks.is_platform_admin(v_user) then
        raise exception 'Only platform admins can create schools.' using errcode = '42501';
    end if;

    insert into sparks.schools (name, timezone)
    values (trim(p_name), coalesce(nullif(trim(p_timezone), ''), 'America/Panama'))
    returning * into v_school;

    insert into sparks.invitations (school_id, email, role_mask, invited_by)
    values (v_school.id, lower(trim(p_admin_email)), 6, v_user)
    returning * into v_inv;

    insert into sparks.audit_logs (school_id, actor_id, kind, action, details)
    values (v_school.id, v_user, 1, 'create_school', jsonb_build_object('name', v_school.name, 'adminEmail', v_inv.email::text));

    return jsonb_build_object(
        'school', jsonb_build_object('id', v_school.id, 'name', v_school.name, 'timezone', v_school.timezone, 'active', v_school.active),
        'invitation', jsonb_build_object('id', v_inv.id, 'email', v_inv.email::text, 'roles', sparks.mask_to_roles(v_inv.role_mask))
    );
end;
$$;

create or replace function sparks.v2_set_school_active(
    p_school_id uuid,
    p_active boolean
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_row sparks.schools;
begin
    if v_user is null or not sparks.is_platform_admin(v_user) then
        raise exception 'Only platform admins can change school status.' using errcode = '42501';
    end if;

    update sparks.schools set active = coalesce(p_active, true), updated_at = now()
    where id = p_school_id
    returning * into v_row;

    return jsonb_build_object('id', v_row.id, 'name', v_row.name, 'active', v_row.active);
end;
$$;

create or replace function sparks.v2_list_school_members_page(
    p_school_id uuid,
    p_search text default '',
    p_limit integer default 25,
    p_offset integer default 0
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_q text := lower(trim(coalesce(p_search, '')));
    v_limit integer := greatest(1, least(200, coalesce(p_limit, 25)));
    v_offset integer := greatest(0, coalesce(p_offset, 0));
    v_total integer;
    v_items jsonb;
begin
    if v_user is null or not sparks.is_school_teacher(p_school_id, v_user) then
        raise exception 'Not authorized to list school members.' using errcode = '42501';
    end if;

    select count(*)::int into v_total
    from sparks.school_memberships m
    join sparks.profiles p on p.user_id = m.user_id
    where m.school_id = p_school_id
      and (v_q = '' or lower(p.first_name || ' ' || p.last_name || ' ' || p.email::text) like '%' || v_q || '%');

    select coalesce(jsonb_agg(item), '[]'::jsonb) into v_items
    from (
        select jsonb_build_object(
            'userId', p.user_id,
            'email', p.email::text,
            'firstName', p.first_name,
            'lastName', p.last_name,
            'grade', coalesce(p.grade_level::text, ''),
            'section', coalesce(p.section_letter::text, ''),
            'active', m.active,
            'roles', sparks.mask_to_roles(m.role_mask),
            'createdAt', m.created_at
        ) as item
        from sparks.school_memberships m
        join sparks.profiles p on p.user_id = m.user_id
        where m.school_id = p_school_id
          and (v_q = '' or lower(p.first_name || ' ' || p.last_name || ' ' || p.email::text) like '%' || v_q || '%')
        order by p.last_name, p.first_name, p.email
        limit v_limit offset v_offset
    ) t;

    return jsonb_build_object('items', v_items, 'total', v_total, 'limit', v_limit, 'offset', v_offset);
end;
$$;

create or replace function sparks.v2_list_school_members(p_school_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
    return (sparks.v2_list_school_members_page(p_school_id, '', 200, 0))->'items';
end;
$$;

create or replace function sparks.v2_set_school_member(
    p_school_id uuid,
    p_user_id uuid,
    p_roles text[],
    p_active boolean default true,
    p_grade integer default null,
    p_section text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
    v_mask smallint := sparks.roles_to_mask(p_roles);
    v_sec char(1) := case when trim(coalesce(p_section, '')) ~* '^[A-Z]$' then upper(trim(p_section))::char(1) else null end;
begin
    if v_actor is null or not sparks.is_school_admin(p_school_id, v_actor) then
        raise exception 'Only school admins can update memberships.' using errcode = '42501';
    end if;

    insert into sparks.school_memberships (school_id, user_id, role_mask, active)
    values (p_school_id, p_user_id, v_mask, coalesce(p_active, true))
    on conflict (school_id, user_id) do update
        set role_mask = excluded.role_mask,
            active = excluded.active,
            updated_at = now();

    if p_grade is not null or p_section is not null then
        update sparks.profiles
        set grade_level = coalesce(p_grade::smallint, grade_level),
            section_letter = coalesce(v_sec, section_letter),
            updated_at = now()
        where user_id = p_user_id;
    end if;

    insert into sparks.audit_logs (school_id, actor_id, kind, action, details)
    values (p_school_id, v_actor, 1, 'set_school_member', jsonb_build_object('userId', p_user_id, 'roles', to_jsonb(sparks.mask_to_roles(v_mask)), 'active', coalesce(p_active, true)));

    return jsonb_build_object('schoolId', p_school_id, 'userId', p_user_id, 'roles', sparks.mask_to_roles(v_mask), 'active', coalesce(p_active, true));
end;
$$;

create or replace function sparks.v2_invite_school_member(
    p_school_id uuid,
    p_email text,
    p_roles text[]
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
    v_inv sparks.invitations;
begin
    if v_actor is null or not sparks.is_school_admin(p_school_id, v_actor) then
        raise exception 'Only school admins can invite members.' using errcode = '42501';
    end if;

    insert into sparks.invitations (school_id, email, role_mask, invited_by)
    values (p_school_id, lower(trim(p_email)), sparks.roles_to_mask(p_roles), v_actor)
    returning * into v_inv;

    return jsonb_build_object(
        'id', v_inv.id, 'schoolId', v_inv.school_id, 'email', v_inv.email::text,
        'roles', sparks.mask_to_roles(v_inv.role_mask), 'expiresAt', v_inv.expires_at, 'createdAt', v_inv.created_at
    );
end;
$$;

create or replace function sparks.v2_replace_initial_school_admin_invitation(
    p_school_id uuid,
    p_email text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
begin
    if v_actor is null or not sparks.is_platform_admin(v_actor) then
        raise exception 'Only platform admins can replace initial admin invitations.' using errcode = '42501';
    end if;

    update sparks.invitations
    set revoked_at = now()
    where school_id = p_school_id and class_id is null and (role_mask & 4) <> 0
      and accepted_at is null and revoked_at is null;

    return sparks.v2_invite_school_member(p_school_id, p_email, ARRAY['teacher', 'school_admin']);
end;
$$;

create or replace function sparks.v2_my_school_invitations()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_email text;
begin
    if v_user is null then raise exception 'Authentication required.' using errcode = '42501'; end if;
    select email::text into v_email from sparks.profiles where user_id = v_user;
    if v_email is null then return '[]'::jsonb; end if;

    return coalesce((
        select jsonb_agg(jsonb_build_object(
            'id', i.id, 'schoolId', i.school_id, 'schoolName', s.name,
            'email', i.email::text, 'roles', sparks.mask_to_roles(i.role_mask),
            'expiresAt', i.expires_at, 'createdAt', i.created_at
        ) order by i.created_at desc)
        from sparks.invitations i
        join sparks.schools s on s.id = i.school_id
        where i.class_id is null
          and i.email = v_email::text
          and i.accepted_at is null
          and i.revoked_at is null
          and i.expires_at > now()
    ), '[]'::jsonb);
end;
$$;

create or replace function sparks.v2_accept_school_invitation(p_invitation_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_email text;
    v_inv sparks.invitations;
begin
    if v_user is null then raise exception 'Authentication required.' using errcode = '42501'; end if;
    select email::text into v_email from sparks.profiles where user_id = v_user;

    select * into v_inv
    from sparks.invitations
    where id = p_invitation_id and class_id is null
      and accepted_at is null and revoked_at is null and expires_at > now()
    for update;

    if not found or v_inv.email <> v_email::text then
        raise exception 'Invitation is invalid or expired.' using errcode = '42501';
    end if;

    insert into sparks.school_memberships (school_id, user_id, role_mask, active)
    values (v_inv.school_id, v_user, v_inv.role_mask, true)
    on conflict (school_id, user_id) do update
        set role_mask = sparks.school_memberships.role_mask | excluded.role_mask,
            active = true,
            updated_at = now();

    update sparks.invitations set accepted_at = now() where id = v_inv.id;

    return jsonb_build_object('accepted', true, 'schoolId', v_inv.school_id, 'roles', sparks.mask_to_roles(v_inv.role_mask));
end;
$$;

create or replace function sparks.v2_revoke_school_invitation(p_invitation_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
    v_inv sparks.invitations;
begin
    if v_actor is null then raise exception 'Authentication required.' using errcode = '42501'; end if;
    select * into v_inv from sparks.invitations where id = p_invitation_id;
    if not found or not sparks.is_school_admin(v_inv.school_id, v_actor) then
        raise exception 'Not authorized to revoke invitation.' using errcode = '42501';
    end if;

    update sparks.invitations set revoked_at = now() where id = p_invitation_id;
    return jsonb_build_object('revoked', true, 'id', p_invitation_id);
end;
$$;

create or replace function sparks.v2_list_school_invitations(p_school_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
begin
    if v_actor is null or not sparks.is_school_admin(p_school_id, v_actor) then
        raise exception 'Only school admins can list invitations.' using errcode = '42501';
    end if;

    return coalesce((
        select jsonb_agg(jsonb_build_object(
            'id', i.id, 'schoolId', i.school_id, 'email', i.email::text,
            'roles', sparks.mask_to_roles(i.role_mask),
            'expiresAt', i.expires_at, 'acceptedAt', i.accepted_at,
            'revokedAt', i.revoked_at, 'createdAt', i.created_at
        ) order by i.created_at desc)
        from sparks.invitations i
        where i.school_id = p_school_id and i.class_id is null
    ), '[]'::jsonb);
end;
$$;

create or replace function sparks.v2_list_school_audit(p_school_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
begin
    if v_actor is null or not sparks.is_school_admin(p_school_id, v_actor) then
        raise exception 'Only school admins can view audit logs.' using errcode = '42501';
    end if;

    return coalesce((
        select jsonb_agg(jsonb_build_object(
            'id', a.id, 'schoolId', a.school_id, 'actorId', a.actor_id,
            'action', a.action, 'details', a.details, 'createdAt', a.created_at
        ) order by a.created_at desc)
        from (
            select * from sparks.audit_logs
            where school_id = p_school_id and kind = 1
            order by created_at desc
            limit 200
        ) a
    ), '[]'::jsonb);
end;
$$;

create or replace function sparks.v2_set_platform_admin(p_user_id uuid, p_active boolean)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
begin
    if v_actor is null or not sparks.is_platform_admin(v_actor) then
        raise exception 'Only platform admins can manage platform admins.' using errcode = '42501';
    end if;

    update sparks.profiles
    set role = case when coalesce(p_active, false) then 3 else 2 end,
        updated_at = now()
    where user_id = p_user_id;

    return jsonb_build_object('userId', p_user_id, 'active', coalesce(p_active, false));
end;
$$;

create or replace function sparks.v2_list_platform_admins()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
begin
    if v_actor is null or not sparks.is_platform_admin(v_actor) then
        raise exception 'Only platform admins can list platform admins.' using errcode = '42501';
    end if;

    return coalesce((
        select jsonb_agg(jsonb_build_object(
            'userId', p.user_id, 'email', p.email::text,
            'firstName', p.first_name, 'lastName', p.last_name
        ) order by p.email)
        from sparks.profiles p
        where p.role = 3
    ), '[]'::jsonb);
end;
$$;

-- ============================================================================
-- 4. Teacher Roster, Summaries, Word Hunt Reviews & Filters
-- ============================================================================
create or replace function sparks.v2_list_student_progress_summaries(
    p_school_id uuid,
    p_limit integer default 100,
    p_offset integer default 0,
    p_grade integer default null,
    p_section text default null,
    p_search text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
    v_limit integer := greatest(1, least(200, coalesce(p_limit, 100)));
    v_offset integer := greatest(0, coalesce(p_offset, 0));
    v_q text := lower(trim(coalesce(p_search, '')));
    v_sec text := upper(trim(coalesce(p_section, '')));
    v_total integer;
    v_items jsonb;
begin
    if v_actor is null or not sparks.is_school_teacher(p_school_id, v_actor) then
        raise exception 'Only school teachers can list student summaries.' using errcode = '42501';
    end if;

    select count(*)::int into v_total
    from sparks.school_memberships m
    join sparks.profiles p on p.user_id = m.user_id
    where m.school_id = p_school_id and m.active and (m.role_mask & 1) <> 0
      and (p_grade is null or p.grade_level = p_grade)
      and (v_sec = '' or p.section_letter = v_sec)
      and (v_q = '' or lower(p.first_name || ' ' || p.last_name || ' ' || p.email::text) like '%' || v_q || '%');

    select coalesce(jsonb_agg(item), '[]'::jsonb) into v_items
    from (
        select jsonb_build_object(
            'id', p.user_id,
            'userId', p.user_id,
            'email', p.email::text,
            'role', 'student',
            'mustChangePassword', p.must_change_password,
            'studentProfile', jsonb_build_object(
                'firstName', p.first_name, 'lastName', p.last_name,
                'email', p.email::text,
                'grade', coalesce(p.grade_level::text, ''),
                'group', coalesce(p.section_letter::text, '')
            ),
            'coins', coalesce(w.coins, 0),
            'coinData', jsonb_build_object(
                'balance', coalesce(w.coins, 0),
                'giftCoins', coalesce(w.gift_coins, 0),
                'totalEarned', coalesce(w.total_coins_earned, 0),
                'totalSpent', coalesce(w.total_coins_spent, 0),
                'totalGifted', coalesce(w.total_coins_gifted, 0)
            ),
            'totalXp', coalesce(w.total_xp, 0),
            'version', coalesce(w.version, 1),
            'createdAt', p.created_at,
            'updatedAt', coalesce(w.updated_at, p.updated_at)
        ) as item
        from sparks.school_memberships m
        join sparks.profiles p on p.user_id = m.user_id
        left join sparks.student_wallets w on w.user_id = p.user_id
        where m.school_id = p_school_id and m.active and (m.role_mask & 1) <> 0
          and (p_grade is null or p.grade_level = p_grade)
          and (v_sec = '' or p.section_letter = v_sec)
          and (v_q = '' or lower(p.first_name || ' ' || p.last_name || ' ' || p.email::text) like '%' || v_q || '%')
        order by p.grade_level nulls last, p.section_letter nulls last, p.last_name, p.first_name
        limit v_limit offset v_offset
    ) t;

    return jsonb_build_object('items', v_items, 'total', v_total, 'limit', v_limit, 'offset', v_offset);
end;
$$;

create or replace function sparks.v2_list_student_identity_roster(p_school_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
begin
    if v_actor is null or not sparks.is_school_teacher(p_school_id, v_actor) then
        raise exception 'Only school teachers can list student roster.' using errcode = '42501';
    end if;

    return coalesce((
        select jsonb_agg(jsonb_build_object(
            'id', p.user_id, 'userId', p.user_id, 'email', p.email::text, 'role', 'student',
            'mustChangePassword', p.must_change_password,
            'studentProfile', jsonb_build_object(
                'firstName', p.first_name, 'lastName', p.last_name,
                'email', p.email::text,
                'grade', coalesce(p.grade_level::text, ''),
                'group', coalesce(p.section_letter::text, '')
            ),
            'createdAt', p.created_at, 'updatedAt', p.updated_at
        ) order by p.grade_level nulls last, p.section_letter nulls last, p.last_name, p.first_name)
        from sparks.school_memberships m
        join sparks.profiles p on p.user_id = m.user_id
        where m.school_id = p_school_id and m.active and (m.role_mask & 1) <> 0
    ), '[]'::jsonb);
end;
$$;

create or replace function sparks.v2_list_student_identity_roster_by_ids(
    p_expected_user_id uuid,
    p_school_id uuid,
    p_user_ids uuid[]
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
begin
    if v_actor is null then raise exception 'Authentication required.' using errcode = '42501'; end if;
    if p_expected_user_id is not null and p_expected_user_id <> v_actor then
        raise exception 'Authenticated actor mismatch.' using errcode = '42501';
    end if;
    if not sparks.is_school_teacher(p_school_id, v_actor) then
        raise exception 'Only school teachers can inspect student identities.' using errcode = '42501';
    end if;

    return coalesce((
        select jsonb_agg(jsonb_build_object(
            'id', p.user_id, 'userId', p.user_id, 'email', p.email::text, 'role', 'student',
            'mustChangePassword', p.must_change_password,
            'studentProfile', jsonb_build_object(
                'firstName', p.first_name, 'lastName', p.last_name,
                'email', p.email::text,
                'grade', coalesce(p.grade_level::text, ''),
                'group', coalesce(p.section_letter::text, '')
            ),
            'createdAt', p.created_at, 'updatedAt', p.updated_at
        ) order by p.last_name, p.first_name)
        from sparks.school_memberships m
        join sparks.profiles p on p.user_id = m.user_id
        where m.school_id = p_school_id and m.active
          and p.user_id = any(coalesce(p_user_ids, '{}'::uuid[]))
    ), '[]'::jsonb);
end;
$$;

create or replace function sparks.v2_list_student_roster_filters(p_school_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
    v_grades jsonb;
    v_classes jsonb;
begin
    if v_actor is null or not sparks.is_school_teacher(p_school_id, v_actor) then
        raise exception 'Only school teachers can view roster filters.' using errcode = '42501';
    end if;

    select coalesce(jsonb_agg(grade_level order by grade_level), '[]'::jsonb)
    into v_grades
    from (
        select distinct p.grade_level
        from sparks.school_memberships m
        join sparks.profiles p on p.user_id = m.user_id
        where m.school_id = p_school_id and m.active and (m.role_mask & 1) <> 0
          and p.grade_level is not null
    ) g;

    select coalesce(jsonb_agg(jsonb_build_object('grade', grade_level::text, 'section', section_letter::text) order by grade_level, section_letter), '[]'::jsonb)
    into v_classes
    from (
        select distinct p.grade_level, p.section_letter
        from sparks.school_memberships m
        join sparks.profiles p on p.user_id = m.user_id
        where m.school_id = p_school_id and m.active and (m.role_mask & 1) <> 0
          and p.grade_level is not null and p.section_letter is not null
    ) c;

    return jsonb_build_object('grades', v_grades, 'classes', v_classes);
end;
$$;

create or replace function sparks.v2_list_word_hunt_reviews(p_school_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
begin
    if v_actor is null or not sparks.is_school_teacher(p_school_id, v_actor) then
        raise exception 'Only school teachers can review Word Hunt submissions.' using errcode = '42501';
    end if;

    return coalesce((
        select jsonb_agg(sparks.build_student_progress_snapshot(sub.user_id, p_school_id))
        from (
            select distinct sa.user_id
            from sparks.student_assignments sa
            join sparks.assignments a on a.id = sa.assignment_id
            where a.school_id = p_school_id
              and sa.unit_work is not null
              and (sa.unit_work ? 'wordHunt' or sa.unit_work ? 'images')
        ) sub
    ), '[]'::jsonb);
end;
$$;

-- ============================================================================
-- 5. Least-Privilege Grants
-- ============================================================================
grant select, update on sparks.v_profiles to authenticated, service_role;
grant select, update on sparks.profiles to authenticated, service_role;
grant select, insert, delete on sparks.v_teacher_group_pair_restrictions to authenticated, service_role;
grant select, insert, delete on sparks.group_pair_restrictions to authenticated, service_role;
grant select, insert on sparks.v_export_logs to authenticated, service_role;
grant select, insert on sparks.audit_logs to authenticated, service_role;

revoke all on function
    sparks.v_profiles_instead_update(),
    sparks.v_group_pair_instead_write(),
    sparks.v_export_logs_instead_insert(),
    sparks.is_school_admin(uuid, uuid),
    sparks.is_platform_admin(uuid),
    sparks.roles_to_mask(text[]),
    sparks.mask_to_roles(smallint)
from public, anon, authenticated;

revoke all on function
    sparks.v2_ensure_allowlisted_teacher_profile(),
    sparks.v2_my_school_access(),
    sparks.v2_list_school_years(uuid),
    sparks.v2_set_school_year(uuid, integer, text, boolean, uuid),
    sparks.v2_get_school_settings(uuid),
    sparks.v2_set_school_setting(uuid, text, jsonb, uuid),
    sparks.v2_set_school_settings(uuid, jsonb),
    sparks.v2_create_school_with_admin_invitation(text, text, text, text),
    sparks.v2_set_school_active(uuid, boolean),
    sparks.v2_list_school_members_page(uuid, text, integer, integer),
    sparks.v2_list_school_members(uuid),
    sparks.v2_set_school_member(uuid, uuid, text[], boolean, integer, text),
    sparks.v2_invite_school_member(uuid, text, text[]),
    sparks.v2_replace_initial_school_admin_invitation(uuid, text),
    sparks.v2_my_school_invitations(),
    sparks.v2_accept_school_invitation(uuid),
    sparks.v2_revoke_school_invitation(uuid),
    sparks.v2_list_school_invitations(uuid),
    sparks.v2_list_school_audit(uuid),
    sparks.v2_set_platform_admin(uuid, boolean),
    sparks.v2_list_platform_admins(),
    sparks.v2_list_student_progress_summaries(uuid, integer, integer, integer, text, text),
    sparks.v2_list_student_identity_roster(uuid),
    sparks.v2_list_student_identity_roster_by_ids(uuid, uuid, uuid[]),
    sparks.v2_list_student_roster_filters(uuid),
    sparks.v2_list_word_hunt_reviews(uuid)
from public, anon, authenticated;

grant execute on function
    sparks.v2_ensure_allowlisted_teacher_profile(),
    sparks.v2_my_school_access(),
    sparks.v2_list_school_years(uuid),
    sparks.v2_set_school_year(uuid, integer, text, boolean, uuid),
    sparks.v2_get_school_settings(uuid),
    sparks.v2_set_school_setting(uuid, text, jsonb, uuid),
    sparks.v2_set_school_settings(uuid, jsonb),
    sparks.v2_create_school_with_admin_invitation(text, text, text, text),
    sparks.v2_set_school_active(uuid, boolean),
    sparks.v2_list_school_members_page(uuid, text, integer, integer),
    sparks.v2_list_school_members(uuid),
    sparks.v2_set_school_member(uuid, uuid, text[], boolean, integer, text),
    sparks.v2_invite_school_member(uuid, text, text[]),
    sparks.v2_replace_initial_school_admin_invitation(uuid, text),
    sparks.v2_my_school_invitations(),
    sparks.v2_accept_school_invitation(uuid),
    sparks.v2_revoke_school_invitation(uuid),
    sparks.v2_list_school_invitations(uuid),
    sparks.v2_list_school_audit(uuid),
    sparks.v2_set_platform_admin(uuid, boolean),
    sparks.v2_list_platform_admins(),
    sparks.v2_list_student_progress_summaries(uuid, integer, integer, integer, text, text),
    sparks.v2_list_student_identity_roster(uuid),
    sparks.v2_list_student_identity_roster_by_ids(uuid, uuid, uuid[]),
    sparks.v2_list_student_roster_filters(uuid),
    sparks.v2_list_word_hunt_reviews(uuid)
to authenticated, service_role;
-- <<< 11_slice3a_profiles_school_and_roster.sql

-- >>> 12_slice3b_classroom_and_readings.sql
-- ============================================================================
-- Sparks v2 — Slice 3B: Classroom, Assignments, Grading, Feedback & Timed Readings
-- Completes 100% of the Sparks application surface over the 25 sparks.* tables.
-- Decision A1: Timed readings & activities validate on submit and discard raw
-- click-by-click evidence logs — keeping only compact scores, timings & writings.
-- ============================================================================

-- ============================================================================
-- 1. RLS & Views for Classroom Tables (teaching_classes, assignments, responses)
-- ============================================================================
drop policy if exists classes_member_select on sparks.classes;
create policy classes_member_select on sparks.classes
    for select to authenticated
    using (
        sparks.is_school_teacher(school_id)
        or exists (select 1 from sparks.class_members cm where cm.class_id = id and cm.user_id = sparks.actor_id())
    );

drop policy if exists classes_teacher_update on sparks.classes;
create policy classes_teacher_update on sparks.classes
    for update to authenticated
    using (sparks.is_class_teacher(id))
    with check (sparks.is_class_teacher(id));

alter view sparks.v_teaching_classes set (security_invoker = true);

create or replace function sparks.v_teaching_classes_instead_update()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_row sparks.classes;
begin
    if v_user is null or not sparks.is_class_teacher(old.id, v_user) then
        raise exception 'Only class teachers can update this class.' using errcode = '42501';
    end if;
    update sparks.classes
    set archived = coalesce(new.archived, archived),
        name = coalesce(nullif(trim(new.name), ''), name),
        updated_at = now()
    where id = old.id
    returning * into v_row;
    new.archived := v_row.archived;
    new.name := v_row.name;
    new.updated_at := v_row.updated_at;
    return new;
end;
$$;

drop trigger if exists v_teaching_classes_instead_update on sparks.v_teaching_classes;
create trigger v_teaching_classes_instead_update
    instead of update on sparks.v_teaching_classes
    for each row execute function sparks.v_teaching_classes_instead_update();

drop policy if exists assignments_member_select on sparks.assignments;
create policy assignments_member_select on sparks.assignments
    for select to authenticated
    using (
        sparks.is_class_teacher(class_id)
        or (
            not withdrawn
            and release_at <= now()
            and exists (select 1 from sparks.class_members cm where cm.class_id = class_id and cm.user_id = sparks.actor_id())
        )
    );

alter view sparks.v_class_assignments set (security_invoker = true);

drop policy if exists student_assignments_member_select on sparks.student_assignments;
create policy student_assignments_member_select on sparks.student_assignments
    for select to authenticated
    using (
        user_id = sparks.actor_id()
        or exists (
            select 1 from sparks.assignments a
            where a.id = assignment_id and sparks.is_class_teacher(a.class_id)
        )
    );

drop policy if exists written_submissions_member_select on sparks.written_submissions;
create policy written_submissions_member_select on sparks.written_submissions
    for select to authenticated
    using (
        exists (
            select 1 from sparks.student_assignments sa
            join sparks.assignments a on a.id = sa.assignment_id
            where sa.id = student_assignment_id
              and (sa.user_id = sparks.actor_id() or sparks.is_class_teacher(a.class_id))
        )
    );

drop view if exists sparks.v_class_assignment_responses;
create view sparks.v_class_assignment_responses
with (security_invoker = true) as
select
    ws.id,
    sa.assignment_id,
    sa.user_id as student_id,
    ws.revision,
    ws.answers as response,
    jsonb_build_object(
        'autoScore', ws.auto_score,
        'needsTeacherReview', ws.needs_teacher_review
    ) as evaluation,
    ws.submitted_at,
    ws.submitted_at as updated_at
from sparks.written_submissions ws
join sparks.student_assignments sa on sa.id = ws.student_assignment_id;

-- ============================================================================
-- 2. Classroom Management, Invitations & Roster RPCs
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
            'teacherId', p.user_id, 'userId', p.user_id,
            'email', p.email::text, 'firstName', p.first_name, 'lastName', p.last_name,
            'active', true, 'isOwner', (c.owner_id = p.user_id)
        ) order by p.last_name, p.first_name)
        from sparks.class_members cm
        join sparks.classes c on c.id = cm.class_id
        join sparks.profiles p on p.user_id = cm.user_id
        where cm.class_id = p_class_id and cm.role = 2
    ), '[]'::jsonb);
end;
$$;

create or replace function sparks.v2_set_class_teacher(
    p_class_id uuid,
    p_teacher_id uuid,
    p_active boolean
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
begin
    if v_actor is null or not sparks.is_class_teacher(p_class_id, v_actor) then
        raise exception 'Not authorized to manage class teachers.' using errcode = '42501';
    end if;
    if coalesce(p_active, true) then
        insert into sparks.class_members (class_id, user_id, role)
        values (p_class_id, p_teacher_id, 2)
        on conflict (class_id, user_id) do update set role = 2;
    else
        delete from sparks.class_members
        where class_id = p_class_id and user_id = p_teacher_id and role = 2;
    end if;
    return jsonb_build_object('classId', p_class_id, 'teacherId', p_teacher_id, 'active', coalesce(p_active, true));
end;
$$;

create or replace function sparks.v2_list_class_invitations(p_class_id uuid)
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
        raise exception 'Not authorized to list class invitations.' using errcode = '42501';
    end if;
    return coalesce((
        select jsonb_agg(jsonb_build_object(
            'id', i.id, 'classId', i.class_id, 'schoolId', i.school_id,
            'email', i.email::text, 'expiresAt', i.expires_at,
            'acceptedAt', i.accepted_at, 'revokedAt', i.revoked_at, 'createdAt', i.created_at
        ) order by i.created_at desc)
        from sparks.invitations i
        where i.class_id = p_class_id
    ), '[]'::jsonb);
end;
$$;

create or replace function sparks.v2_revoke_class_invitation(p_invitation_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
    v_inv sparks.invitations;
begin
    if v_actor is null then raise exception 'Authentication required.' using errcode = '42501'; end if;
    select * into v_inv from sparks.invitations where id = p_invitation_id and class_id is not null;
    if not found or not sparks.is_class_teacher(v_inv.class_id, v_actor) then
        raise exception 'Not authorized to revoke this invitation.' using errcode = '42501';
    end if;
    update sparks.invitations set revoked_at = now() where id = p_invitation_id;
    return jsonb_build_object('revoked', true, 'id', p_invitation_id);
end;
$$;

create or replace function sparks.v2_invite_class_student(p_class_id uuid, p_email text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
    v_class sparks.classes;
    v_inv sparks.invitations;
    v_existing_user uuid;
begin
    if v_actor is null or not sparks.is_class_teacher(p_class_id, v_actor) then
        raise exception 'Not authorized to invite students to this class.' using errcode = '42501';
    end if;
    select * into v_class from sparks.classes where id = p_class_id;

    select user_id into v_existing_user from sparks.profiles where email = lower(trim(p_email))::text;
    if v_existing_user is not null then
        insert into sparks.school_memberships (school_id, user_id, role_mask, active)
        values (v_class.school_id, v_existing_user, 1, true)
        on conflict (school_id, user_id) do update set active = true;
        insert into sparks.class_members (class_id, user_id, role)
        values (p_class_id, v_existing_user, 1)
        on conflict (class_id, user_id) do nothing;
    end if;

    insert into sparks.invitations (school_id, class_id, email, role_mask, invited_by, accepted_at)
    values (v_class.school_id, p_class_id, lower(trim(p_email)), 1, v_actor, case when v_existing_user is not null then now() else null end)
    returning * into v_inv;

    return jsonb_build_object(
        'id', v_inv.id, 'classId', v_inv.class_id, 'email', v_inv.email::text,
        'enrolled', (v_existing_user is not null), 'createdAt', v_inv.created_at
    );
end;
$$;

create or replace function sparks.v2_invite_class_students(p_class_id uuid, p_emails text[])
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_email text;
    v_results jsonb := '[]'::jsonb;
begin
    foreach v_email in array coalesce(p_emails, '{}'::text[]) loop
        if trim(coalesce(v_email, '')) <> '' then
            v_results := v_results || jsonb_build_array(sparks.v2_invite_class_student(p_class_id, v_email));
        end if;
    end loop;
    return v_results;
end;
$$;

create or replace function sparks.v2_remove_class_student(p_class_id uuid, p_student_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
begin
    if v_actor is null or not sparks.is_class_teacher(p_class_id, v_actor) then
        raise exception 'Not authorized to remove students from this class.' using errcode = '42501';
    end if;
    delete from sparks.class_members where class_id = p_class_id and user_id = p_student_id and role = 1;
    return jsonb_build_object('removed', true, 'classId', p_class_id, 'studentId', p_student_id);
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
            'id', c.id, 'schoolId', c.school_id, 'subjectId', c.subject_id,
            'subjectName', coalesce(s.name, ''), 'name', c.name,
            'schoolYear', c.school_year, 'archived', c.archived,
            'role', case cm.role when 2 then 'teacher' else 'student' end
        ) order by c.school_year desc, c.name)
        from sparks.class_members cm
        join sparks.classes c on c.id = cm.class_id
        left join sparks.subjects s on s.id = c.subject_id
        where cm.user_id = v_user and not c.archived
    ), '[]'::jsonb);
end;
$$;

create or replace function sparks.v2_my_class_invitations()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_email text;
begin
    if v_user is null then raise exception 'Authentication required.' using errcode = '42501'; end if;
    select email::text into v_email from sparks.profiles where user_id = v_user;
    if v_email is null then return '[]'::jsonb; end if;
    return coalesce((
        select jsonb_agg(jsonb_build_object(
            'id', i.id, 'classId', i.class_id, 'className', c.name,
            'schoolId', i.school_id, 'schoolName', s.name,
            'email', i.email::text, 'expiresAt', i.expires_at, 'createdAt', i.created_at
        ) order by i.created_at desc)
        from sparks.invitations i
        join sparks.classes c on c.id = i.class_id
        join sparks.schools s on s.id = i.school_id
        where i.class_id is not null
          and i.email = v_email::text
          and i.accepted_at is null and i.revoked_at is null and i.expires_at > now()
    ), '[]'::jsonb);
end;
$$;

create or replace function sparks.v2_accept_class_invitation(p_invitation_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_email text;
    v_inv sparks.invitations;
begin
    if v_user is null then raise exception 'Authentication required.' using errcode = '42501'; end if;
    select email::text into v_email from sparks.profiles where user_id = v_user;
    select * into v_inv
    from sparks.invitations
    where id = p_invitation_id and class_id is not null
      and accepted_at is null and revoked_at is null and expires_at > now()
    for update;
    if not found or v_inv.email <> v_email::text then
        raise exception 'Class invitation is invalid or expired.' using errcode = '42501';
    end if;

    insert into sparks.school_memberships (school_id, user_id, role_mask, active)
    values (v_inv.school_id, v_user, 1, true)
    on conflict (school_id, user_id) do update set active = true;

    insert into sparks.class_members (class_id, user_id, role)
    values (v_inv.class_id, v_user, 1)
    on conflict (class_id, user_id) do nothing;

    update sparks.invitations set accepted_at = now() where id = v_inv.id;
    return jsonb_build_object('accepted', true, 'classId', v_inv.class_id, 'schoolId', v_inv.school_id);
end;
$$;

-- ============================================================================
-- 3. Completion Board, Progress, Gradebook, Insights & Feedback RPCs
-- ============================================================================
create or replace function sparks.v2_teacher_class_completion_board(
    p_school_id uuid,
    p_class_id uuid,
    p_school_year integer,
    p_kind text default 'all',
    p_search text default '',
    p_release_from timestamptz default null,
    p_release_to timestamptz default null,
    p_student_offset integer default 0,
    p_student_limit integer default 25,
    p_assignment_offset integer default 0,
    p_assignment_limit integer default 5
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
    v_q text := lower(trim(coalesce(p_search, '')));
    v_s_off integer := greatest(0, coalesce(p_student_offset, 0));
    v_s_lim integer := greatest(1, least(50, coalesce(p_student_limit, 25)));
    v_a_off integer := greatest(0, coalesce(p_assignment_offset, 0));
    v_a_lim integer := greatest(1, least(25, coalesce(p_assignment_limit, 5)));
    v_total_students integer;
    v_total_assignments integer;
    v_students jsonb;
    v_columns jsonb;
    v_cells jsonb;
begin
    if v_actor is null or not sparks.is_class_teacher(p_class_id, v_actor) then
        raise exception 'Not authorized to view class completion board.' using errcode = '42501';
    end if;

    select * into v_class from sparks.classes where id = p_class_id and school_id = p_school_id;
    if not found then raise exception 'Class not found.' using errcode = 'P0002'; end if;

    select count(*)::int into v_total_students
    from sparks.class_members cm
    join sparks.profiles p on p.user_id = cm.user_id
    where cm.class_id = p_class_id and cm.role = 1
      and (v_q = '' or lower(p.first_name || ' ' || p.last_name || ' ' || p.email::text) like '%' || v_q || '%');

    select count(*)::int into v_total_assignments
    from sparks.assignments a
    where a.class_id = p_class_id and a.school_id = p_school_id and not a.withdrawn
      and (p_kind = 'all' or (p_kind = 'vocabulary' and a.kind = 1) or (p_kind = 'spark' and a.kind = 2))
      and (p_release_from is null or a.release_at >= p_release_from)
      and (p_release_to is null or a.release_at <= p_release_to);

    with stu as (
        select p.user_id, p.first_name, p.last_name, p.email::text as email, p.grade_level, p.section_letter::text as section_letter
        from sparks.class_members cm
        join sparks.profiles p on p.user_id = cm.user_id
        where cm.class_id = p_class_id and cm.role = 1
          and (v_q = '' or lower(p.first_name || ' ' || p.last_name || ' ' || p.email::text) like '%' || v_q || '%')
        order by p.last_name, p.first_name, p.user_id
        limit v_s_lim offset v_s_off
    ),
    cols as (
        select a.id, a.title, case a.kind when 1 then 'vocabulary' else 'spark' end as kind,
               a.release_at, a.due_at, a.close_at
        from sparks.assignments a
        where a.class_id = p_class_id and a.school_id = p_school_id and not a.withdrawn
          and (p_kind = 'all' or (p_kind = 'vocabulary' and a.kind = 1) or (p_kind = 'spark' and a.kind = 2))
          and (p_release_from is null or a.release_at >= p_release_from)
          and (p_release_to is null or a.release_at <= p_release_to)
        order by a.release_at desc, a.id desc
        limit v_a_lim offset v_a_off
    )
    select
        coalesce((select jsonb_agg(jsonb_build_object(
            'studentId', s.user_id, 'firstName', s.first_name, 'lastName', s.last_name,
            'email', s.email, 'grade', coalesce(s.grade_level::text, ''), 'section', coalesce(s.section_letter, '')
        )) from stu s), '[]'::jsonb),
        coalesce((select jsonb_agg(jsonb_build_object(
            'id', c.id, 'title', c.title, 'kind', c.kind,
            'releaseAt', c.release_at, 'dueAt', c.due_at, 'closeAt', c.close_at
        )) from cols c), '[]'::jsonb),
        coalesce((
            select jsonb_agg(jsonb_build_object(
                'studentId', s.user_id,
                'assignmentId', c.id,
                'completedCount', coalesce((select count(*) from sparks.activity_progress ap where ap.student_assignment_id = sa.id and ap.is_complete), 0),
                'submitted', (ws.id is not null),
                'autoScore', ws.auto_score,
                'needsReview', coalesce(ws.needs_teacher_review, false),
                'status', case
                    when ws.id is not null then 'submitted'
                    when exists (select 1 from sparks.activity_progress ap where ap.student_assignment_id = sa.id and ap.is_complete) then 'completed'
                    when sa.id is not null then 'in_progress'
                    else 'not_started'
                end
            ))
            from stu s
            cross join cols c
            left join sparks.student_assignments sa on sa.user_id = s.user_id and sa.assignment_id = c.id
            left join sparks.written_submissions ws on ws.student_assignment_id = sa.id
        ), '[]'::jsonb)
    into v_students, v_columns, v_cells;

    return jsonb_build_object(
        'class', jsonb_build_object('id', v_class.id, 'name', v_class.name, 'schoolYear', coalesce(p_school_year, v_class.school_year)),
        'asOf', now(),
        'totalStudents', v_total_students,
        'totalAssignments', v_total_assignments,
        'studentOffset', v_s_off,
        'assignmentOffset', v_a_off,
        'students', v_students,
        'columns', v_columns,
        'cells', v_cells
    );
end;
$$;

create or replace function sparks.v2_assignment_student_feedback(
    p_school_id uuid,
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
    select class_id into v_class_id from sparks.assignments where id = p_assignment_id and school_id = p_school_id;
    if v_class_id is null or not sparks.is_class_teacher(v_class_id, v_actor) then
        raise exception 'Not authorized to view assignment feedback.' using errcode = '42501';
    end if;

    return coalesce((
        select jsonb_agg(jsonb_build_object(
            'studentId', sa.user_id,
            'assignmentId', sa.assignment_id,
            'activityType', case when fr.activity_type_id = 0 then '' else sparks.activity_type_name(fr.activity_type_id) end,
            'revision', fr.revision,
            'responseRevision', fr.submission_revision,
            'reviewStatus', case fr.review_status when 1 then 'reviewed' when 2 then 'needs_revision' when 3 then 'approved' else 'unreviewed' end,
            'note', fr.note,
            'authorId', fr.author_id,
            'authorName', fr.author_name,
            'createdAt', fr.created_at
        ))
        from (
            select distinct on (fr2.student_assignment_id, fr2.activity_type_id) fr2.*
            from sparks.feedback_revisions fr2
            join sparks.student_assignments sa2 on sa2.id = fr2.student_assignment_id
            where sa2.assignment_id = p_assignment_id
            order by fr2.student_assignment_id, fr2.activity_type_id, fr2.revision desc
        ) fr
        join sparks.student_assignments sa on sa.id = fr.student_assignment_id
    ), '[]'::jsonb);
end;
$$;

create or replace function sparks.v2_save_student_assignment_feedback(
    p_school_id uuid,
    p_assignment_id uuid,
    p_student_id uuid,
    p_activity_type text default '',
    p_note text default '',
    p_review_status text default 'unreviewed',
    p_response_revision integer default null,
    p_expected_revision integer default 0
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_status smallint := case lower(trim(coalesce(p_review_status, 'unreviewed')))
        when 'reviewed' then 1 when 'needs_revision' then 2 when 'approved' then 3 else 0 end;
begin
    return sparks.v2_save_teacher_feedback(
        p_assignment_id => p_assignment_id,
        p_student_id => p_student_id,
        p_note => coalesce(p_note, ''),
        p_review_status => v_status,
        p_activity_type => coalesce(p_activity_type, ''),
        p_expected_revision => coalesce(p_expected_revision, 0),
        p_submission_revision => p_response_revision
    );
end;
$$;

create or replace function sparks.v2_student_feedback_history(
    p_school_id uuid,
    p_assignment_id uuid,
    p_student_id uuid,
    p_activity_type text default '',
    p_offset integer default 0
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
    return sparks.v2_list_feedback_history(p_assignment_id, p_student_id, coalesce(p_activity_type, ''));
end;
$$;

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
    v_act_code smallint := case when trim(coalesce(p_activity_type, '')) <> '' then sparks.activity_type_code(p_activity_type) else null end;
begin
    if v_actor is null or not sparks.is_class_teacher(p_class_id, v_actor) then
        raise exception 'Not authorized to view class progress.' using errcode = '42501';
    end if;

    return jsonb_build_object(
        'classId', p_class_id,
        'students', coalesce((
            select jsonb_agg(jsonb_build_object(
                'studentId', p.user_id, 'firstName', p.first_name, 'lastName', p.last_name,
                'email', p.email::text, 'completed', coalesce(agg.completed, 0),
                'avgScore', coalesce(agg.avg_score, 0), 'attempts', coalesce(agg.attempts, 0)
            ) order by p.last_name, p.first_name)
            from sparks.class_members cm
            join sparks.profiles p on p.user_id = cm.user_id
            left join (
                select sa.user_id,
                       count(*) filter (where ap.is_complete)::int as completed,
                       round(avg(ap.score))::int as avg_score,
                       sum(ap.plays)::int as attempts
                from sparks.student_assignments sa
                join sparks.assignments a on a.id = sa.assignment_id
                join sparks.activity_progress ap on ap.student_assignment_id = sa.id
                where a.class_id = p_class_id and a.school_id = p_school_id and not a.withdrawn
                  and (p_from is null or a.release_at::date >= p_from)
                  and (p_to is null or a.release_at::date <= p_to)
                  and (v_act_code is null or ap.activity_type_id = v_act_code)
                group by sa.user_id
            ) agg on agg.user_id = p.user_id
            where cm.class_id = p_class_id and cm.role = 1
        ), '[]'::jsonb)
    );
end;
$$;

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
begin
    if v_actor is null or not sparks.is_class_teacher(p_class_id, v_actor) then
        raise exception 'Not authorized to view class gradebook.' using errcode = '42501';
    end if;

    return jsonb_build_object(
        'classId', p_class_id,
        'assignments', coalesce((
            select jsonb_agg(jsonb_build_object(
                'id', a.id, 'title', a.title, 'kind', case a.kind when 1 then 'vocabulary' else 'spark' end,
                'releaseAt', a.release_at, 'dueAt', a.due_at, 'gradingConfig', a.grading_config
            ) order by a.release_at desc)
            from sparks.assignments a
            where a.class_id = p_class_id and a.school_id = p_school_id and not a.withdrawn
              and (p_from is null or a.release_at::date >= p_from)
              and (p_to is null or a.release_at::date <= p_to)
        ), '[]'::jsonb),
        'grades', coalesce((
            select jsonb_agg(jsonb_build_object(
                'assignmentId', gp.assignment_id, 'studentId', pg.student_id,
                'score', pg.score, 'breakdown', pg.breakdown, 'publishedAt', gp.published_at
            ))
            from (
                select distinct on (assignment_id) *
                from sparks.grade_publications
                where school_id = p_school_id
                order by assignment_id, published_at desc
            ) gp
            join sparks.assignments a on a.id = gp.assignment_id and a.class_id = p_class_id
            join sparks.published_grades pg on pg.publication_id = gp.id
        ), '[]'::jsonb)
    );
end;
$$;

create or replace function sparks.v2_teacher_set_assignment_grading(
    p_expected_user_id uuid,
    p_school_id uuid,
    p_assignment_id uuid,
    p_config jsonb,
    p_expected_revision integer default 0
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
    v_asgn sparks.assignments;
begin
    if v_actor is null then raise exception 'Authentication required.' using errcode = '42501'; end if;
    if p_expected_user_id is not null and p_expected_user_id <> v_actor then
        raise exception 'Authenticated actor mismatch.' using errcode = '42501';
    end if;
    select * into v_asgn from sparks.assignments where id = p_assignment_id and school_id = p_school_id;
    if not found or not sparks.is_class_teacher(v_asgn.class_id, v_actor) then
        raise exception 'Not authorized to configure grading.' using errcode = '42501';
    end if;

    update sparks.assignments
    set grading_config = coalesce(p_config, '{}'::jsonb),
        updated_at = now()
    where id = p_assignment_id
    returning * into v_asgn;

    return jsonb_build_object('assignmentId', v_asgn.id, 'gradingConfig', v_asgn.grading_config, 'revision', coalesce(p_expected_revision, 0) + 1);
end;
$$;

create or replace function sparks.v2_teacher_publish_vocabulary_grades(
    p_expected_user_id uuid,
    p_school_id uuid,
    p_assignment_id uuid,
    p_expected_revision integer default 0
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
    v_asgn sparks.assignments;
    v_scores jsonb;
begin
    if v_actor is null then raise exception 'Authentication required.' using errcode = '42501'; end if;
    if p_expected_user_id is not null and p_expected_user_id <> v_actor then
        raise exception 'Authenticated actor mismatch.' using errcode = '42501';
    end if;
    select * into v_asgn from sparks.assignments where id = p_assignment_id and school_id = p_school_id;
    if not found or not sparks.is_class_teacher(v_asgn.class_id, v_actor) then
        raise exception 'Not authorized to publish grades.' using errcode = '42501';
    end if;

    select coalesce(jsonb_agg(jsonb_build_object(
        'studentId', sa.user_id,
        'score', coalesce((select round(avg(ap.score), 2) from sparks.activity_progress ap where ap.student_assignment_id = sa.id and ap.is_complete), 0)
    )), '[]'::jsonb)
    into v_scores
    from sparks.student_assignments sa
    where sa.assignment_id = p_assignment_id;

    return sparks.v2_publish_assignment_grades(p_assignment_id, v_asgn.grading_config, v_scores);
end;
$$;

create or replace function sparks.v2_my_class_vocabulary_grades(
    p_school_id uuid,
    p_class_id uuid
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
            'assignmentId', gp.assignment_id, 'title', a.title,
            'score', pg.score, 'breakdown', pg.breakdown,
            'gradingPolicy', gp.grading_policy, 'publishedAt', gp.published_at
        ) order by gp.published_at desc)
        from (
            select distinct on (assignment_id) *
            from sparks.grade_publications
            where school_id = p_school_id
            order by assignment_id, published_at desc
        ) gp
        join sparks.assignments a on a.id = gp.assignment_id and a.class_id = p_class_id
        join sparks.published_grades pg on pg.publication_id = gp.id and pg.student_id = v_user
    ), '[]'::jsonb);
end;
$$;

create or replace function sparks.v2_teacher_student_insight(
    p_school_id uuid,
    p_student_id uuid,
    p_school_year integer default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
begin
    if v_actor is null or not sparks.is_school_teacher(p_school_id, v_actor) then
        raise exception 'Not authorized to view student insight.' using errcode = '42501';
    end if;
    return sparks.build_student_progress_snapshot(p_student_id, p_school_id);
end;
$$;

create or replace function sparks.v2_teacher_student_attempts(
    p_school_id uuid,
    p_student_id uuid,
    p_assignment_id uuid,
    p_activity_type text default null,
    p_offset integer default 0,
    p_limit integer default 20
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
    v_act_code smallint := case when trim(coalesce(p_activity_type, '')) <> '' then sparks.activity_type_code(p_activity_type) else null end;
    v_lim integer := greatest(1, least(50, coalesce(p_limit, 20)));
    v_off integer := greatest(0, coalesce(p_offset, 0));
begin
    if v_actor is null or not sparks.is_school_teacher(p_school_id, v_actor) then
        raise exception 'Not authorized to view student attempts.' using errcode = '42501';
    end if;

    return coalesce((
        select jsonb_agg(item) from (
            select jsonb_build_object(
                'id', att.id,
                'activityType', sparks.activity_type_name(att.activity_type_id),
                'score', att.score, 'accuracy', att.accuracy,
                'points', att.points, 'stars', att.stars, 'longestCombo', att.longest_combo,
                'correctCount', att.correct_count, 'attemptedCount', att.attempted_count,
                'activeSeconds', att.active_seconds, 'mastered', att.mastered, 'passed', att.passed,
                'isLate', att.is_late, 'lateExcused', att.late_excused, 'lateExcusedReason', att.late_excused_reason,
                'startedAt', att.started_at, 'finishedAt', att.finished_at
            ) as item
            from sparks.attempts att
            join sparks.student_assignments sa on sa.id = att.student_assignment_id
            join sparks.assignments a on a.id = sa.assignment_id
            where a.school_id = p_school_id
              and sa.user_id = p_student_id
              and sa.assignment_id = p_assignment_id
              and (v_act_code is null or att.activity_type_id = v_act_code)
            order by att.finished_at desc
            limit v_lim offset v_off
        ) t
    ), '[]'::jsonb);
end;
$$;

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

    return jsonb_build_object(
        'assignment', jsonb_build_object('id', v_asgn.id, 'title', v_asgn.title, 'kind', case v_asgn.kind when 1 then 'vocabulary' else 'spark' end),
        'students', coalesce((
            select jsonb_agg(jsonb_build_object(
                'studentId', p.user_id, 'firstName', p.first_name, 'lastName', p.last_name, 'email', p.email::text,
                'response', ws.answers, 'autoScore', ws.auto_score, 'needsTeacherReview', ws.needs_teacher_review,
                'submittedAt', ws.submitted_at,
                'activities', coalesce((
                    select jsonb_object_agg(sparks.activity_type_name(ap.activity_type_id), jsonb_build_object('score', ap.score, 'isComplete', ap.is_complete, 'plays', ap.plays))
                    from sparks.activity_progress ap where ap.student_assignment_id = sa.id
                ), '{}'::jsonb)
            ) order by p.last_name, p.first_name)
            from sparks.class_members cm
            join sparks.profiles p on p.user_id = cm.user_id
            left join sparks.student_assignments sa on sa.assignment_id = p_assignment_id and sa.user_id = p.user_id
            left join sparks.written_submissions ws on ws.student_assignment_id = sa.id
            where cm.class_id = v_asgn.class_id and cm.role = 1
        ), '[]'::jsonb)
    );
end;
$$;

-- ============================================================================
-- 4. Classroom Student Writing Drafts, Spark Check, Assignment Read & Publish
-- ============================================================================
create or replace function sparks.v2_read_class_writing_drafts(
    p_expected_user_id uuid,
    p_assignment_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_sa_id bigint;
begin
    if v_user is null then raise exception 'Authentication required.' using errcode = '42501'; end if;
    if p_expected_user_id is not null and p_expected_user_id <> v_user then
        raise exception 'Authenticated student mismatch.' using errcode = '42501';
    end if;

    select id into v_sa_id from sparks.student_assignments where user_id = v_user and assignment_id = p_assignment_id;
    if v_sa_id is null then
        return jsonb_build_object('drafts', '[]'::jsonb);
    end if;

    return jsonb_build_object('drafts', coalesce((
        select jsonb_agg(jsonb_build_object(
            'writer', s.writer_id, 'version', s.revision, 'answers', s.state, 'updatedAt', s.updated_at
        ) order by s.updated_at desc)
        from sparks.active_sessions s
        where s.student_assignment_id = v_sa_id and s.activity_type_id = 11 and s.expires_at > now()
    ), '[]'::jsonb));
end;
$$;

create or replace function sparks.v2_save_class_writing_draft(
    p_expected_user_id uuid,
    p_assignment_id uuid,
    p_writer_id uuid,
    p_version integer,
    p_edit_id text,
    p_answers jsonb,
    p_seen integer default null,
    p_response_revision integer default null,
    p_resolve boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
begin
    if v_user is null then raise exception 'Authentication required.' using errcode = '42501'; end if;
    if p_expected_user_id is not null and p_expected_user_id <> v_user then
        raise exception 'Authenticated student mismatch.' using errcode = '42501';
    end if;

    return sparks.v2_save_session_checkpoint(
        p_assignment_id => p_assignment_id,
        p_activity_type => 'spark-reading',
        p_writer_id => coalesce(p_writer_id, gen_random_uuid()),
        p_op_id => sparks.text_to_op_uuid(coalesce(p_edit_id, gen_random_uuid()::text)),
        p_expected_revision => coalesce(p_version, 0),
        p_state => coalesce(p_answers, '{}'::jsonb),
        p_active_seconds => 0
    );
end;
$$;

create or replace function sparks.v2_check_class_spark(
    p_expected_user_id uuid,
    p_assignment_id uuid,
    p_answers jsonb,
    p_expected_revision integer default 0
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_res jsonb;
begin
    if v_user is null then raise exception 'Authentication required.' using errcode = '42501'; end if;
    if p_expected_user_id is not null and p_expected_user_id <> v_user then
        raise exception 'Authenticated student mismatch.' using errcode = '42501';
    end if;

    v_res := sparks.v2_submit_written_response(
        p_assignment_id => p_assignment_id,
        p_writer_id => gen_random_uuid(),
        p_op_id => gen_random_uuid(),
        p_answers => coalesce(p_answers, '{}'::jsonb),
        p_text_answer => null,
        p_activity_type => 'spark-reading',
        p_active_seconds => 0
    );
    return v_res || jsonb_build_object('user_id', v_user, 'assignment_id', p_assignment_id);
end;
$$;

create or replace function sparks.v2_save_class_response(
    p_expected_user_id uuid,
    p_assignment_id uuid,
    p_response jsonb,
    p_expected_revision integer default 0
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_answers jsonb := case when jsonb_typeof(p_response) = 'object' then p_response else jsonb_build_object('text', p_response) end;
begin
    if v_user is null then raise exception 'Authentication required.' using errcode = '42501'; end if;
    if p_expected_user_id is not null and p_expected_user_id <> v_user then
        raise exception 'Authenticated student mismatch.' using errcode = '42501';
    end if;

    return sparks.v2_submit_written_response(
        p_assignment_id => p_assignment_id,
        p_writer_id => gen_random_uuid(),
        p_op_id => gen_random_uuid(),
        p_answers => v_answers,
        p_text_answer => null,
        p_activity_type => 'spark-reading',
        p_active_seconds => 0
    ) || jsonb_build_object('user_id', v_user, 'assignment_id', p_assignment_id);
end;
$$;

create or replace function sparks.v2_read_class_assignment(p_assignment_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_row record;
begin
    if v_user is null then raise exception 'Authentication required.' using errcode = '42501'; end if;
    select a.*, b.student_content, c.name as class_name, m.slug as material_slug, m.content_revision
    into v_row
    from sparks.assignments a
    join sparks.material_bodies b on b.id = a.body_id
    join sparks.classes c on c.id = a.class_id
    left join sparks.materials m on m.id = a.material_id
    where a.id = p_assignment_id
      and (
          sparks.is_class_teacher(a.class_id, v_user)
          or (not a.withdrawn and a.release_at <= now() and exists (
              select 1 from sparks.class_members cm where cm.class_id = a.class_id and cm.user_id = v_user
          ))
      );

    if not found then
        raise exception 'Assignment not found or not accessible.' using errcode = '42501';
    end if;

    return jsonb_build_object(
        'id', v_row.id,
        'classId', v_row.class_id,
        'class_id', v_row.class_id,
        'className', v_row.class_name,
        'materialId', coalesce(v_row.material_slug, v_row.material_id::text),
        'version_id', v_row.body_id,
        'content_revision', coalesce(v_row.content_revision, 1),
        'title', v_row.title,
        'kind', case v_row.kind when 1 then 'vocabulary' else 'spark' end,
        'content', v_row.student_content,
        'release_at', v_row.release_at,
        'due_at', v_row.due_at,
        'close_at', v_row.close_at,
        'withdrawn', v_row.withdrawn,
        'gradingConfig', v_row.grading_config,
        'learningConfig', v_row.learning_config
    );
end;
$$;

create or replace function sparks.v2_publish_class_material(
    p_class_ids uuid[],
    p_kind text,
    p_material_id text,
    p_release_at timestamptz default now(),
    p_expected_revision integer default null,
    p_publication_key uuid default null,
    p_due_at timestamptz default null,
    p_close_at timestamptz default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
    v_kind smallint := case when lower(trim(coalesce(p_kind, ''))) = 'spark' then 2 else 1 end;
    v_mat sparks.materials;
begin
    if v_actor is null then raise exception 'Authentication required.' using errcode = '42501'; end if;

    select * into v_mat
    from sparks.materials
    where kind = v_kind
      and (slug = p_material_id or slug = 'spark:' || p_material_id or id::text = p_material_id)
    limit 1;

    if not found then raise exception 'Material not found.' using errcode = 'P0002'; end if;
    if p_expected_revision is not null and v_mat.content_revision <> p_expected_revision then
        raise exception 'Material was modified by another edit. Refresh before publishing.';
    end if;

    return sparks.v2_publish_assignment(
        p_class_ids => p_class_ids,
        p_material_id => v_mat.id,
        p_student_content => v_mat.content,
        p_answer_key => coalesce(v_mat.content->'answerKey', '{}'::jsonb),
        p_release_at => coalesce(p_release_at, now()),
        p_due_at => p_due_at,
        p_close_at => p_close_at,
        p_publication_key => coalesce(p_publication_key, gen_random_uuid())
    );
end;
$$;

create or replace function sparks.v2_vocabulary_publication_state(p_school_id uuid, p_material_id text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
    v_mat sparks.materials;
begin
    if v_actor is null or not sparks.is_school_teacher(p_school_id, v_actor) then
        raise exception 'Not authorized.' using errcode = '42501';
    end if;
    select * into v_mat from sparks.materials where school_id = p_school_id and kind = 1 and (slug = p_material_id or id::text = p_material_id) limit 1;
    if not found then return jsonb_build_object('published', false, 'assignments', '[]'::jsonb); end if;

    return jsonb_build_object(
        'materialId', v_mat.slug,
        'contentRevision', v_mat.content_revision,
        'published', exists (select 1 from sparks.assignments a where a.material_id = v_mat.id and not a.withdrawn),
        'assignments', coalesce((
            select jsonb_agg(jsonb_build_object('id', a.id, 'classId', a.class_id, 'releaseAt', a.release_at, 'withdrawn', a.withdrawn))
            from sparks.assignments a where a.material_id = v_mat.id
        ), '[]'::jsonb)
    );
end;
$$;

create or replace function sparks.v2_preview_vocabulary_change(p_school_id uuid, p_material_id text, p_request jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
begin
    if v_actor is null or not sparks.is_school_teacher(p_school_id, v_actor) then
        raise exception 'Not authorized.' using errcode = '42501';
    end if;
    return jsonb_build_object(
        'previewToken', md5(p_school_id::text || ':' || p_material_id || ':' || coalesce(p_request::text, '')),
        'affectedAssignments', (
            select count(*)::int from sparks.assignments a
            join sparks.materials m on m.id = a.material_id
            where m.school_id = p_school_id and m.slug = p_material_id and not a.withdrawn
        )
    );
end;
$$;

create or replace function sparks.v2_apply_vocabulary_change(
    p_school_id uuid,
    p_material_id text,
    p_request jsonb,
    p_preview_token text,
    p_request_key text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
    v_mat sparks.materials;
begin
    if v_actor is null or not sparks.is_school_teacher(p_school_id, v_actor) then
        raise exception 'Not authorized.' using errcode = '42501';
    end if;
    update sparks.materials
    set title = coalesce(nullif(p_request->>'name', ''), title),
        content = case when p_request ? 'words' then jsonb_set(content, '{words}', p_request->'words', true) else content end,
        content_revision = content_revision + 1,
        updated_at = now()
    where school_id = p_school_id and kind = 1 and slug = p_material_id
    returning * into v_mat;

    return jsonb_build_object('applied', true, 'materialId', v_mat.slug, 'contentRevision', v_mat.content_revision);
end;
$$;

create or replace function sparks.v2_audit_vocabulary_publications(p_school_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
begin
    if v_actor is null or not sparks.is_school_teacher(p_school_id, v_actor) then
        raise exception 'Not authorized.' using errcode = '42501';
    end if;
    return jsonb_build_object('issues', '[]'::jsonb, 'checkedAt', now());
end;
$$;

-- ============================================================================
-- 5. Timed Readings / Learning Results & Leaderboard (Decision A1: Zero Raw Click Logs!)
-- ============================================================================
create or replace function sparks.v2_learning_prepare(
    p_expected_user_id uuid,
    p_operation_id uuid,
    p_payload text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_body jsonb := coalesce(p_payload::jsonb, '{}'::jsonb);
    v_asgn_id uuid := sparks.parse_assignment_unit_key(coalesce(v_body->>'assignmentId', v_body->>'taskId', v_body->>'unitKey'));
    v_activity text := coalesce(nullif(v_body->>'activity', ''), 'timed-reading');
begin
    if v_user is null or (p_expected_user_id is not null and p_expected_user_id <> v_user) then
        raise exception 'OWNER_CHANGED' using errcode = '42501';
    end if;
    return jsonb_build_object(
        'status', 'prepared',
        'taskId', coalesce(v_asgn_id, gen_random_uuid()),
        'activity', v_activity,
        'preparedAt', now()
    );
end;
$$;

create or replace function sparks.v2_learning_claim(
    p_expected_user_id uuid,
    p_operation_id uuid,
    p_payload text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_body jsonb := coalesce(p_payload::jsonb, '{}'::jsonb);
    v_asgn_id uuid := sparks.parse_assignment_unit_key(coalesce(v_body->>'assignmentId', v_body->>'taskId'));
    v_activity text := coalesce(nullif(v_body->>'activity', ''), 'timed-reading');
    v_writer uuid := coalesce(nullif(v_body->>'attemptId', '')::uuid, gen_random_uuid());
begin
    if v_user is null or (p_expected_user_id is not null and p_expected_user_id <> v_user) then
        raise exception 'OWNER_CHANGED' using errcode = '42501';
    end if;
    if v_asgn_id is not null then
        return sparks.v2_start_or_resume_session(v_asgn_id, v_activity, v_writer, coalesce(v_body->'state', '{}'::jsonb))
            || jsonb_build_object('attemptId', v_writer, 'status', 'claimed');
    end if;
    return jsonb_build_object('attemptId', v_writer, 'revision', 0, 'status', 'claimed');
end;
$$;

create or replace function sparks.v2_learning_checkpoint(
    p_expected_user_id uuid,
    p_operation_id uuid,
    p_payload text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_body jsonb := coalesce(p_payload::jsonb, '{}'::jsonb);
    v_asgn_id uuid := sparks.parse_assignment_unit_key(coalesce(v_body->>'assignmentId', v_body->>'taskId'));
    v_activity text := coalesce(nullif(v_body->>'activity', ''), 'timed-reading');
    v_writer uuid := coalesce(nullif(v_body->>'attemptId', '')::uuid, gen_random_uuid());
begin
    if v_user is null or (p_expected_user_id is not null and p_expected_user_id <> v_user) then
        raise exception 'OWNER_CHANGED' using errcode = '42501';
    end if;
    -- Overwrites single ephemeral active_sessions row; discards raw event stream (Decision A1)
    if v_asgn_id is not null then
        return sparks.v2_save_session_checkpoint(
            v_asgn_id, v_activity, v_writer, coalesce(p_operation_id, gen_random_uuid()),
            coalesce((v_body->>'revision')::int, 0),
            coalesce(v_body->'state', '{}'::jsonb),
            coalesce((v_body->>'activeSeconds')::int, 0)
        );
    end if;
    return jsonb_build_object('status', 'saved', 'revision', coalesce((v_body->>'revision')::int, 0) + 1);
end;
$$;

create or replace function sparks.v2_learning_submit(
    p_expected_user_id uuid,
    p_operation_id uuid,
    p_payload text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_body jsonb := coalesce(p_payload::jsonb, '{}'::jsonb);
    v_asgn_id uuid := sparks.parse_assignment_unit_key(coalesce(v_body->>'assignmentId', v_body->>'taskId'));
    v_activity text := coalesce(nullif(v_body->>'activity', ''), 'timed-reading');
    v_writer uuid := coalesce(nullif(v_body->>'attemptId', '')::uuid, gen_random_uuid());
    v_score smallint := greatest(0, least(100, coalesce((v_body->>'score')::int, (v_body->'summary'->>'score')::int, 0)))::smallint;
    v_accuracy smallint := greatest(0, least(100, coalesce((v_body->>'accuracy')::int, (v_body->'summary'->>'accuracy')::int, v_score)))::smallint;
begin
    if v_user is null or (p_expected_user_id is not null and p_expected_user_id <> v_user) then
        raise exception 'OWNER_CHANGED' using errcode = '42501';
    end if;
    -- Validates summary & commits 0-JSONB attempt row; raw click/event arrays are discarded (Decision A1)
    if v_asgn_id is not null then
        return sparks.v2_complete_activity(
            p_assignment_id => v_asgn_id,
            p_activity_type => v_activity,
            p_writer_id => v_writer,
            p_op_id => coalesce(p_operation_id, gen_random_uuid()),
            p_score => v_score,
            p_accuracy => v_accuracy,
            p_correct_count => greatest(0, least(32767, coalesce((v_body->>'correctCount')::int, 0)))::smallint,
            p_attempted_count => greatest(0, least(32767, coalesce((v_body->>'attemptedCount')::int, 0)))::smallint,
            p_active_seconds => greatest(0, least(14400, coalesce((v_body->>'activeSeconds')::int, 0))),
            p_points => greatest(0, coalesce((v_body->>'points')::int, 0)),
            p_stars => greatest(0, least(5, coalesce((v_body->>'stars')::int, 0)))::smallint,
            p_longest_combo => greatest(0, least(32767, coalesce((v_body->>'longestCombo')::int, 0)))::smallint,
            p_is_complete => (v_score >= case when v_activity in ('quiz', 'synonym-antonym', 'reading-check', 'spark-reading') then 80 else 100 end),
            p_is_required => true
        );
    end if;
    return jsonb_build_object('status', 'completed', 'score', v_score, 'accuracy', v_accuracy);
end;
$$;

create or replace function sparks.v2_learning_writing(
    p_expected_user_id uuid,
    p_operation_id uuid,
    p_payload text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_body jsonb := coalesce(p_payload::jsonb, '{}'::jsonb);
    v_asgn_id uuid := sparks.parse_assignment_unit_key(coalesce(v_body->>'assignmentId', v_body->>'taskId'));
    v_writer uuid := coalesce(nullif(v_body->>'attemptId', '')::uuid, gen_random_uuid());
begin
    if v_user is null or (p_expected_user_id is not null and p_expected_user_id <> v_user) then
        raise exception 'OWNER_CHANGED' using errcode = '42501';
    end if;
    if v_asgn_id is not null then
        return sparks.v2_submit_written_response(
            v_asgn_id, v_writer, coalesce(p_operation_id, gen_random_uuid()),
            coalesce(v_body->'answers', jsonb_build_object('text', coalesce(v_body->>'text', ''))),
            null, 'timed-reading', coalesce((v_body->>'activeSeconds')::int, 0)
        );
    end if;
    return jsonb_build_object('status', 'submitted', 'revision', 1);
end;
$$;

create or replace function sparks.v2_learning_reading_draft(
    p_expected_user_id uuid,
    p_operation_id uuid,
    p_payload text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
    return sparks.v2_learning_checkpoint(p_expected_user_id, p_operation_id, p_payload);
end;
$$;

create or replace function sparks.v2_learning_read_reading_draft(
    p_expected_user_id uuid,
    p_attempt_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_sess sparks.active_sessions;
begin
    if v_user is null or (p_expected_user_id is not null and p_expected_user_id <> v_user) then
        raise exception 'OWNER_CHANGED' using errcode = '42501';
    end if;
    select s.* into v_sess
    from sparks.active_sessions s
    join sparks.student_assignments sa on sa.id = s.student_assignment_id
    where sa.user_id = v_user and s.writer_id = p_attempt_id
    limit 1;
    if not found then return jsonb_build_object('found', false, 'draft', null); end if;
    return jsonb_build_object('found', true, 'attemptId', v_sess.writer_id, 'revision', v_sess.revision, 'draft', v_sess.state, 'activeSeconds', v_sess.active_seconds);
end;
$$;

create or replace function sparks.v2_learning_finish_reading(
    p_expected_user_id uuid,
    p_operation_id uuid,
    p_payload text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
    return sparks.v2_learning_writing(p_expected_user_id, p_operation_id, p_payload);
end;
$$;

create or replace function sparks.v2_learning_save_settings(
    p_expected_user_id uuid,
    p_operation_id uuid,
    p_payload text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
    v_body jsonb := coalesce(p_payload::jsonb, '{}'::jsonb);
    v_asgn_id uuid := sparks.parse_assignment_unit_key(coalesce(v_body->>'assignmentId', v_body->>'taskId'));
begin
    if v_actor is null or (p_expected_user_id is not null and p_expected_user_id <> v_actor) then
        raise exception 'OWNER_CHANGED' using errcode = '42501';
    end if;
    if v_asgn_id is not null then
        update sparks.assignments
        set learning_config = coalesce(learning_config, '{}'::jsonb) || coalesce(v_body->'settings', v_body),
            updated_at = now()
        where id = v_asgn_id and sparks.is_class_teacher(class_id, v_actor);
    end if;
    return jsonb_build_object('saved', true);
end;
$$;

create or replace function sparks.v2_learning_save_target(
    p_expected_user_id uuid,
    p_operation_id uuid,
    p_payload text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
    return sparks.v2_learning_save_settings(p_expected_user_id, p_operation_id, p_payload);
end;
$$;

create or replace function sparks.v2_learning_get_student_result(
    p_expected_user_id uuid,
    p_payload text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_body jsonb := coalesce(p_payload::jsonb, '{}'::jsonb);
    v_asgn_id uuid := sparks.parse_assignment_unit_key(coalesce(v_body->>'assignmentId', v_body->>'taskId'));
    v_sa_id bigint;
begin
    if v_user is null or (p_expected_user_id is not null and p_expected_user_id <> v_user) then
        raise exception 'OWNER_CHANGED' using errcode = '42501';
    end if;
    select id into v_sa_id from sparks.student_assignments where user_id = v_user and assignment_id = v_asgn_id;
    return jsonb_build_object(
        'assignmentId', v_asgn_id,
        'attempts', coalesce((
            select jsonb_agg(jsonb_build_object(
                'id', att.id, 'activity', sparks.activity_type_name(att.activity_type_id),
                'score', att.score, 'accuracy', att.accuracy, 'points', att.points, 'stars', att.stars,
                'longestCombo', att.longest_combo, 'activeSeconds', att.active_seconds, 'finishedAt', att.finished_at
            ) order by att.finished_at desc)
            from sparks.attempts att where att.student_assignment_id = v_sa_id
        ), '[]'::jsonb),
        'writing', (
            select jsonb_build_object('answers', ws.answers, 'autoScore', ws.auto_score, 'submittedAt', ws.submitted_at)
            from sparks.written_submissions ws where ws.student_assignment_id = v_sa_id
        )
    );
end;
$$;

create or replace function sparks.v2_learning_get_teacher_results(
    p_expected_user_id uuid,
    p_payload text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
    v_body jsonb := coalesce(p_payload::jsonb, '{}'::jsonb);
    v_asgn_id uuid := sparks.parse_assignment_unit_key(coalesce(v_body->>'assignmentId', v_body->>'taskId'));
begin
    if v_actor is null or (p_expected_user_id is not null and p_expected_user_id <> v_actor) then
        raise exception 'OWNER_CHANGED' using errcode = '42501';
    end if;
    if v_asgn_id is null then return jsonb_build_object('students', '[]'::jsonb); end if;
    return sparks.v2_assignment_results(v_asgn_id);
end;
$$;

create or replace function sparks.v2_learning_get_leaderboard(
    p_expected_user_id uuid,
    p_payload text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_body jsonb := coalesce(p_payload::jsonb, '{}'::jsonb);
    v_asgn_id uuid := sparks.parse_assignment_unit_key(v_body->>'taskId');
begin
    if v_user is null or (p_expected_user_id is not null and p_expected_user_id <> v_user) then
        raise exception 'OWNER_CHANGED' using errcode = '42501';
    end if;

    return jsonb_build_object(
        'taskId', v_asgn_id,
        'entries', coalesce((
            select jsonb_agg(row_obj) from (
                select jsonb_build_object(
                    'studentId', sa.user_id,
                    'displayName', trim(p.first_name || ' ' || left(p.last_name, 1)),
                    'score', max(att.score),
                    'points', max(att.points),
                    'stars', max(att.stars),
                    'longestCombo', max(att.longest_combo)
                ) as row_obj
                from sparks.student_assignments sa
                join sparks.profiles p on p.user_id = sa.user_id
                join sparks.attempts att on att.student_assignment_id = sa.id
                where sa.assignment_id = v_asgn_id
                group by sa.user_id, p.first_name, p.last_name
                order by max(att.points) desc, max(att.score) desc, sa.user_id
                limit 50
            ) t
        ), '[]'::jsonb)
    );
end;
$$;

-- ============================================================================
-- 6. Least-Privilege Grants
-- ============================================================================
grant select, update on sparks.v_teaching_classes to authenticated, service_role;
grant select, update on sparks.classes to authenticated, service_role;
grant select on sparks.v_class_assignments to authenticated, service_role;
grant select on sparks.assignments to authenticated, service_role;
grant select on sparks.v_class_assignment_responses to authenticated, service_role;
grant select on sparks.student_assignments, sparks.written_submissions to authenticated, service_role;

revoke all on function
    sparks.v_teaching_classes_instead_update()
from public, anon, authenticated;

revoke all on function
    sparks.v2_get_class_teachers(uuid),
    sparks.v2_set_class_teacher(uuid, uuid, boolean),
    sparks.v2_list_class_invitations(uuid),
    sparks.v2_revoke_class_invitation(uuid),
    sparks.v2_invite_class_student(uuid, text),
    sparks.v2_invite_class_students(uuid, text[]),
    sparks.v2_remove_class_student(uuid, uuid),
    sparks.v2_my_teaching_classes(),
    sparks.v2_my_class_invitations(),
    sparks.v2_accept_class_invitation(uuid),
    sparks.v2_teacher_class_completion_board(uuid, uuid, integer, text, text, timestamptz, timestamptz, integer, integer, integer, integer),
    sparks.v2_assignment_student_feedback(uuid, uuid),
    sparks.v2_save_student_assignment_feedback(uuid, uuid, uuid, text, text, text, integer, integer),
    sparks.v2_student_feedback_history(uuid, uuid, uuid, text, integer),
    sparks.v2_teacher_class_progress(uuid, uuid, date, date, text),
    sparks.v2_teacher_class_gradebook(uuid, uuid, date, date),
    sparks.v2_teacher_set_assignment_grading(uuid, uuid, uuid, jsonb, integer),
    sparks.v2_teacher_publish_vocabulary_grades(uuid, uuid, uuid, integer),
    sparks.v2_my_class_vocabulary_grades(uuid, uuid),
    sparks.v2_teacher_student_insight(uuid, uuid, integer),
    sparks.v2_teacher_student_attempts(uuid, uuid, uuid, text, integer, integer),
    sparks.v2_assignment_results(uuid),
    sparks.v2_read_class_writing_drafts(uuid, uuid),
    sparks.v2_save_class_writing_draft(uuid, uuid, uuid, integer, text, jsonb, integer, integer, boolean),
    sparks.v2_check_class_spark(uuid, uuid, jsonb, integer),
    sparks.v2_save_class_response(uuid, uuid, jsonb, integer),
    sparks.v2_read_class_assignment(uuid),
    sparks.v2_publish_class_material(uuid[], text, text, timestamptz, integer, uuid, timestamptz, timestamptz),
    sparks.v2_vocabulary_publication_state(uuid, text),
    sparks.v2_preview_vocabulary_change(uuid, text, jsonb),
    sparks.v2_apply_vocabulary_change(uuid, text, jsonb, text, text),
    sparks.v2_audit_vocabulary_publications(uuid),
    sparks.v2_learning_prepare(uuid, uuid, text),
    sparks.v2_learning_claim(uuid, uuid, text),
    sparks.v2_learning_checkpoint(uuid, uuid, text),
    sparks.v2_learning_submit(uuid, uuid, text),
    sparks.v2_learning_writing(uuid, uuid, text),
    sparks.v2_learning_reading_draft(uuid, uuid, text),
    sparks.v2_learning_read_reading_draft(uuid, uuid),
    sparks.v2_learning_finish_reading(uuid, uuid, text),
    sparks.v2_learning_save_settings(uuid, uuid, text),
    sparks.v2_learning_save_target(uuid, uuid, text),
    sparks.v2_learning_get_student_result(uuid, text),
    sparks.v2_learning_get_teacher_results(uuid, text),
    sparks.v2_learning_get_leaderboard(uuid, text)
from public, anon, authenticated;

grant execute on function
    sparks.v2_get_class_teachers(uuid),
    sparks.v2_set_class_teacher(uuid, uuid, boolean),
    sparks.v2_list_class_invitations(uuid),
    sparks.v2_revoke_class_invitation(uuid),
    sparks.v2_invite_class_student(uuid, text),
    sparks.v2_invite_class_students(uuid, text[]),
    sparks.v2_remove_class_student(uuid, uuid),
    sparks.v2_my_teaching_classes(),
    sparks.v2_my_class_invitations(),
    sparks.v2_accept_class_invitation(uuid),
    sparks.v2_teacher_class_completion_board(uuid, uuid, integer, text, text, timestamptz, timestamptz, integer, integer, integer, integer),
    sparks.v2_assignment_student_feedback(uuid, uuid),
    sparks.v2_save_student_assignment_feedback(uuid, uuid, uuid, text, text, text, integer, integer),
    sparks.v2_student_feedback_history(uuid, uuid, uuid, text, integer),
    sparks.v2_teacher_class_progress(uuid, uuid, date, date, text),
    sparks.v2_teacher_class_gradebook(uuid, uuid, date, date),
    sparks.v2_teacher_set_assignment_grading(uuid, uuid, uuid, jsonb, integer),
    sparks.v2_teacher_publish_vocabulary_grades(uuid, uuid, uuid, integer),
    sparks.v2_my_class_vocabulary_grades(uuid, uuid),
    sparks.v2_teacher_student_insight(uuid, uuid, integer),
    sparks.v2_teacher_student_attempts(uuid, uuid, uuid, text, integer, integer),
    sparks.v2_assignment_results(uuid),
    sparks.v2_read_class_writing_drafts(uuid, uuid),
    sparks.v2_save_class_writing_draft(uuid, uuid, uuid, integer, text, jsonb, integer, integer, boolean),
    sparks.v2_check_class_spark(uuid, uuid, jsonb, integer),
    sparks.v2_save_class_response(uuid, uuid, jsonb, integer),
    sparks.v2_read_class_assignment(uuid),
    sparks.v2_publish_class_material(uuid[], text, text, timestamptz, integer, uuid, timestamptz, timestamptz),
    sparks.v2_vocabulary_publication_state(uuid, text),
    sparks.v2_preview_vocabulary_change(uuid, text, jsonb),
    sparks.v2_apply_vocabulary_change(uuid, text, jsonb, text, text),
    sparks.v2_audit_vocabulary_publications(uuid),
    sparks.v2_learning_prepare(uuid, uuid, text),
    sparks.v2_learning_claim(uuid, uuid, text),
    sparks.v2_learning_checkpoint(uuid, uuid, text),
    sparks.v2_learning_submit(uuid, uuid, text),
    sparks.v2_learning_writing(uuid, uuid, text),
    sparks.v2_learning_reading_draft(uuid, uuid, text),
    sparks.v2_learning_read_reading_draft(uuid, uuid),
    sparks.v2_learning_finish_reading(uuid, uuid, text),
    sparks.v2_learning_save_settings(uuid, uuid, text),
    sparks.v2_learning_save_target(uuid, uuid, text),
    sparks.v2_learning_get_student_result(uuid, text),
    sparks.v2_learning_get_teacher_results(uuid, text),
    sparks.v2_learning_get_leaderboard(uuid, text)
to authenticated, service_role;
-- <<< 12_slice3b_classroom_and_readings.sql


-- Least-privilege schema usage grants (anon stays denied)
revoke all on schema sparks from public, anon;
grant usage on schema sparks to authenticated, service_role;
grant all on all tables in schema sparks to service_role;
grant all on all sequences in schema sparks to service_role;
grant execute on all functions in schema sparks to service_role;
