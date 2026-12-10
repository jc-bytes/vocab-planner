-- ============================================================================
-- Sparks v2 — Post-Cutover v1 Retirement Script (RUN ONLY AFTER VERIFYING LIVE)
-- Drops ONLY the 74 legacy Sparks v1 tables in public.* and private.*,
-- unschedules old v1 cron jobs, and leaves sparks.*, ornament_gallery.*,
-- extra_app.*, auth.*, and storage.* 100% untouched.
-- ============================================================================

begin;

-- 1) Unschedule legacy v1 cron jobs (keeps sparks-v2-nightly-prune intact)
do $$
declare
    v_job record;
begin
    for v_job in
        select jobid from cron.job
        where jobname is distinct from 'sparks-v2-nightly-prune'
          and (
              command ilike '%student_progress_event_receipts%'
              or command ilike '%activity_confirmation_markers%'
              or command ilike '%student_arcade_time%'
              or command ilike '%student_xp_events%'
              or command ilike '%learning_result%'
              or command ilike '%prune_operational%'
          )
    loop
        perform cron.unschedule(v_job.jobid);
    end loop;
end $$;

-- 2) Drop legacy Sparks v1 tables in private.* (46 tables)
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

-- 3) Drop legacy Sparks v1 tables in public.* (28 tables)
-- NOTE: ornament_gallery.* (6 tables) and extra_app.* (16 tables) are untouched!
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
