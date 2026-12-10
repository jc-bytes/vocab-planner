# Sparks v2 Lean Database Architecture & Migration Blueprint

**Goal:** Replace the current 80-table, 4-engine Sparks schema with a clean **~24-table unified relational schema** that uses **5–7× less storage per student** (~80 KB per student per 90-day trimester), eliminates chronic bloat/cleanup maintenance, and scales comfortably to **1,000–3,000+ students** under Supabase's 500 MB free cap.

---

## 1. Core Architectural Principles

1. **One unified model instead of 4 overlapping engines:** Vocabularies, Weekly Sparks, timed readings, and classroom activities share one `materials → material_bodies → class_assignments → student_assignments → activity_progress / attempts` pipeline.
2. **Short integer keys everywhere hot data lives:** Each `(user_id, assignment_id)` pair gets one 8-byte `bigint` `student_assignment_id`, and `activity_type_id` is a 2-byte `smallint`. Child tables and indexes never repeat 50-byte `unit_key` / `context_key` / `vocabulary_id` strings.
3. **State versioning instead of receipt tables:** `revision integer` + `last_op_id uuid` live directly on `student_assignments`, `active_sessions`, and `written_submissions`. Offline/Wi-Fi retries check the row itself — zero server-side receipt rows created for normal saves.
4. **Ephemeral open sessions, compact permanent outcomes:** Open boards, timers, drafts, and validation state live in `active_sessions` and are **deleted immediately upon submit** (or auto-expired after 7 days). Completed `attempts` store only compact numeric outcomes (~80–100 bytes/row).
5. **No event logs as deduplication guards:** `xp_awarded` and `arcade_time_awarded` live directly on `activity_progress` — completely eliminating `student_xp_events` (5 indexes) and `student_arcade_time_ledger` (4 indexes).
6. **Content-addressed immutable lesson bodies:** Every published lesson/reading stores its student content and private answer key once per unique SHA-256 hash in `material_bodies`.
7. **Minimal, purposeful indexes:** Max 1–3 indexes per hot table (no redundant unique indexes starting with `id`, no unused GIN/schedule indexes).

---

## 2. Target Schema (~24 Tables Total, Down from 80)

### Domain A: School, Identity & Classes (9 small tables, < 1 MB total)
| Table | Purpose | Replaces |
| --- | --- | --- |
| `schools` | School record + `settings jsonb` + `active` | `schools`, `school_settings`, `app_settings`, `teacher_settings` |
| `school_academic_years` | Academic year labels & archive flags | `school_academic_years` |
| `profiles` | User identity (`user_id`, `role`, name, email, grade, section) | `profiles`, `teacher_allowlist`, `platform_admins` (via role/flag) |
| `school_memberships` | `(school_id, user_id, role_mask smallint, active)` | `school_memberships`, `school_member_roles` |
| `teaching_classes` | Class name, school year, subject, owner | `teaching_classes` |
| `class_teachers` | Co-teacher assignments `(class_id, teacher_id)` | `class_teachers` |
| `class_memberships` | Student enrollment `(class_id, student_id)` | `class_memberships` |
| `invitations` | Unified school + class invitations with `scope` and `expires_at` | `school_invitations`, `class_invitations`, `school_creation_requests`, `auth_user_provisioning_tickets` |
| `teacher_subjects` | Subjects owned by a school/teacher (plus `teacher_group_pair_restrictions` & `audit_logs` with 90d TTL) | `subjects`, `teacher_subjects`, `school_admin_events`, `export_logs` |

### Domain B: Curriculum & Class Assignments (4 tables)
| Table | Key Columns | Replaces |
| --- | --- | --- |
| `materials` | `id bigint PK`, `slug text`, `school_id`, `owner_id`, `subject_id`, `kind smallint` (`1=vocab, 2=spark`), `title`, `grades smallint[]`, `topics text[]`, `schedule_date`, `trimester`, `content jsonb`, `content_revision int`, `archived_at` | `vocabularies`, `weekly_sparks`, `library_material_topics` |
| `material_bodies` | `id bigint PK`, `school_id`, `kind smallint`, `content_hash bytea`, `student_content jsonb`, `answer_key jsonb` — `UNIQUE (school_id, content_hash)` | `class_material_bodies`, `class_material_editions`, `learning_lesson_snapshots` |
| `class_assignments` | `id uuid PK`, `school_id`, `class_id`, `owner_id`, `material_id bigint`, `body_id bigint`, `title`, `kind smallint`, `release_at`, `due_at`, `close_at`, `withdrawn bool`, `grading_config jsonb`, `learning_config jsonb` | `class_assignments`, `assignment_vocabulary_grading`, `learning_results_settings`, `learning_result_tasks`, `learning_result_target_overrides` |
| `assignment_replacement_credit` | `(target_assignment_id, source_assignment_id, activity_type_id)` | `assignment_replacement_credit` |

