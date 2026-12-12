# Teacher activity workspace audit

Date: November 14, 2026

## Recommendation

Keep the class roster as the assignment dashboard. Replace the small activity
popup with a routed student detail panel on desktop and a full-width detail view
on mobile. Classwork, Students and the Review inbox should open the same detail
implementation, with the originating navigation and filters preserved.

The purpose is to answer four teaching questions:

1. Who has work left or needs my review?
2. What exactly has this student done, and what remains?
3. What recorded evidence explains the result?
4. What can I do next without losing my place?

Do not build a second annual student dashboard or expose every stored field.
Most of the useful capabilities already exist in separate parts of the app.

## Implementation update

Implemented locally on November 14, 2026. The teacher's subsequent layout
corrections take precedence over the original progressive-disclosure proposal:

- Keep the assignment roster and highlight the selected student.
- Open one routed student panel, full-width on narrow screens.
- Show overall work progress and verified completion in a compact header.
- Use one activity table, with untouched requirements included. Required and
  optional work have different edge colors and one shared legend, not repeated
  optional labels. Accessible names and tooltips retain the meaning.
- Use icon controls for close and previous/next student navigation.
- Put attempts, Word Hunt evidence and teacher notes in a single inspector with
  direct tabs. No nested collapsible sections or blocks of explanatory text.
- Preserve filtered roster order, note drafts and in-flight note editors while
  moving between students. Account or school changes still discard old state.
- Reuse existing authorized readers and feedback revision checks. No database
  migration, hosted data change or deployment is part of this implementation.

The roster continues to show work actually done in this assignment. Replacement
credit is loaded for the selected student and identified separately, without
filling an unattempted activity's progress bar or inventing target accuracy.
This uses the existing annual insight RPC lazily, not a new assignment-scoped
backend reader. A future scoped reader can replace that fetch without changing
the teacher-facing layout.

Verification commands include `npm run test:unit`,
`node scripts/ui-teacher-assignments-smoke.mjs`,
`node scripts/ui-teacher-student-insight-smoke.mjs`, and the focused
`node scripts/ui-teacher-student-work-smoke.mjs`. These use local, fictional
fixtures; they do not establish hosted acceptance with real student accounts.

## Scope and verification

Audited the current local source in `/Users/pjriosc/Documents/sparks-local/apps/sparks`,
including assignment review, student insight, routing, teacher notes, exports,
workspace caching, activity scoring and checked-in database readers/migrations.
Existing unrelated edits were left intact. No application code or database was
changed for this audit, and no deployment was performed.

Ran 46 focused tests covering assignment results, student insight, feedback
models/editors, workspace caching and hash routing. All passed. Separate
in-memory probes reproduced the metric and completion differences below.
These checks do not establish the hosted schema version or inspect any live
student's attempts. Screenshot values are examples supplied by the user, not
independently queried student evidence.

## Findings

### P1: The detail popup hides unfinished requirements

`js/teacherAssignmentsWorkspace.js:298` builds its table from recorded activity
rows only. It returns early when none exist. The roster's summary does know
the required activities, so the parent and popup show different scopes.

The UI test at `scripts/ui-teacher-assignments-smoke.mjs:191` currently requires
an untouched required activity to be absent. Passing tests preserve this behavior;
they do not establish that it serves the teacher.

Reproduced a student with Flashcards at 80% and Matching untouched. The model
returns 40% overall, 75% average attempted accuracy, two required segments, but
only one recorded activity for the popup to display.

Change: render the union of required, published optional and recorded activities.
Show required activities first, including untouched ones. Collapse optional work
initially. Distinguish unavailable requirements from an empty requirement list.

### P1: Score, progress, completion and accuracy are different concepts

`js/teacherAssignmentsWorkspace.js:305` displays a generic Score column.
For Flashcards, `js/activities/flashcards.js:146` calculates that score from
mastered cards. For Quiz, `js/activities/quiz.js:211` calculates it from accuracy
on answered questions. Comparing these numbers as the same kind of score is
misleading. The same generic label appears in attempt inspection and exports.

Change: use activity-specific work counts and progress. Show accuracy separately
with its basis, such as first-attempt card accuracy or quiz answer accuracy.
Do not present activity progress as a published grade.

### P1: The roster and popup can disagree about verified completion

`js/teacherAssignmentResults.js:17` derives the activity row status from
`record.complete`. The summary at `js/teacherAssignmentResults.js:48` instead
uses the separately fetched verified completion list.

An executable probe produced an activity row labeled Complete while the same
student had zero verified completed tasks. This is a possible model state,
not proof that the supplied student's records have that condition.

Change: all surfaces must use one normalized completion decision. An activity
can have all questions answered and still need corrections or verification.
Use an explicit explanation rather than contradictory Complete/In progress labels.

### P1: Replacement credit differs between assignment and student views

`js/teacherStudentInsightModel.js:21` honors replacement credit.
`js/services/classroomRepository.js:65` reads only direct verified completions
for the assignment roster. That roster model has no replacement-credit input.

