# Topic Library implementation and preservation check

Date: 2026-11-14

## Result

The before/after comparison found no changes to the 312,187 protected records across 46 existing tables. The actual class-progress RPC responses match for all nine active classes and all 234 roster entries. Hashes of the six captured progress-model, result, detail, and student-progress source files also match.

Before capture ran from 16:26:52 to 16:28:09 in America/Panama. After capture ran from 16:39:26 to 16:40:36. Both captures completed. They use read-only, repeatable-read transactions per batch, not a single transaction spanning the entire capture. Any difference, including legitimate concurrent student activity, fails the comparison and requires review.

This verifies the saved current state across this change. It does not establish whether earlier historical progress was lost or restore previously missing work.

## Teacher changes

- Vocabulary and Spark Library open directly to material lists, without mandatory grade or calendar folders. Topic selection filters those lists. Search, optional grade/trimester filters, cards, compact rows, and existing material actions remain available.
- Library hides the class switcher. The assignment publisher still chooses authorized classes separately and retains its existing publication/snapshot contract.
- A material's action menu has Topics. The teacher can save up to 12 topic labels. These labels live in independent metadata, not Vocabulary words, Spark questions, assigned snapshots, or student progress.
- All topics and Unsorted keep unclassified material available. No automatic classification, title renaming, deduplication by title, or material deletion ran. Distinct IDs with the same title remain distinct, including case-sensitive IDs.
- If topics cannot load, material browsing still works and topic editing is disabled rather than showing an empty Library.
- Existing grade/calendar Vocabulary links remain usable as optional filtered views with a root breadcrumb. Existing student Library, assigned work, and legacy grade-specific Spark question behavior were not rewritten. Group delivery remains a separate feature.

Topic labels currently belong to each material rather than a shared topic-ID taxonomy. Editing one material's topics does not rename a topic on other materials. Local-only drafts stay local and appear in Unsorted; they do not acquire hosted topic records automatically.

## Applied database change

Only `supabase/migrations/20261114220000_teacher_library_topics.sql` was applied to the hosted project. Its version and SQL were recorded in migration history. No migration push or pending historical migration batch ran.

The migration creates `public.library_material_topics`, a read policy using the existing school Library authority, and `save_library_topics_v1`. Authenticated users have read access under RLS, not direct table-write access. The save function checks school authority, source material membership, topic limits, and the expected topic revision. A topic save changes only the new metadata row.

The new table contained zero rows immediately after migration. No live materials were classified as a test. Topic-save permission and conflict tests used an isolated PostgreSQL runtime and fictional browser fixtures.

The application code is available in the local checkout/preview. No hosted website release was performed.

## Progress comparison

Report scope is September 14 through December 11, 2026, matching the current trimester view. The full table fingerprints protect existing records outside that report period too. Completed and credited values below are the report's own fields; do not add credit to completion a second time.

| Class | Students | Completed tasks | Required tasks | Credited tasks | After change |
| --- | ---: | ---: | ---: | ---: | --- |
| Technology 6A | 23 | 251 | 391 | 97 | Exact match |
| Technology 6B | 23 | 275 | 391 | 57 | Exact match |
| Technology 6C | 22 | 342 | 440 | 32 | Exact match |
| Technology 7A | 28 | 321 | 616 | 92 | Exact match |
| Technology 7B | 29 | 162 | 638 | 63 | Exact match |
| Technology 8A | 27 | 354 | 459 | 12 | Exact match |
| Technology 8B | 28 | 307 | 476 | 0 | Exact match |
| Technology 9A | 27 | 407 | 486 | 32 | Exact match |
| Technology 9B | 27 | 319 | 486 | 8 | Exact match |

Checks include existing source materials, assigned versions, class assignments, memberships, scores, unit/activity state and progress, attempts, responses, feedback, grades, replacement credit, reward balances, and event ledgers. Large append-only ledgers use ordered content digests and row counts; other captured tables use row-identity fingerprints. Attached evidence references and saved work payloads are covered by their owning row fingerprints. Storage file bytes were not downloaded or independently verified.

Private artifacts are outside the repository at `/Users/pjriosc/.t3/userdata/verification/sparks-topic-library-20261114/`:

- `before.json` and `after.json` contain fingerprints and class report output, not a restorable database export.
- `comparison.json` records `unchanged: true`, no row changes, no report changes, and no progress-display source changes.
- `migration-result.json` records the applied version and initial empty topic table.
- `available-backups.json` records that PITR is disabled and the backup API did not list an available physical backup. This is a backup-coverage gap, not proof that no recovery mechanism exists anywhere.

Do not place these private artifacts in source control or use a fingerprint file as a restoration backup. The baseline captures current data and does not provide recovery for an unrelated future loss.

## Validation

- Full unit suite passes. The optional isolated PostgreSQL acceptance test is skipped in the default suite and was run separately with PGlite, where all four topic/preservation tests passed.
- New topic browser smoke passes for distinct same-title materials, topic filtering and editing, Unsorted, Grade 6/9 assignment destinations, metadata-only writes, Spark browsing, and topic-read failure fallback.
- Existing Vocabulary browser ownership/retry/search tests pass.
- Library responsive layout, quiz compatibility, Spark filters, menus, and empty states pass across the existing viewport checks.
- Existing class-progress and student-work browser checks pass, including partial completion, replacement credit, selected-student behavior, and loading concealment.
- Production build passes with unchanged initial delivery budgets. Built teacher startup/loading checks pass across 18 routes.
- `git diff --check` passes.

## Repeat the preservation check

Use the linked project workdir intended for the data being verified. Capture before any future data-affecting release, then capture after. Reusing the before file supplies its report reference timestamp.

```sh
SPARKS_BASELINE_WORKDIR=/path/to/linked/workdir node scripts/library-preservation-baseline.mjs capture /private/before.json
SPARKS_BASELINE_WORKDIR=/path/to/linked/workdir node scripts/library-preservation-baseline.mjs capture /private/after.json /private/before.json
node scripts/library-preservation-baseline.mjs compare /private/before.json /private/after.json
```

The report period is explicit in the capture script and must be reviewed for another trimester. Capture timestamps are audit timestamps; they do not freeze server time or pause students. The script refuses to compare incomplete captures. If capture fails on a gateway error, retry the read, not the migration. If comparison fails, investigate the named records before proceeding. Never overwrite newer student submissions with an old baseline.

Rollback of the UI returns to the previous teacher Library build. Leave the additive metadata table in place. Do not delete, replace, or republish student assignments to undo Library organization.
