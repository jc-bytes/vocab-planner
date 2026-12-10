-- Retire 6 dead legacy tables (0 frontend callers on main; full backup preserved in live-pre-v2-2026-12-10.json)
-- along with their 3 unused helper functions and cron vacuum entry.

begin;
set local lock_timeout = '10s';

-- Update daily VACUUM cron job so it no longer references student_assignment_activity_history.
select cron.schedule(
    jobname,
    schedule,
    replace(command, ', private.student_assignment_activity_history', '')
)
from cron.job
where jobname = 'sparks-daily-student-storage-cleanup'
  and position(', private.student_assignment_activity_history' in command) > 0;

-- Drop dead functions tied exclusively to retired tables.
drop function if exists public.save_teacher_quiz_draft_v1(uuid, text, jsonb, integer);
drop function if exists private.enforce_classroom_activity_submission_late_fields() cascade;
drop function if exists private.classroom_activity_assignment_matches_student(text, uuid) cascade;

-- Drop the 6 retired legacy tables (and their ~22 unused indexes).
drop table if exists public.classroom_activity_submissions;
drop table if exists public.classroom_activity_assignments;
drop table if exists public.classroom_activities;
drop table if exists public.teacher_quiz_drafts;
drop table if exists public.teacher_settings;
drop table if exists private.student_assignment_activity_history;

commit;