The same synthetic credited requirement counted as completed in student insight
and as incomplete in the assignment roster. No live student's credit was changed.

Change: separate direct work from requirement satisfaction. Display an earned
replacement credit explicitly, preserve the original evidence/source, and never
invent a target activity accuracy or claim the student did the replacement work
inside this assignment. Share the rule across progress, detail and grade displays.

### P2: Useful evidence already exists, but it is isolated

`js/teacherStudentInsightView.js:178` already loads paginated attempts, timing,
capture quality, trends, readable answers and teacher activity notes.
`js/teacherStudentInsightModel.js:73` currently formats individual evidence only
for Quiz and Flashcards. Other types may have saved state but do not yet have an
equivalent readable answer renderer. Missing capture is not evidence of no work.

`js/teacherAssignmentsWorkspace.js:313` separately renders Word Hunt text and
private images. Sparks have question answers and automatic evaluation in
`js/teacherStudentInsightView.js:211`, while the class assignment view emphasizes
a response summary and review controls instead.

Change: extract reusable evidence and attempt views from these implementations.
Keep raw JSON in an optional technical disclosure, not the default teacher view.
Extend readable answer renderers one activity type at a time where capture permits.

### P2: Navigation treats all assignment work as Review

`js/teacherWorkspaceFeature.js:44` sends Classwork selections to assignments.
The assignment workspace is created with `reviewOnly: true` at line 60.
`js/teacherRouting.js:26` supports assignment-level navigation but has no
assignment-student selection in that route. The selected student is a local dialog.

Consequences: the sidebar changes context, a student detail cannot be restored
by its URL, and opening a note closes the activity popup at
`js/teacherAssignmentsWorkspace.js:356`.

Change: keep Review as an actionable inbox, but make assignment details shared.
Add student/activity/section selection and an allowlisted origin to the route.
Preserve Classwork or Students as active when entered there. Back should restore
the originating filters, search, scroll and focused student. Reuse the existing
assignment route and support old returnTo links rather than breaking bookmarks.

### P2: Caching improvements do not cover the whole evidence flow

`js/services/teacherWorkspaceCache.js:11` covers roster/result reads, but not
studentInsight, studentAttempts, studentFeedbackHistory or readWordHuntEvidence.
The cached facade is local to `js/teacherWorkspaceFeature.js:11`;
`js/teacherStudentInsightView.js:35` normally uses the unwrapped repository.
The profile's insight read requests an entire school year and filters class/period
on the client. Do not repeat that annual read for every student opened from a roster.

`getResults` at `js/services/classroomRepository.js:132` also joins results to
evidence from a second request. That is not an atomic snapshot. Every workspace
write currently invalidates all workspace reads, including stable material.

Change: introduce one shared assignment-data service used by all entry points.
Reuse already-loaded roster summaries immediately, then load selected-student
detail and paginated evidence only as needed. Prefer a scoped, coherent backend
reader over growing client joins across class-wide reads. Scope cache keys to
account, school, assignment, student, activity and page as appropriate.

## Teacher-facing design

### Assignment dashboard

- Compact header: assignment, type, class, required work, availability/deadline.
- Small summary counts for students not started, in progress and requirements
  satisfied. Show waiting-for-review only when review applies. Counts should
  filter the roster rather than act as decorative statistics.
- Keep the segmented progress bar and aligned overall percentage.
- Separate progress through activities from verified/credited requirements.
- Keep accuracy on attempted work, but reveal its basis and avoid implying that
  an equal average of different activities is an assessment grade.
- Useful filters: not started, unfinished, waiting for review and past due when
  there is an actual deadline. Preserve existing search, refresh and export.
- No fabricated struggling-student score. Existing evidence-based help flags
  can be added later, labeled as reasons to check rather than diagnoses.

### Selected-student detail

Use a non-modal detail panel on wide layouts so the class list remains available.
Use a full-width routed view on mobile, not stacked dialogs.

1. Header: student, assignment, previous/next student within the current filtered
   list, and return control. Identify when viewing an older/saved attempt.
2. Summary: overall activity progress, requirements satisfied, attempted-work
   accuracy and last recorded update. The update is a saved timestamp, not proof
   of present attendance or active work.
3. Required activity rows: name, appropriate work count, percentage, completion
   explanation and recorded accuracy. Include untouched activities explicitly.
4. Expand an activity for latest/best attempt context, recorded attempts, answers
   and evidence. Load expensive details only when expanded.
5. Keep teacher notes and applicable Spark review controls inline. Protect drafts
   when changing students; preserve revision conflict handling and do not mark a
   later submission reviewed using a decision on an older revision.
6. Published instructions/content remain available without sending the teacher
   to an editable Library copy. Optional activity evidence stays below required work.

For the supplied example, the useful explanation is Flashcards 80%, Matching not
started, overall activity progress 40%, attempted-work accuracy 75%. Show an exact
card count only if the saved evidence supplies the denominator. Do not infer it
from a rounded percentage.

