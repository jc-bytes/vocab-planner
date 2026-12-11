-- ============================================================================
-- Sparks v2 — Post-Cutover v1 Retirement Script
-- 1. Updates auth.users signup trigger & storage.objects Word Hunt helper to use sparks.*
-- 2. Unschedules all 4 legacy v1 cron jobs (keeps sparks-v2-nightly-prune)
-- 3. Drops ONLY the 74 legacy Sparks v1 tables in private.* (46) & public.* (28)
-- Leaves sparks.*, ornament_gallery.*, extra_app.*, auth.*, storage.* untouched.
-- ============================================================================

begin;

-- 1) Update Auth signup trigger function to use sparks.invitations + sparks.profiles + sparks.student_wallets
create or replace function sparks.handle_new_auth_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_email text := lower(trim(coalesce(new.email, '')));
    v_role smallint := 1;
begin
    if v_email = '' then
        raise exception 'An email address is required to create an account.';
    end if;

    if not exists (
        select 1
        from sparks.invitations i
        join sparks.schools s on s.id = i.school_id
        where s.active
          and lower(i.email::text) = v_email
          and i.revoked_at is null
          and i.accepted_at is null
          and i.expires_at > now()
    ) then
        raise exception 'A valid school invitation is required to create an account.';
    end if;

    if exists (
        select 1
        from sparks.invitations i
        where lower(i.email::text) = v_email
          and (i.role_mask & 6) <> 0
          and i.revoked_at is null
          and i.accepted_at is null
          and i.expires_at > now()
    ) then
        v_role := 2;
    end if;

    insert into sparks.profiles (user_id, role, first_name, last_name, email)
    values (
        new.id,
        v_role,
        coalesce(new.raw_user_meta_data->>'first_name', ''),
        coalesce(new.raw_user_meta_data->>'last_name', ''),
        v_email
    )
    on conflict (user_id) do nothing;

    insert into sparks.student_wallets (user_id)
    values (new.id)
    on conflict (user_id) do nothing;

    return new;
end;
$$;

create or replace function private.handle_provisioned_auth_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_email text := lower(trim(coalesce(new.email, '')));
    v_role smallint := 1;
begin
    if v_email = '' then
        raise exception 'An email address is required to create an account.';
    end if;

    if not exists (
        select 1
        from sparks.invitations i
        join sparks.schools s on s.id = i.school_id
        where s.active
          and lower(i.email::text) = v_email
          and i.revoked_at is null
          and i.accepted_at is null
          and i.expires_at > now()
    ) then
        raise exception 'A valid school invitation is required to create an account.';
    end if;

    if exists (
        select 1
        from sparks.invitations i
        where lower(i.email::text) = v_email
          and (i.role_mask & 6) <> 0
          and i.revoked_at is null
          and i.accepted_at is null
          and i.expires_at > now()
    ) then
        v_role := 2;
    end if;

    insert into sparks.profiles (user_id, role, first_name, last_name, email)
    values (
        new.id,
        v_role,
        coalesce(new.raw_user_meta_data->>'first_name', ''),
        coalesce(new.raw_user_meta_data->>'last_name', ''),
        v_email
    )
    on conflict (user_id) do nothing;

    insert into sparks.student_wallets (user_id)
    values (new.id)
    on conflict (user_id) do nothing;

    return new;
end;
$$;

-- 2) Update Storage Word Hunt image access helper to read sparks.assignments & sparks.class_members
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

    -- Teachers of the class can read Word Hunt images
    if not coalesce(p_write, false) and sparks.is_class_teacher(v_asgn.class_id, v_user) then
        return true;
    end if;

    -- Students can read/write only their own folder on an active released assignment they're enrolled in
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

create or replace function private.can_access_assignment_file(p_name text, p_write boolean default false)
returns boolean
language sql
security definer
set search_path = ''
as $$
    select sparks.can_access_assignment_file(p_name, p_write);
$$;

revoke all on function sparks.handle_new_auth_user() from public, anon, authenticated;
revoke all on function sparks.can_access_assignment_file(text, boolean) from public, anon;
grant execute on function sparks.can_access_assignment_file(text, boolean) to authenticated, service_role;

-- 3) Unschedule all 4 legacy v1 cron jobs (keeps sparks-v2-nightly-prune intact)
do $$
declare
    v_job record;
begin
    for v_job in
        select jobid from cron.job
        where jobname in (
            'sparks-daily-class-writing-cleanup',
            'sparks-daily-student-storage-cleanup',
            'student-activity-confirmation-compaction',
            'student-progress-operational-history-prune'
        )
    loop
        perform cron.unschedule(v_job.jobid);
    end loop;
end $$;

-- 4) Drop legacy Sparks v1 tables in private.* (46 tables)
drop table if exists
    private.activity_confirmation_markers,
    private.assignment_replacement_credit,
    private.assignment_vocabulary_grading,
    private.auth_user_provisioning_tickets,
    private.class_draft_question_answers,
    private.class_invitations,
    private.class_material_bodies,
    private.class_material_editions,
    private.class_response_records,
    private.class_spark_writing_drafts,
    private.coin_welcome_recipients,
    private.learning_lesson_snapshots,
    private.learning_reading_conflicts,
    private.learning_reading_drafts,
    private.learning_reading_writers,
    private.learning_result_attempts,
    private.learning_result_board_entries,
    private.learning_result_board_versions,
    private.learning_result_evidence,
    private.learning_result_preparations,
    private.learning_result_receipts,
    private.learning_result_results,
    private.learning_result_support,
    private.learning_result_support_events,
    private.learning_result_target_overrides,
    private.learning_result_tasks,
    private.learning_result_writing_heads,
    private.learning_result_writing_revisions,
    private.learning_results_settings,
    private.learning_unicode_lowercase_v1,
    private.prepare_writing_references,
    private.prepared_answer_archives,
    private.processed_coin_actions,
    private.published_vocabulary_grades,
    private.school_admin_events,
    private.school_creation_requests,
    private.school_invitations,
    private.student_activity_attempts,
    private.student_activity_state,
    private.student_assignment_feedback,
    private.student_feedback_past_revisions,
    private.student_progress_event_receipts,
    private.student_unit_draft_conflicts,
    private.submitted_timed_answers,
    private.vocabulary_change_receipts,
    private.vocabulary_grade_publications
cascade;

-- 5) Drop legacy Sparks v1 tables in public.* (28 tables)
-- NOTE: sparks.* (25), ornament_gallery.* (6), and extra_app.* (16) are untouched!
drop table if exists
    public.app_settings,
    public.class_assignments,
    public.class_memberships,
    public.class_teachers,
    public.export_logs,
    public.library_material_topics,
    public.platform_admins,
    public.profiles,
    public.school_academic_years,
    public.school_member_roles,
    public.school_memberships,
    public.school_settings,
    public.schools,
    public.scores,
    public.student_activity_progress,
    public.student_arcade_time,
    public.student_arcade_time_ledger,
    public.student_progress_summary,
    public.student_spark_responses,
    public.student_unit_progress,
    public.student_xp_events,
    public.subjects,
    public.teacher_allowlist,
    public.teacher_group_pair_restrictions,
    public.teacher_subjects,
    public.teaching_classes,
    public.vocabularies,
    public.weekly_sparks
cascade;

commit;

notify pgrst, 'reload schema';
