# Local relational storage rollout

Start from the branch with single-copy teacher feedback and shared finished boards, commit `9981a644d`. The last local 90-day forecast was 437.31 decimal MB for 235 students. Keep published grades, submitted answers, review history, board order, access controls and both devices' recoverable drafts. Hosted databases and production releases are outside this rollout.

## Order and acceptance

| Order | Change | What to demonstrate locally |
| --- | --- | --- |
| 1 | Use expected versions for replaceable ordinary activity progress. | Late and duplicate saves cannot move a student backward or issue a second reward. Older clients can finish their original work. |
| 2 | Give immutable submitted timed writing its own lasting answer body. Make eligible replay records refer to it. | Removing an eligible confirmation leaves grading, retake prefills and finalized writing unchanged. An exact retry returns the original response. Owner isolation and account deletion retain their meaning. |
| 3 | Suppress flashcard clock-only cloud changes while retaining offline ordering. | A timestamp alone causes no progress save. A meaningful move is accepted even when the student deliberately moves back. |
| 4 | Link a timed classroom result directly to the frozen attempt and remove reconstructible copies. | Retakes, published marks, reviews, scoring details and withdrawal still show the correct original work. |
| 5 | Separate the changing checkpoint from fixed board data, one activity at a time, starting with Matching, fill-in-the-blank and flashcards. | Recover every representable board exactly. Preserve a fallback for legacy and unassigned games. Compare total space, including any added tables and indexes. |
| 6 | Test shorter student-unit references and per-question draft rows separately. | Keep only improvements that hold up on real reads, writes and storage. Both devices can choose either intact draft. |
| 7 | Test shorter wallet references, then shared lesson editions and shared grading policies as separate changes. | No duplicate awards or purchases. Freeze the original content, feedback and published grade despite later edits. |

After every integrated change, run the same 235-student term, compare submitted work and grades, and exercise student recovery and teacher grading. Compare bytes used with the immediate predecessor. Distinguish whole-term measured estimates, historical components, separate stress tests and unresolved issues. If an optional layout costs more without a demonstrated benefit, record it and keep the previous implementation. Update the year-end retirement tooling before using it against any new physical layout.

## Retention after a confirmed submission

Use one write path for completed attempts. Support for old clients and duplicate compatibility writes is outside the scope of this follow-up. Preserve retained submissions and grades when moving their readers to the supported path. Permanent submitted answers and results should have their own records so that retry receipts can expire independently.

Keep resume state until the server durably confirms the finished attempt, including any required corrections. A score can be available before that point. Then retain the smallest approved result and review record for the activity. Keep attempt identity, submission time, the assigned material version where applicable, and the final metrics used by grades, reports, rewards or leaderboards. For timed Learning Results, keep submitted evidence through server scoring and required review. Confirm which evidence is needed to reopen a finished result or verify an issued score before removing any stored events.

### Activity retention targets

These retention rules cover the [student activity registry](../js/student/studentActivityRegistry.js), [Learning Results activities](../js/learningResults/contract.js) and regular classroom Spark responses. New ordinary submissions save the review fields used by [PDF appendices](../js/reports/activityReportRenderer.js) and [teacher attempt history](../js/teacherStudentInsightView.js). A checkpoint is cleared only when its attempt and full document match the submitted board. Finished [signed-in PDFs](../js/student/studentUnitWorkspace.js) use the submitted attempt's evidence. Anonymous practice PDFs can use the browser's local state.

The timed server drops the editable draft copy after finalization and can recover the result if the retry receipt has expired. It retains the scoring event stream and digest used by finished-result review and replacement-device recovery. Versioned reading and regular writing already clear matching drafts through their submission paths. Historical ordinary boards without an attempt tag retain their saved evidence.

| Activity | Keep after confirmed completion | Clear from the finished attempt |
| --- | --- | --- |
| Matching | Score, completion, selection accuracy and counts, plus the per-round timing and accuracy shown in the PDF. | Shuffled card positions, current selection and intermediate board state. |
| Hangman | Words completed out of total words and any timing used. Keep the metric labelled as word completion. | Guessed letters and the partially revealed board. |
| Word Scramble | Completed and correct word counts, accuracy, best streak and any additional score fields used by the selected mode. | Shuffled letters and in-progress input. |
| Vocabulary Wordle | Solved and attempted word counts as applicable, final score and any published timing or streak metrics. | Guess grid and keyboard state once scoring and required review are complete. |
| Speed Match | Score, target, completion, timing and any counts used in results or rankings. | Prompt queue, active timer state and the response sequence after scoring and required review depend only on the retained result. |
| Fill in Blank | Word completion in basic practice. Keep compact per-question outcomes for scored modes when review or grade verification needs them. | Shuffled choices, active question and unfinished input. |
| Flashcards | Mastery and first-attempt accuracy. Keep compact card IDs, check counts and first-attempt outcomes for teacher review. | Deck order, active card and interface state. |
| Quiz | Score and per-question selections and outcomes, linked to the assigned questions for answer review. | Interface state and copies of the question text or options that the frozen assignment already owns. |
| Synonym & Antonym | Score and per-question selections and outcomes for the PDF answer review. | Interface state and question text or options already available from the frozen assignment. |
| Word Search | Found-word counts and a compact puzzle record sufficient to recreate the exact completed grid and highlighted words in the PDF. | Active selection and intermediate pointer movements. |
| Crossword | Score, submitted outcomes needed for review and a compact puzzle record sufficient to recreate the completed grid and clues in the PDF. | Focused cell, typing state and intermediate edits. |
| Word Hunt | Submitted definitions, examples, images or stable file references, and review decisions. | Superseded working copies after submission and file confirmation. |
| Reading check | Submitted choices and written answers, scoring, teacher feedback and the version used to grade. | Draft edits superseded by the confirmed submission. |
| Regular Spark responses | Submitted responses and any evaluation or teacher feedback attached to that revision. | Draft device state superseded by the confirmed submission. |

