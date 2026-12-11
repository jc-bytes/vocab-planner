# Library topic classification, November 14, 2026

## What was missing

The topic selector was implemented, but the hosted `library_material_topics` table was empty. Every material was consequently Unsorted. This update populates topic metadata for existing materials, independent of selected class or recommended grade.

## Changes applied

- Classified 276 Vocabulary materials and 169 Sparks into 16 content-based topics.
- Topics include Spreadsheets, 3D design, Physical computing, Scratch and games, Python, App design, Online safety, Digital media, Web and networks, Files and backups, Research and sources, Sustainability and robotics, Artificial intelligence, Project design and testing, Presenting and teamwork, and Programming fundamentals.
- Materials can match more than one topic. Topic totals therefore overlap.
- Two empty New Vocabulary drafts and one empty Test Vocabulary draft remain Unsorted.
- The existing Topic menu now filters populated labels in both Library views. All topics remains the explicit unfiltered option.
- This does not restrict which classes can receive a material. Teachers can adjust labels through Topics in the material menu.

The maintenance-only classifier uses material titles and vocabulary terms, with specific mappings for otherwise ambiguous titles. It does not run in the application or automatically classify future materials. The SQL generator checks source identity and reviewed content, preserves any existing topic row, and calls the existing authorized metadata RPC with expected revision zero. The backfill runs in one transaction and aborts if reviewed material content has changed.

## Preservation verification

Captured fresh before/after fingerprints for 312,187 existing records across 46 tables, plus class-progress reports for 234 students across nine active classes. The comparison reports no table changes, no report changes, and no protected progress-renderer changes. Only the separate topic metadata table changed. All 445 topic rows were independently compared with the classification plan and have revision one.

Private evidence is outside the repository under `/Users/pjriosc/.t3/userdata/verification/sparks-topic-library-20261114/`:

- `before-classification.json`
- `after-classification.json`
- `classification-comparison.json`
- `classification-result.json`
- `topics-after-classification.json`

Fingerprints are verification evidence, not restorable backups. This change does not recover any previously missing progress.

## Tests

- All 1,704 unit tests passed, with the isolated PostgreSQL acceptance tests enabled. None skipped.
- PostgreSQL tests cover atomic rollback, source-content preservation, existing teacher-label preservation, repeated application, permissions, and revisions.
- Topic Library browser smoke passed for Vocabulary and Sparks, including topic filtering, Unsorted, metadata-only saves, assignment availability, and topic-service failure fallback. This browser test uses fictional fixtures, not live student sessions.
- `git diff --check` passed.

No source material, assigned snapshot, assignment identity, student work, progress, grade, or reward record was changed. No website build was released.
