# Vocabulary quizzes

Quizzes are tools within a vocabulary, not a separate teacher navigation section.

- Create Quiz opens the builder using the current vocabulary.
- The vocabulary's Quizzes tab lists its saved drafts and offers New quiz.
- Each quiz keeps its own vocabulary snapshot, questions, and settings. Editing a vocabulary does not change an existing quiz.
- Create version, available in Details and beside each saved quiz, copies the current questions and settings into an independently editable Version B, C, and so on. It never regenerates the source quiz. Rename the copy through its quiz title.
- The Sparks tab filters questions by grade and the vocabulary's subject. Select individual multiple-choice or written-response questions, choose their points and whether to include the reading, then add them. Questions and readings are copied into the quiz; later Spark edits do not change them. Already-added questions are disabled in the picker, and imported questions can be removed from the live page.
- Imported Spark questions do not consume vocabulary-generation capacity. Vocabulary count edits and regeneration leave them unchanged. They are included in separate-tab preview and Word export, with each passage printed once per consecutive Spark section.
- Back and Close return to the vocabulary's Quizzes tab.
- Quiz editing keeps Library selected in the teacher sidebar.
- The compact toolbar and settings tabs stay fixed. Settings and the live document scroll independently.
- The live document stays beside the controls. Questions can be dragged or moved with their arrow buttons directly on the page, and section moves update the document without reshuffling question content.
- Counts are capped by usable vocabulary items, with the maximum shown beside the count. Each type draws from a shuffled source-word pool without replacement; repeating a section shares that type's remaining budget rather than duplicating questions. Words may still recur in answer choices or in different question types. Select-all questions use distinct correct-answer groups anchored to those source words.
- Synonym/antonym questions require recorded word relations. Select-all choices and correct answers must fit the available vocabulary. Grid puzzles use single A–Z words of at most 15 letters, with the existing 15-word word-search and 8-word crossword limits; counts reflect words actually placed.
- Count edits update only their section: increasing a regular question count adds questions, and decreasing it removes the excess. Points edits change scores without reshuffling content. Matching/puzzle size edits and select-all answer settings rebuild only the affected section. Adding or removing a section leaves the others untouched.
- Each section has a regenerate button that replaces only its own questions, keeping its count and points. It is disabled for empty sections.
- Each question has a regenerate button on the live document. It keeps its position and points and leaves other questions unchanged. Unused source words are preferred; when all are used, the same word may recur. Matching and puzzle buttons replace that entire matching exercise or puzzle.
- Pages are filled using rendered content bounds, keeping each section heading with its first question. Puzzles start on a new page only when they do not fit. Short-answer writing space and room for an unsplittable question can still leave some whitespace.
- Preview, Word export, and closing the editor apply pending section edits before taking the snapshot or saving. Only the explicit Regenerate whole quiz button reshuffles every section.
- Opening a draft whose section counts exceed the available content clamps the counts and regenerates only the affected sections. Drafts within those limits keep their edited questions.
- Preview opens a read-only snapshot of the current quiz in a separate browser tab, including unsaved changes. It does not regenerate questions, change the draft, or write to the backend. Open Preview again after editing to see the latest version.
- Preview scaling follows the available width without regenerating questions or changing the printed page size.
- Existing Word export remains unchanged. These printable quizzes do not create Classwork assignments.

Drafts are saved locally first, scoped to the signed-in teacher and school, then synced to private account storage. The save status distinguishes account-saved, saving, browser-only, and conflicts. Existing account-scoped browser drafts are uploaded without changing their snapshots. Unscoped legacy drafts are not imported across accounts.

Account storage requires migration `20261116010000_teacher_quiz_versions.sql`. Until it is applied, or while offline, drafts remain available in this browser and the status reports that account saving is unavailable. Retry save reconnects without discarding local work. Clearing browser storage before account saving succeeds can still remove unsynced work.

Each account save checks the last server revision. If another device has changed the same quiz, its account copy is not overwritten. The local edit remains available, and Create version saves it under a new identity. Quizzes are private to their teacher within the selected school; other teachers and students cannot read or write them.

New quiz editor links use `#/teacher/vocabulary/editor/:vocabularyId/quiz?draft=:quizId`. Local-copy links also include `copy=local`. The previous `#/teacher/quizzes` picker link redirects to Library. The old quiz-editor link can still restore the account's active draft.

Verification covers multiple quizzes, versions, vocabulary separation, old draft preservation, source snapshots, grade-specific Spark imports, Word export, account recovery, refresh, Back and Close, small viewports, and the absence of unrelated backend writes. Isolated Postgres checks verify owner/school policies and revision conflicts; browser workflow tests use a fictional backend, not the hosted database.