Keep submitted answers, files or per-question evidence for activities whose grading, review or feedback uses them. When clearing a finished game's resume state, target the submitted attempt and revision so a retry cannot clear a newer attempt or a competing draft. Verify that an offline submit recovers, an exact retry records one result and one reward, a later attempt can resume, and student and teacher results and exports still agree. Compare database and index size on the same term workload before adopting the change for each activity.

## Submitted timed writing

After a timed writing submission, `private.submitted_timed_answers` owns the answer body. The immutable writing revision, any retained classroom or retake archive and the retry confirmation can refer to it for that student. Expiring a confirmation cannot remove work still used by a submission or retake. When the last reference goes away, the database can remove the body. The existing student and teacher interfaces still return the full answers. This change does not shorten the lifetime of any confirmation. A receipt that had an unusual reply layout retains any extra fields needed for an exact retry.

## Timed activity receipts

Preparation receipts pack the personal start and target settings. Attempt-start and checkpoint receipts store the accepted hashes in a shorter encoding and reuse the operation ID and accepted revision from the receipt row. Their retry reply describes the original save even if the attempt has advanced. Timed reading submission receipts reuse fields from the frozen result. If that result is removed, the receipt first recovers its original reply.

The shared read functions rebuild the original reply. Each encoder compares the full PostgreSQL JSON encoding before keeping the smaller form, and leaves unusual replies inline. The progress receipt migration packs new writes. Its private backfill function can pack existing rows in a separately measured local run.

The 90-day timed-reading rehearsal used 235 students, 2,820 finished readings and 14,196 receipts. On matched repacked PostgreSQL tables with indexes, the original receipt layout used 10,133,504 bytes. Compact submission receipts brought it to 9,322,496 bytes. Adding preparation, start and checkpoint compaction brought it to 7,954,432 bytes. Every receipt kept the same metadata and returned the same reply bytes.

## Flashcard progress

Moving to another card, changing mastery or using a hint changes a student's work. Pressing Save again without a change should leave both the local ordering time and the cloud checkpoint alone. If a genuine local change still needs to be sent, it keeps the time when the student made that change. Other games keep their existing rules.

## Timed marks in the classroom

The classroom submission now keeps a link to the student's original scored attempt whenever that attempt can reproduce every field being removed. The classroom gradebook still returns the original answers, score and points. An older or unusual assessment keeps its own copy when it differs. Before a linked result or its evidence is removed, Sparks restores the original classroom data. A student's later draft and a teacher's past comments keep their own identity.

## Regular written drafts with several questions

Each device has its own draft version. For an eligible multi-question form, each answered question belongs to that device’s draft. Editing one answer leaves the other question’s database row unchanged. An empty answer does not require a child row. One-paragraph work, single-question forms and older formats keep their simpler representation. The submitted copy that a teacher sees stays separate from any future draft.

## Wallet entries

Keep one transaction per event. Repeated device identifiers can refer to one student-owned device row. The public ledger still returns the original ID, amount, balance, source, description and metadata for each event. Unique event keys protect awards and purchases from a second payment on retry. Daily maintenance targets the two physical wallet tables. Database operators doing table-specific exports, native upserts or identity overrides must use the physical entries table. The public ledger still supports normal reads, inserts, updates and deletes.

## Published lesson editions

A class still points to the same publication ID. Two editions of the same source from the same teacher and school may refer to identical lesson text and answer keys. Sharing requires an exact match of both. Updating one edition creates or selects a different body while the other edition continues to read its original content. There is no content sharing across teachers, schools, or unrelated source materials.

## Issued grades

Each publication freezes the grading rules the teacher used. A student mark links to that publication and can omit an exactly identical rules document. The mark keeps the earned points, overrides and other student-specific details. A later publication has its own rules and marks. Old grades that omitted a field, used a different value or preserved a different numeric spelling retain those original details. Both the student's grade list and the teacher's gradebook read the same issued grade.
