# Feedback history and finished activity boards

## Teacher feedback

A current review in `private.student_assignment_feedback` is also its current history entry. When a teacher saves another revision, the writer archives the previous note in `private.student_feedback_past_revisions` in the same transaction. The compatibility view `private.student_assignment_feedback_history` reconstructs history in its original format. Current display can use a teacher's current profile name. History uses the name and timestamp saved with that revision. An unusual imported record stays in its original JSON form if reconstruction cannot reproduce it exactly.

Keep using the authenticated feedback APIs to list, save, and page through notes. They check the teacher's school and class, the expected feedback revision, and the revision of the student's submission. The scheduled cleanup operates on the two physical tables.

## Finished boards

Student resume reads and writes still use `public.student_activity_state`. Its owner, version rules and client response are unchanged. A finished, assigned attempt with the same student, unit, game and exact board can now reference that row through `private.student_activity_attempts.checkpoint_owner`. The private attempt's raw `state_snapshot` field is empty while linked. **Use `private.student_activity_attempt_json` to read an attempt and `private.student_activity_attempt_board_v1` for a board-only internal read.** A direct test for `state_snapshot IS NULL` is insufficient to tell whether the student has evidence.

When a student changes the checkpoint or deletes it, a trigger first restores the old board to each linked attempt. The teacher continues to see the board that earned the score. If a concurrent writer has already locked an otherwise eligible row, the optimization can leave an inline board. A fresh try, unrelated student, unassigned practice board, or differing JSON representation never qualifies merely because a score matches.

Retirement tools must use the current physical schema and account for newly materialized attempt rows. Prefer ordinary scoped deletes. Avoid bulk truncation of student activity tables. The old 2026 retirement script in the separate architecture audit checkout targets an earlier schema, checks physical row positions, and rejects delete triggers. Rehearse any replacement on a restored backup before using it on a school database.

## Local verification

- Run `npm run test:student-insight:database` on a local migrated schema to exercise teacher grading, student insight and feedback history. `tests/sql/feedback-revision-backfill.sql` exercises the upgrade from a previous schema in a disposable seeded database.
- Run `node --test tests/finished-activity-boards.test.mjs` for the board write/read and authorization cases.
- The built-browser check `npm run test:finished-boards:local:built` uses two fictional accounts and a class in a disposable local Supabase stack. Set `SPARKS_TEST_SUPABASE_WORKDIR` and `SPARKS_TEST_DB_CONTAINER` to that same stack. It visits the student and teacher screens, verifies the initial physical link, changes the card, and checks both the student's new place and the teacher's unchanged evidence. Discard the test stack afterward.
