# Teacher workspace caching

Home, Classwork, Students and assignment Review share the existing server-state
query cache through `services/teacherWorkspaceCache.js`. Freshness depends on the data:

- Assignment details and saved material: 15 minutes.
- Classes, subjects, assignment lists, rosters and class teachers: five minutes.
- Student results, submissions, feedback, progress, grades, student insight,
  paginated attempts, note history, Word Hunt evidence and invitations: 30 seconds.

Simultaneous matching reads share one request. Cache retention is at least as long
as the freshness window. Calendar settings retain their existing cache.

Keys include the account, school, read method, resource IDs and filter options.
The cache is memory-only and uses the existing account/session cleanup. Each
caller receives its own copy, so editing feedback cannot mutate cached data.
Navigation cancellation stops delivery to the old view without cancelling a
shared read needed by another view. Account and school changes reject late data.

Publication, membership and other workspace writes invalidate the workspace reads
and cancel older in-flight reads. Teacher-note saves invalidate the assignment's
feedback, that student's insight and note history, and class progress/grades.
They do not evict published material, rosters or unrelated students' insight.
Assignment Student work also has a Refresh button that bypasses
the freshness window. Failed reads are not replaced with empty student results.

This is not live synchronization. New student work becomes visible on the next
navigation after the freshness window, or immediately when Refresh is clicked.
The browser tests assert that switching between Student work and Details makes
no additional repository reads, while Refresh fetches current results.

The assignment roster and annual student profile obtain the same cached facade
for a teacher manager. Selecting a student or activity in the same assignment
updates only the routed detail panel; it does not reload the roster. Captured
attempts and Word Hunt evidence load when the teacher selects their view.
The existing authorized annual insight reader supplies the selected student's
replacement credit and published content. It is not fetched for every roster
member. Roster bars measure direct work in this assignment; replacement credit is
identified separately in the selected student's activity table.

Student work shows one continuous progress bar split into equal activity segments.
Each segment fills according to that activity's saved work percentage. The bar
fits narrow cells without wrapping or scrolling. The percentage next to the bar
is the equally weighted average of required activity progress, including partial
work. If any segment has unknown progress, the overall percentage is unavailable.
Activity names, percentages and
statuses are available in hover text and the bar's accessible name. Green indicates
verified completion. Amber indicates
partial or unverified work, including all questions answered without mastery.
Accuracy remains a separate measure and never supplies a completion percentage.
Quiz and Synonym & Antonym progress uses answered questions divided by total
questions. Other vocabulary activities use completed items or their saved work
progress score. When no measurable evidence exists, hover text reports the amount
unavailable rather than inventing a percentage. Assignment results include an assignment-scoped,
paginated RLS read of saved activity evidence, cached with the result records.