### Domain C: Student Work, Sessions & Attempts (4 core tables — replaces 24 tables!)
| Table | Key Columns & Indexes | Replaces |
| --- | --- | --- |
| `student_assignments` | `id bigint PK`, `user_id uuid`, `assignment_id uuid`, `material_id bigint`, `body_id bigint`, `unit_work jsonb`, `draft_revision int`, `last_op_id uuid`, `updated_at` — `UNIQUE (user_id, assignment_id)` | `student_unit_progress`, `student_unit_draft_conflicts` |
| `activity_progress` | `PK (student_assignment_id, activity_type_id)`, `score smallint`, `best_accuracy smallint`, `is_complete bool`, `verified bool`, `plays smallint`, `finished_runs smallint`, `mastered_runs smallint`, `lifetime_correct int`, `lifetime_attempted int`, `coins_earned int`, `xp_awarded smallint`, `arcade_time_awarded bool`, `best_attempt_id bigint`, `latest_attempt_id bigint`, `last_played_at` | `student_activity_progress`, `student_xp_events`, `student_arcade_time_ledger`, `learning_result_support`, `learning_result_support_events`, `learning_result_board_entries`, `learning_result_board_versions` |
| `active_sessions` *(ephemeral)* | `PK (student_assignment_id, activity_type_id, writer_id)`, `revision int`, `last_op_id uuid`, `started_at`, `active_seconds int`, `expires_at`, `state jsonb`, `updated_at` — **deleted on submit, auto-expired after 7d** | `student_activity_state`, `learning_result_preparations`, `learning_reading_drafts`, `learning_reading_writers`, `learning_reading_conflicts`, `class_spark_writing_drafts`, `class_draft_question_answers`, `student_progress_event_receipts`, `activity_confirmation_markers`, `learning_result_receipts` |
| `attempts` *(compact permanent)* | `id bigint PK`, `student_assignment_id bigint`, `activity_type_id smallint`, `started_at`, `finished_at`, `active_seconds int`, `score smallint`, `accuracy smallint`, `points int`, `stars smallint`, `longest_combo smallint`, `correct_count smallint`, `attempted_count smallint`, `mastered bool`, `passed bool`, `is_late bool`, `late_excused bool`, `late_excused_by uuid`, `late_excused_reason text` — **only 2 indexes** | `student_activity_attempts` (34 cols, 9 idx), `learning_result_attempts` (30 cols), `learning_result_results`, `learning_result_evidence`, `student_assignment_activity_history` |

### Domain D: Written Answers, Feedback & Published Grades (4 tables — replaces 9 tables!)
| Table | Key Columns | Replaces |
| --- | --- | --- |
| `written_submissions` | `id bigint PK`, `student_assignment_id bigint`, `attempt_id bigint`, `revision int`, `last_op_id uuid`, `answers jsonb`, `auto_score smallint`, `needs_teacher_review bool`, `submitted_at` | `class_response_records`, `submitted_timed_answers`, `learning_result_writing_revisions`, `learning_result_writing_heads`, `prepared_answer_archives`, `prepare_writing_references`, `student_spark_responses` |
| `feedback_revisions` | `id bigint PK`, `student_assignment_id bigint`, `activity_type_id smallint`, `revision int`, `submission_revision int`, `review_status smallint`, `note text`, `author_id uuid`, `author_name text`, `created_at` | `student_assignment_feedback`, `student_feedback_past_revisions` |
| `grade_publications` | `id bigint PK`, `assignment_id uuid`, `school_id uuid`, `published_by uuid`, `grading_policy jsonb`, `published_at` | `vocabulary_grade_publications` |
| `published_grades` | `PK (publication_id, student_id)`, `score numeric(5,2)`, `breakdown jsonb` | `published_vocabulary_grades` |

