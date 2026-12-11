# Topic-based Library plan

Date: 2026-11-14

Status: original source audit and implementation plan. Topic browsing and independent metadata editing are now implemented. See `topic-library-implementation-verification-2026-11-14.md` for the applied schema, current implementation limits, and the successful before/after student-data comparison. This document supersedes the subject/grade/period Library browsing instruction in `teacher-workflow-completion-implementation-plan.md`.

## Intended teacher workflow

- Library belongs to the current school, not the selected class. Existing permissions still apply. This is not a public or cross-school catalog.
- Browse reusable Vocabulary and Sparks by topic. Show materials immediately, with a compact topic filter and search. Do not require subject, grade, trimester, and month folder clicks before showing work.
- Keep Vocabulary cyan and Sparks orchid. Use compact rows, with cards as an alternative. Avoid explanatory banners and nested collapsible groups.
- Keep subject and recommended grades as optional filters or metadata. Neither grade nor a historical Library date determines which authorized class may receive material.
- An example topic is Online safety or Spreadsheets. These are examples, not an automatic classification of existing records. One material may have several topics and must appear only once in All materials.
- Sparks are reusable prompts and question sets, including their supporting content and answer keys. Topics organize them. Class, group, release date, and due date belong to assignment, not the Library folder structure.
- Assign opens the existing publisher with the material selected. The teacher chooses authorized target classes and dates there. A remembered class may preselect a destination, but must not filter Library content.
- Hide the class switcher while browsing Library, or replace its context with the school name. Keep class context visible in Classwork, Review, and student reports.
- Keep existing titles, including grade/week labels, until a teacher deliberately edits them. Do not bulk rename titles to make them look reusable.

## Why the current view still looks class-based

The code retains the old browsing hierarchy. The evidence does not show a class-filtered teacher catalog.

| Source | Confirmed behavior |
| --- | --- |
| `js/teacherVocabularyLibrary/teacherVocabularyBrowserModel.js` | Groups Vocabulary by subject, grade, and trimester. Drilldown also includes month. |
| `js/teacherVocabularyLibrary/teacherVocabularyBrowserViewMethods.js` | Still renders subject and grade pickers and grade/trimester filters. |
| `js/teacherSparks/teacherSparkStudentLibrary.js` | Reuses the student calendar browser, derives trimester/month from the Library date, and chooses an automatic calendar location. Teacher filtering includes target grades. |
| `js/services/sparksRepository.js` | Teacher `list` reads the current school's Sparks, without a selected-class filter. A separate legacy student reader does filter by grade and schedule. |
| `js/services/classroomRepository.js` | `listOwnMaterials` reads school Vocabulary and Sparks, not selected-class materials. Vocabulary excludes archived records. |
| `js/teacherClassSelection.js` | The class switcher can remain visible in Library even though Library is not in its class-scoped route set. This makes the scope misleading. |
| `js/teacherAssignmentPublisher.js` | Lists materials separately from classes, then offers authorized active classes. No grade-matching filter in this publisher. It currently publishes to classes, not arbitrary groups. |

The earlier implementation plan also explicitly retained subject/grade/period browsing. That instruction is corrected with this plan. Source inspection explains the current mismatch, but does not establish when the earlier topic decision was lost.

## Data boundaries to preserve

Reusable source material and assigned work already have separate identities. Keep that separation.

| Record | Rule for this change |
| --- | --- |
| `public.vocabularies.id`, `public.weekly_sparks.id` | Keep every existing material ID. Topic membership references it; topic names do not become material IDs. |
| `private.class_material_versions` | Preserve assigned `student_content` and private `assessment_key`. Topic edits must not rewrite snapshots or copy answer keys into public metadata. |
| `public.class_assignments.id`, `version_id`, `class_id` | Keep existing assignment IDs, assigned versions, class ownership, dates, requirements, and withdrawal state. Do not republish work to reorganize Library. |
| Assignment activity records and unit keys | Preserve `assignment:<uuid>` identities, existing `assignment_id` links, and captured content-version references. No progress reset or remapping by title/topic. |
| Spark responses | Preserve assignment/student response identities, question IDs, revisions, answers, and evaluations. Keep legacy Spark-linked responses attached to their original Spark too. |
| Feedback, grades, replacement credit, evidence, rewards | Leave records and their references unchanged. Reorganizing Library must not alter completion totals, grade denominators, replacement credit, evidence links, or reward receipts. |

The publication implementation in `supabase/migrations/20261108010410_vocabulary_content_lifecycle.sql` captures student content and assessment keys in material versions. It validates class authority and same-school targets. Its v2 wrapper also checks the expected Vocabulary revision. Preserve these safeguards and publication-key retry behavior.

Snapshots are not a claim that every assignment field is permanently immutable. The existing lifecycle tools support explicit requirements changes, replacements, and rescheduling. Topic editing must never invoke those operations automatically.

## Proposed topic storage

Use additive school-scoped topic records and material-topic links. Final table names and SQL require a separate implementation review.

