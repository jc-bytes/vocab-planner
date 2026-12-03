begin;

-- Let new saves reuse space left by older rows. The existing expiration and
-- compaction jobs own retention. Run plain VACUUM outside their transactions.
select cron.schedule(
    'sparks-daily-student-storage-cleanup',
    '37 7 * * *',
    $$vacuum (analyze, skip_locked)
        private.student_progress_event_receipts, private.activity_confirmation_markers,
        private.student_unit_draft_conflicts, public.student_unit_progress,
        private.student_activity_attempts, public.student_activity_progress, public.student_activity_state,
        public.student_progress_summary, public.student_xp_events, public.student_coin_ledger,
        public.student_arcade_time, public.student_arcade_time_ledger,
        private.learning_reading_drafts, private.learning_reading_writers, private.learning_reading_conflicts,
        private.learning_result_receipts, private.learning_result_preparations,
        private.learning_result_attempts, private.learning_result_evidence, private.learning_result_results,
        private.learning_result_writing_heads, private.learning_result_writing_revisions,
        private.learning_result_board_entries, private.learning_result_board_versions,
        private.learning_result_support, private.learning_result_support_events,
        private.learning_result_target_overrides, private.learning_result_tasks,
        private.learning_results_settings, private.learning_lesson_snapshots,
        public.class_assignments, private.student_assignment_activity_history,
        private.student_assignment_feedback, private.student_assignment_feedback_history,
        public.student_spark_responses$$
);

-- Keep the grading table in its own job so a storage migration can retarget
-- it without changing the cleanup schedule for other student work.
select cron.schedule(
    'sparks-daily-class-writing-cleanup',
    '47 7 * * *',
    $$vacuum (analyze, skip_locked) public.class_assignment_responses$$
);

commit;
