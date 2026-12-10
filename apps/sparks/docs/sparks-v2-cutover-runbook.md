# Sparks v2 Production Cutover Runbook

Sparks v2 runs cleanly inside its own `sparks` PostgreSQL schema (**25 tables, 48 indexes, 140 functions, 2.0 MB live** with all 238 accounts, 9 classes, 279 vocabularies, and 169 weekly sparks). Both v1 (`public.*`/`private.*`) and v2 (`sparks.*`) are currently running side-by-side on Supabase project `ifofhiypzffruzhiukst` (**39 MB total**, down from 134 MB).

## Completed Live on Production Supabase (`ifofhiypzffruzhiukst`)
- [x] Safety backup saved outside Git: `/Users/pjriosc/Documents/sparks-v2-backups/live-pre-v2-2026-12-10.json`
- [x] `sparks` schema exposed via PostgREST (`pgrst.db_schemas = 'public, graphql_public, sparks'`)
- [x] Nightly ephemeral cleanup scheduled (`sparks-v2-nightly-prune`, 03:27 UTC daily)
- [x] All 12 v2 SQL migrations (`01` through `12`) deployed live and verified on isolated PostgreSQL 18.6 + 1,000-student benchmark (**60.3 MiB = 61.8 KiB/student**)
- [x] 6 dead legacy v1 tables already retired (`classroom_activities*`, `teacher_quiz_drafts`, `teacher_settings`, `student_assignment_activity_history`)
- [x] 100% of Sparks frontend repositories & operations wired to `sparks.*` (zero remaining calls to legacy `public.*` tables/RPCs)
- [x] Co-hosted apps (`ornament_gallery.*` and `extra_app.*`) left 100% untouched

## Final Cutover Steps (When Ready to Go Live)
1. **Deploy frontend (`sparks-v2` → `main`):**
   - Merge branch `sparks-v2` into `main` and push to `upstream` to trigger the GitHub Pages deployment.
2. **Smoke-test live Teacher + Student accounts:**
   - Teacher sign-in: check school access, vocabulary/spark library, class roster, publish assignment, completion board, gradebook, and settings.
   - Student sign-in: check progress load, play/complete one activity (verifies XP/coins/Arcade earned once + `active_sessions` deleted on finish), buy 1 Arcade minute, submit a Spark written answer.
   - Verify `ornament_gallery` and `extra_app` continue operating normally.
3. **Retire old v1 tables & reclaim remaining disk space (ONLY after Step 2 passes):**
   - Drop remaining legacy v1 `public.*` / `private.*` Sparks tables and old v1 cron jobs (#1–#4), then run `VACUUM FULL`.
   - Expected permanent database size: **~33 MB** (~44 MB at end of school year for 235 students, ~90 MB even at 1,000 students — well under Supabase's 500 MB free cap).