### Domain E: Student Wallet & Arcade (3 tables — replaces 5 tables!)
| Table | Key Columns | Replaces |
| --- | --- | --- |
| `student_wallets` | `user_id uuid PK`, `total_xp int`, `coins int`, `gift_coins int`, `total_coins_earned int`, `total_coins_spent int`, `total_coins_gifted int`, `welcome_claimed bool`, `arcade_seconds int`, `arcade_earned_seconds int`, `arcade_used_seconds int`, `version bigint`, `updated_at` | `student_progress_summary`, `student_arcade_time`, `coin_welcome_recipients` |
| `wallet_dedup_keys` | `PK (user_id, action_key bytea)`, `arcade_cost smallint`, `arcade_game text`, `arcade_client text`, `created_at` (BRIN index, 14-day TTL) | `processed_coin_actions` |
| `arcade_scores` | `PK (user_id, game_id)`, `best_score int`, `metadata jsonb`, `updated_at` — **personal best per student × game** | `scores` |

### Retired / Dropped Legacy Tables (0 active frontend callers on `upstream/main`)
* `classroom_activities`, `classroom_activity_assignments`, `classroom_activity_submissions` *(back up before dropping)*
* `teacher_quiz_drafts`, `teacher_settings`, `student_assignment_activity_history`
* ~35 legacy non-`_owned_`/non-`_school_` duplicate public RPC wrappers

### Untouched Schemas (Co-hosted on the Same Supabase Project)
* `auth.*`, `storage.*`, `cron.*`
* `extra_app.*`
* `ornament_gallery.*` and its 5 public RPCs (`ornament_catalog`, `ornament_claim`, `ornament_my_ratings`, `ornament_rate`, `ornament_results`)

---

## 3. Projected Storage & Capacity (500 MB Supabase Free Cap)

| Workload (Full 90-Day Trimester) | Data + Indexes | + ~30 MB Supabase Base | Room Under 500 MB |
| --- | ---: | ---: | ---: |
| **235 students** (current size) | ~19 MB | **~49 MB** | 451 MB free |
| **1,000 students** (4× growth) | ~80 MB | **~110 MB** | 390 MB free |
| **3,000 students** (12× growth) | ~240 MB | **~270 MB** | 230 MB free |

*Assumptions per student per 90-day trimester: 24 assignments, ~120 activity progress rows, ~150 completed attempts, 24 written submissions, 24 teacher reviews, ~2 open sessions at any time.*

---

## 4. Clean Cutover Plan (Between School Years)

1. **Branch from `upstream/main`:** Create a clean `sparks-v2` worktree/branch from `upstream/main` so local planning files in `TECHNOLOGY 2026` stay untouched.
2. **Backup live production:** Export full SQL dump (`pg_dump`) of accounts, curriculum, and retired legacy tables (`classroom_activities*`) before any migration.
3. **Build & verify v2 schema + lean RPC layer (~35–45 RPCs, down from 141):**
   * Implement all ~24 tables with RLS, constraints, minimal indexes, and clean RPCs in `supabase/migrations/`.
   * Build an idempotent **v1 → v2 data migration script** that copies all 238 accounts, classes, settings, 279 vocabularies, and 169 weekly sparks cleanly into v2.
4. **Update frontend repositories (`apps/sparks/js/services/`):**
   * Because UI screens already talk through clean repository modules (`classroomRepository.js`, `studentProgressRepository.js`, `learningResultsRepository.js`, `vocabularyRepository.js`, `sparksRepository.js`, `schoolRepository.js`), most changes stay isolated to the repository layer.
5. **End-to-end verification before cutover:**
   * Run unit tests + full Playwright student/teacher browser suites (login, vocabulary games, Word Hunt upload, timed reading & writing, offline conflict recovery, teacher grading & gradebook export, Arcade wallet/time) against local v2 DB.
   * Run a synthetic 1,000-student 90-day stress test to verify peak size (< 120 MB) and query latency (< 50 ms).
6. **Production cutover & repack:** Apply v2 migration + data migration during off-hours, drop obsolete v1 tables, run `VACUUM FULL`, and deploy `sparks-v2` to GitHub Pages (`main`).