Current teacher notes are explicitly teacher-only in
`js/teacherStudentFeedbackEditor.js:23`. Reusing that editor does not create
student-visible feedback. Label it accordingly. Student feedback delivery would
be separate product scope with its own access and notification requirements.

## Shared data contract

Extract a pure student-assignment model, rather than adding a second set of rules
inside a large view. It should consume normalized repository data and return:

- Activity identity, required/optional membership and published activity order.
- Measured numerator/denominator and its meaning, progress percentage or unknown.
- Direct verified completion, replacement-credit satisfaction and provenance.
- Accuracy value with metric basis and attempt identity.
- Saved/best result and latest attempt as separate records, not mixed values.
- Last recorded timestamp, evidence availability and capture quality.
- Submission revision, teacher-only note and applicable review decision.

The backend can copy best-attempt score, accuracy and details into progress rows:
`supabase/migrations/20261026121540_simplify_progress_compatibility_and_row_lock.sql:210`.
Therefore, existing compatibility results must not be relabeled Latest without
checking their provenance. Do not combine a best score with latest-attempt
accuracy or timestamps and present it as a single attempt.

Retain equal weighting of required activity segments for the overall activity
percentage unless a separate teaching policy is explicitly chosen. Keep unknown
amounts unknown. Distinguish activity progress, requirement satisfaction and grades.
An optional or reading-only Spark must not acquire a fabricated completion percent.

## Implementation sequence

### Phase 1: Make the meanings consistent

Extract and test the shared model. Include all requirements, correct activity
metric labels, verified completion and replacement-credit rules. Adapt existing
roster and student insight to this model. Update UI tests that currently require
untouched activities to be hidden. Keep old exports compatible until a versioned,
clearly labeled export format is available; do not silently change downstream columns.

Teacher benefit: every location explains the same work in the same way.

### Phase 2: Replace the popup with shared routed detail

Extract reusable attempt, captured-answer, Word Hunt, Spark-answer and note
components from the existing views. Add a student-assignment detail controller
with the shared repository/service injected. Extend routing and sidebar ownership.
Add previous/next student, inline notes, draft protection and mobile/back behavior.

Teacher benefit: inspect and respond without opening and closing nested popups.

### Phase 3: Make data access match that workflow

Add an assignment/student-scoped detail reader using the existing teacher access
checks. Return only authorized published material, progress/credit metadata,
latest-attempt metadata and applicable submission/feedback. Keep attempt pages and
image downloads separate and lazy. If a backend change is needed, make it additive,
test permission failures and migrate explicitly before enabling the new reader.
Do not deploy database changes as part of this audit.

Route all entry points through the same cache facade. Keep published material at
15-minute freshness, metadata at five minutes and changing results/evidence at
30 seconds initially. Refresh selected work after review actions. Invalidate
affected result/review/note keys without evicting unrelated stable material;
membership/account changes must still retire protected content promptly.

Retain usable cached content during background refresh. Show refresh failures in
the affected section, but never retain content after authorization/session loss.
Show data freshness without implying continuous synchronization.

Teacher benefit: moving between students stays responsive and review actions
update the queue without a full workspace reload.

### Phase 4: Add evidence-driven overview aids

Add clickable assignment summary counts and useful follow-up filters after the
underlying meanings agree. Reuse existing evidence-based help rules. Add a chart
only if it answers a question better than the roster. Do not start with charts,
new scoring algorithms, automatic judgments, or a second annual dashboard.

## Acceptance checks

- 80% on one of two required activities means 40% overall; the untouched activity
  remains visible. Accuracy is separate. Exact item counts require actual evidence.
- All quiz questions answered below mastery does not become verified completion.
- Unverified work and replacement credit are described consistently in Classwork,
  student detail, Students progress and the Review inbox.
- Replacement credit never fabricates target-work counts, accuracy or attempts.
- Missing requirements, missing evidence, zero work and permission failures have
  distinct states. A failed section does not blank unrelated available content.
- Required/optional/reading-only Sparks retain their own measurement/review rules.
- Latest and best evidence remain distinct; legacy partial capture stays labeled.
- Notes remain teacher-only and preserve revisions/drafts. New Spark submissions
  invalidate decisions made against older response revisions.
- Switching students preserves roster filters and scroll; reload/back restores
  selected work; the originating sidebar section remains selected.
- Account, school, class and assignment changes cannot leak cached student data
  or deliver late image/attempt/note results to a different student.
- Warm navigation reuses reads. Attempt pages/images are fetched only when needed.
  A successful note/review save does not refetch unchanged published material.
- Keyboard focus, screen-reader descriptions, narrow layouts and unsaved edits
  are tested alongside the main teacher flows. Existing export/grading contracts
  and published snapshots remain intact.

## First implementation slice

Begin with one student's required activities in one assignment, using the shared
model and existing evidence renderers. Replace the popup, add inline teacher notes
and previous/next navigation, and verify the entry path from both Classwork and
Students. Expand the same component for Spark review rather than building a
separate dashboard implementation for each activity type.