- Give topics stable IDs, a school ID, a display name, and an optional archived state. Renaming a topic changes a label, not material identity.
- Link topics to existing Vocabulary or Spark IDs with validated foreign keys. Use separate link tables if needed to avoid unchecked polymorphic references. Enforce same-school membership and prevent duplicate links.
- Apply existing school Library read/edit authority to topic reads and writes. Preserve local-draft ownership separately; do not upload or expose browser-local drafts as a side effect of classification.
- Keep topic metadata outside assigned content and assessment keys. Topic-only edits must not cause published-content warnings, alter expected content revisions, or invalidate students' assignment snapshots. Verify current revision triggers before choosing the storage implementation.
- Keep all current grade, subject, date, trimester, month, and week fields intact. They remain legacy metadata or optional recommendations, not the new folder tree.
- Materials without topic links remain visible in All materials and an Unsorted filter. Missing metadata or a failed topic lookup must never produce an apparently empty Library.
- Do not infer topics solely from grade, class, week, or title. Offer a teacher-reviewed bulk classification preview and make it reversible.
- Do not merge or delete materials with similar titles. The current Vocabulary model also has placement/name-based display deduplication. Audit that separately so distinct IDs cannot disappear from the topic list. Only reconcile proven representations of the same identity.

## Spark compatibility and groups

`js/sparkCheckModel.js` uses explicit question arrays first, then a grade-specific legacy prompt, then the general question. A Spark with only a Grade 6 prompt may have no question for another grade. Removing Library grade folders alone does not solve that.

Before enabling new cross-grade publication, preview the actual questions each destination will receive. Preserve existing question IDs and snapshots. If a legacy Spark has no usable prompt for a destination, ask the teacher to choose a saved variant or prepare a general prompt for a new publication. Do not silently turn a required check into reading-only work or rewrite an existing student's prompt.

Group assignment is a separate delivery feature. The current publisher accepts `classIds`, not group IDs. Audit group membership and server-side recipient permissions before offering it. Keep class authority and explicit recipient identities; a topic or grade filter is never an authorization boundary. Do not simulate group targeting by changing an existing assignment's class or membership. Topic browsing can ship without claiming group delivery is complete.

## Implementation sequence

1. Record a local/staging baseline. Inventory material IDs, assignment/version links, content hashes, activity keys, responses, feedback, grades, credit, and evidence references. Identify legacy student readers and existing URLs. No production writes for this audit.
2. Add optional topic storage and permission tests. Deploy the additive schema before any UI depends on it. Keep old fields and readers working. Missing topic support must fall back to an ungrouped material list, not a failed Library.
3. Add teacher classification tools with preview. Apply only approved topic links. Keep unmatched materials visible. Log the metadata changes so links can be reversed without touching work records.
4. Replace teacher Vocabulary and Spark calendar/grade browsing with topic filtering and material lists. Use a teacher-owned browser rather than modifying the shared student calendar renderer. Preserve compact controls, loading concealment, fixed containers, and independent list scrolling.
5. Keep old Library URLs readable. Translate legacy subject/grade/date drilldowns to optional filters or a material location, and retain a clear All materials reset. Direct material and assignment links must still resolve. Cache topic/library data by account and school, not remembered class; invalidate classification edits without flushing or rewriting student progress.
6. Verify cross-grade assignment using new publications in staging. Reuse the existing same-school publisher and snapshot path. Address missing Spark prompts explicitly. Keep student pages class/assignment-scoped and retain legacy readers until their compatibility is tested.
7. Release behind a teacher Library feature flag after the preservation checks pass. Start with a small teacher cohort. Group delivery requires its own acceptance checks before release.

## Required acceptance checks

| Check | Passing result |
| --- | --- |
| Change selected class in Library | Material identity/count does not change unless the teacher changes an explicit filter. School/account switches still isolate data. |
| Assign one Vocabulary to two different grades | Authorized same-school classes can receive it. Each assignment has its own results and retains the intended published content. |
| Assign the same Spark to different grades | Preview and saved assignment agree on usable prompts, IDs, and answer keys. Legacy missing-prompt cases require an explicit decision. |
| Add, rename, remove, or archive a topic | Only Library metadata changes. Existing student screens, assignments, snapshots, completion, grades, feedback, and rewards are unchanged. |
| Edit a reusable source after assignment | Existing assigned words/questions remain attached to their saved versions unless the teacher separately uses an existing explicit lifecycle operation. |
| Keep an activity in progress during rollout | The student resumes the same assignment, with the same saved answers and completion state, including offline retry behavior. |
| Unclassified or similarly named material | Every authorized distinct material remains findable. No title-based merge, hidden orphan, or lost local draft. |
| Existing student and legacy links | Published class assignments and legacy saved evidence open without conversion, duplicate credit, or forced resubmission. |
| Unauthorized school/class/group access | Requests remain denied. Topic filtering cannot bypass server authorization or reveal assessment keys. |
| Loading, search, and rollback | No early filter flash, compact layout regression, stale cross-school results, or blank list when topic support is absent. |

Compare baseline IDs, foreign-key links, protected row counts, and content hashes before and after a topic-only staging change. Account for concurrent real student activity with a consistent snapshot or isolated fixtures, not by expecting live counts to stay constant. Include completed, in-progress, unstarted, withdrawn, and replacement-credit examples. Stop release on any unexplained mutation or broken evidence link.

## Rollback and current limits

Rollback disables the teacher topic browser and returns to the legacy browser. Leave additive topic records in place. Undo approved topic links using their change log if necessary. Do not restore old student tables over new submissions or delete assignments as a rollback step.

The original audit inspected local source and migration contracts, not the deployed database. The screenshot's 230 materials was an observed UI count, not a verified live inventory. Subsequent implementation applied only the independent topic metadata migration and verified existing hosted records before and after. The implementation report records the evidence and remaining limits, including group delivery and legacy Spark variants.
