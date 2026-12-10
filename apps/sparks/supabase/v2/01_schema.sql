-- Sparks v2 Clean Relational Schema
-- 25 lean tables (down from 80) with short integer keys, row-level versioning,
-- ephemeral active sessions, compact permanent attempts, and minimal purposeful indexes.
-- Co-hosted schemas (auth, storage, cron, extra_app, ornament_gallery) remain untouched.

begin;

create schema if not exists sparks;

-- Extensions needed for citext emails and SHA-256 content addressing.
create extension if not exists citext;
create extension if not exists pgcrypto;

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
    email citext not null unique,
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
    email citext not null,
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

commit;
