# Sparks v2 Zero-Risk Production Cutover Runbook

Because the Sparks v2 schema lives cleanly inside its own `sparks` PostgreSQL schema (25 tables, 48 indexes, 29 RPCs, 10 zero-storage views), you can deploy and verify it **alongside v1** before switching traffic — and drop v1 tables only after confirming everything works live.

## Pre-flight Checklist
- [x] Safety backup saved outside Git: `/Users/pjriosc/Documents/sparks-v2-backups/live-pre-v2-2026-12-10.json`
- [x] Isolated PostgreSQL 18.6 verification & 1,000-student benchmark passed (`node scripts/verify-and-benchmark-v2.mjs`)
- [x] Full unit test suite passed (`npm run test:unit` — 1,867+ tests passing)

## Step 1: Install `sparks` v2 schema alongside v1 (Zero downtime)
Run in order against the linked Supabase project (does not modify any existing `public.*`, `private.*`, `ornament_gallery.*`, or `extra_app.*` tables):
```bash
supabase db query --linked --file apps/sparks/supabase/v2/01_schema.sql
supabase db query --linked --file apps/sparks/supabase/v2/02_functions.sql
supabase db query --linked --file apps/sparks/supabase/v2/04_public_views_and_rpcs.sql
```
Expose the `sparks` schema in Supabase Dashboard → Settings → API → Exposed schemas (`public, sparks`).

## Step 2: Migrate live accounts, classes, settings, and curriculum into `sparks.*`
```bash
supabase db query --linked --file apps/sparks/supabase/v2/03_migrate_from_v1.sql
```
Verify exact migrated counts match live v1:
- `sparks.profiles` = 238
- `sparks.classes` = 9
- `sparks.materials WHERE kind = 1` (vocabularies) = 279
- `sparks.materials WHERE kind = 2` (weekly sparks) = 169
- `sparks.student_wallets` = 238 (all fresh at 0)

## Step 3: Schedule nightly ephemeral cleanup on `sparks.*`
```sql
select cron.schedule(
    'sparks-v2-nightly-prune',
    '17 3 * * *',
    $$select sparks.prune_ephemeral_data();$$
);
```

## Step 4: Cut over frontend & verify live
1. Switch the app's repository layer to `createSparksV2Repositories` (from `js/services/v2Repositories.js`), run Playwright student & teacher smoke suites against local Supabase, and merge `sparks-v2` → `main` (GitHub Pages).
2. Sign in as both a teacher and a test student on production and confirm:
   - Vocabulary & Weekly Spark library loads and saves cleanly
   - Publishing creates a deduplicated `sparks.material_bodies` row
   - Vocabulary activity saves checkpoints, completes once, deletes `active_sessions`, awards XP/coins/Arcade time once
   - Written submission auto-grades private `answer_key` and saves teacher feedback revision
   - `ornament_gallery` and `extra_app` continue operating normally

## Step 5: Retire old v1 tables & reclaim disk space
Only after Step 4 passes 100%, drop the retired v1 tables (`classroom_activities*`, `student_progress_event_receipts`, `activity_confirmation_markers`, `student_xp_events`, `student_arcade_time_ledger`, `learning_result_*`, etc.), remove the old v1 cron jobs, and run `VACUUM FULL`.
