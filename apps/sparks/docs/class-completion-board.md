# Class completion board

Open a class in **Classwork**, then choose **Completion board**. The selected class determines the school year. Filter by material kind, assignment title or release period. Date fields and displayed times use the school's timezone, with America/Panama as the fallback.

## Scope and counts

The screen requests 25 students and five assignments at a time. Both dimensions have independent pages and total counts. The server caps requests at 100 students and ten assignments. Active students with no attempts appear as not started.

Vocabulary requirements come from the immutable published material version. A score of 100 does not imply completion: required activities need an explicit verified completion flag. Optional work does not fill required work. Missing or malformed requirements are unavailable, while an explicit empty requirement list means no required work.

Reading checks use the same required/optional/reading-only rules as student insight. Teacher review applies only to the current response revision. Scheduled, withdrawn, retired and historical work keep their lifecycle labels and do not enter current-work totals. Closed unfinished work stays pending. Totals cover the displayed assignment page; unavailable requirements never become a zero-work success.

An incomplete response is rejected before drawing the matrix. A page made unavailable by a roster or assignment change offers its Previous control and says the page is unavailable. It does not incorrectly report an empty class or an impossible count range.

## Student drill-down

A cell opens the existing student's Assigned work tab focused on that assignment. The profile still validates current class enrollment. The link records the school, year, assignment and local return route. Back restores the board's material/search/period filters and both page positions. Reload keeps this context through the normal teacher URL contract.

Return links are restricted to local teacher routes and are discarded after a school change. Report requests and late profile responses retain the current account, school and navigation ownership checks. The private Student Progress feature exposes only a frozen navigation snapshot to the shell; the shell does not acquire its mutable data state.

## Database and delivery

`20261207173417_teacher_class_completion_board.sql` adds a stable read RPC. Its public entry point runs as the caller. The private implementation derives access from `auth.uid()` and current teaching-class ownership, uses an empty search path, and restricts execution to authenticated callers. The matrix contains published requirement metadata, verified progress and review state. Student answers, assessment keys and private teacher notes stay behind authorized drill-down reads.

The migration does not rewrite assignments, progress or historical records. It is byte-for-byte identical to the draft already exercised in a disposable schema with the local definitions and ACLs. No shared or hosted database was migrated during this task. Apply this migration to the hosted database before publishing a site build that includes the board.

The preserved board module was adapted to current main's class selector, lazy workspace and private Student Progress feature. Older Home, date-editor and unrelated report experiments remain available on `codex/preserve-completion-board-20261103`; they are not required to open or use this board.

## Verification

Use `npm run test:vm-free` with the VM stopped. It runs portable tests, catalog validation, the official credential-free web test build, worker recovery and the source browser checks that use test transports. The board browser scenario covers paging, filters, school-time bounds, invalid periods, reload, focused student work, exact return state, responsive containment, literal titles, incomplete reads, out-of-range pages and late responses after leaving.

Use `npm run test:completion-board:database` when local services are available. It clones schema definitions and their original owners/ACLs into a disposable database, applies the migration there, tests teacher/school isolation and canonical completion facts, and removes the database. This gate is registered in both the release command and CI.

Before the VM was stopped at the user's request, both original Auth browser checks passed after recovery of the dead VM. The initial board database rehearsal also passed: 100 students, 243 assignments, a bounded 1,000-cell response, about 139 ms including Docker/psql overhead and 34 ms reported by PostgreSQL. Later source and browser verification runs without a VM. The expanded database comparison and database advisors must be rerun with services available before release; they were not silently replaced with browser fixtures.

These are local validation results. Hosted operation, device acceptance and publication remain separate.
