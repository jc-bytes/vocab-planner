# Sparks branch reconciliation, 2026-11-03

Baseline: local main `9933df9a6a0f2d1bab5013cc96a78c20485b6d83`, including upstream main `a9ea9ec0d3ee869e63abd8e46b5fcf8b417ee06a`. Work was performed in an isolated sparse worktree. The active curriculum/app checkout, its branch and index were left alone.

## Library views

Preserved source: `codex/preserve-library-views-20261103`, commit `fd39a4bb3f2e8dc7e0f58d33e3ac0c8473272a7a`.

The branch's shared vocabulary cards, activity flow configuration, student Spark reader and teacher Spark library methods already exist in main. Current main additionally has shared material actions, search/grade/trimester filters, render ownership guards, lazy loading and an isolated iframe preview that runs actual student activities. The preserved draft uses older inline controls and a descriptive preview dialog. Keep main's implementations rather than replacing these files with the older draft. Browser regression coverage exercises teacher/student libraries, material actions, previews and class-scoped student views. Record the branch as reconciled with a merge that retains the current tree.

## Units flow

Preserved source: `codex/preserve-units-flow-20261103`, commit `e4025018076896847d4c93e557647f42b10c8071`.

Main already redirects the former Classes route to Units, provides class-scoped Units and Sparks, and includes the access-screen styling. The active `StudentClassSelection` and `StudentActivityVocabularyData` path remembers selection per account and school, handles invitations, and guards async work against account/school changes. The draft implements an earlier picker in the legacy `studentAssignedVocabulary.js` helper. Do not restore that old loading path or replace current fixtures with stale versions. Keep the current selection, routing and invitation implementation. Record this branch as reconciled while retaining the current tree.

## Completion board

Preserved source: `codex/preserve-completion-board-20261103`, commit `6bd3b1995b1fe460ee712c0bdcfd111090109f5b`.

Port the ready completion rules from this branch and its ancestor `9e215bd43ec65531c428c341c5b923f6bc536a8b`:

- A verified score alone does not finish required work. Require an explicit verified completion flag in the student insight and roster models.
- Invalid published requirements remain unavailable. Preserve explicit empty requirements and deduplicate valid entries.
- Optional and reading-only Spark checks are known requirements with no mandatory submission. Unsupported or absent check modes remain unavailable.
- Retired weekly sets do not make the active roster's requirements unavailable.

Five preserved regression cases failed against the baseline and pass with the port. Keep the current teacher navigation, class context, loading/cancellation guards and student runtime. The preserved source remains available on its original branch.

The class-wide board, single-vocabulary completion report, scoped roster-summary RPC, school-time editor wiring and assigned Home redesign remain deferred. Their source spans new database reads/migrations and older workspace/navigation code. They need a separate integration with the current normalized progress model, owned disposable database acceptance, pagination/authorization checks and current class-workflow browser checks. No database migration from this branch is included, and this reconciliation does not claim those features are shipped. Do not mark the whole completion branch merged: only its independently verified model fixes are ready.

## Validation and scope

Run the portable tests, catalog validation, source browser regression suite and official production web build. Results and any limitations are recorded in the local reconciliation receipt. No push, deployment, hosted data write or private configuration change is part of this work. Preserved branches and prior review evidence remain intact.
