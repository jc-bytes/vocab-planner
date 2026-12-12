# Sparks architecture improvements

Started December 5, 2026 from the production source at `e8f1c5330`. Work is in the Sparks checkout at `~/Documents/sparks-relational-rollout`. Use the entries below to resume. Each entry records what passed, what still needs evidence, and where to continue.

## Release baseline

- The coin release replaced the transaction ledger with compact action keys. Production kept 61,524 retry identities and all wallet balances. Allocated coin record storage fell from 22.95 MB to 11.47 MB.
- The last production reading showed 141.63 MB across the shared database, with 67.44 MB in Sparks progress receipts. The 90-day receipt prune and confirmation compaction jobs reported successful runs.
- The application still reads the empty cloud coin history. Production had 121 non-extension public functions executable by authenticated accounts, including multiple generations of some interfaces.

## Work and acceptance

| Area | Acceptance | Status |
| --- | --- | --- |
| Wallet | Server owns eligibility. Current browser consumes the explicit decision. Old clients and browser caches recover correctly. Duplicate awards and paid Arcade sessions stay protected. | Implemented |
| Progress receipts | Document operation lifetimes. Reduce storage against an unchanged workload. Compare exact replay inside the retry window and test offline recovery and final evidence at expiry. | Implemented and measured in fixtures |
| SQL | Keep complete active definitions and a callable inventory. Compare fresh-install and upgrade definitions and grants. Identify real callers before retiring an endpoint. | Clean replay and staged upgrade compared |
| Arcade source | Remove unused imports and binary build dependencies from the checkout. Verify the packaged registry and assets. | Implemented |

## Recovery notes

Start from the branch shown by `git status -sb`. The old production source and its backup are independent of this work. The local database validation workspace is recorded in `/tmp/sparks-architecture-validation-current`. It can be recreated from tracked migrations. No hosted changes have been made by this work.

To rebuild the two imported games from source, restore the historical pinned tool into a local checkout. The Sparks web and desktop builds consume the checked-in runtime files and do not run these upstream build scripts. Run these commands from `apps/sparks` as needed:

```sh
git restore --source=e8f1c5330 --worktree -- js/games/the-maze-of-space-goblins-main/closure/closure.jar
git restore --source=e8f1c5330 --worktree -- js/games/js13k2021-main/tools/shader_minifier.exe
```

## Checkpoint after implementation

- Arcade source cleanup removed 10 tracked files, 41,113,923 bytes. The packaged build passed the 20-game registry, seven lazy canvas bundles, offline precache, and 30 MB delivery budget. The web/desktop package measured 21.9 MB. The missing production configuration in the first build was resolved for this local check with `ALLOW_MISSING_SUPABASE_CONFIG=1`.
- Welcome eligibility now comes from one SQL rule used by both the account snapshot and the locked claim. The browser stores a wallet update timestamp. An old local history is read once for its latest timestamp, then dropped on the next save. Database deployment must precede web deployment. Already cached clients still make valid requests and server-side duplicate protection applies.
- Keep processed coin action keys, welcome status, and paid Arcade recovery details for the account lifetime. Existing clients can send a late event with no trusted age. Purging those keys on a clock would reopen a debit or award. The compact table is the durable proof and cascades when the account is deleted.
- Versioned activity saves now retain one exact response for the outer request where they previously stored both an intermediate and final response. Replaceable checkpoints still store no receipt. The matched first-save fixture used 736 row bytes for the versioned flow and 1,053 for the legacy flow. This measurement excludes indexes and uses the test fixture's payload. Replays, conflicts from a second device, grading, and frozen attempt evidence passed. Historical receipts use the existing maintenance schedule.
- Ordinary activity replies are exact until the 7-day compaction boundary. The marker protects the operation and returns current progress through day 90. After expiry the durable version or finished result handles late versioned retries. Other progress receipts keep their existing 90-day policy. The old unit-work receipt is already a small acknowledgment. The current draft writer uses versioned work records. Historical unit-work receipts can age out through the existing job.
- The initial maintenance budget is 100 MiB allocated across progress receipts and markers. Run `psql -X -v ON_ERROR_STOP=1 -f supabase/snippets/progress_receipt_storage_budget.sql` on a real term fixture and in production using a read-only connection. Review the allocated total, seven-day arrival count, and expired backlog. Measure again after the next busy term. This budget is an operational threshold, with no effect on student saves.
- The effective SQL reference covers 22 wallet and progress functions. The callable public inventory lists definitions, owners, privileges, and literal source hits. A dash means the literal scan found no current source match. Dynamic calls and cached or desktop clients still need investigation before retiring a grant. The validation workflow checks the reference against a clean migrated database. Use `node scripts/check-database-function-contracts.mjs --write` after an intentional contract change. The script uses local `PG*` connection settings or `SPARKS_TEST_DB_CONTAINER`.
- Production remains on the prior release. Before promotion, verify on a fresh PostgreSQL 17 Supabase stack and an upgrade from a current backup, compare the installed function definitions and grants, run the release workflow, and apply the database migrations first. Preserve the final test and publication evidence in this log.

## Verification and production differences

- The unit suite passed 1,840 tests. The first browser run stopped when a build required Supabase configuration. The rerun uses the disposable validation stack's URL and publishable key. Its log is `/tmp/sparks-architecture-browser-checks.log`.
- The full migration replay and staged upgrade matched 481 effective function definitions, owners, and grants in embedded PostgreSQL. Both migrations also applied on the local Supabase PostgreSQL 17 validation stack. The database harness passed initial eligibility, a zero-balance returning student, concurrent welcome claims, and paid Arcade recovery after receipt deletion.
- The read-only budget query measured 65,396,736 allocated bytes across the receipt and marker relations in the December 5 restore. It reported zero rows beyond retention. The restore predates some background compaction, so its row distribution differs from the live snapshot in the audit.
- The restored production catalog has two extra public functions that do not occur in the tracked app source or migrations: `save_library_topics_v1(uuid,text,text,text[],integer)` and `save_teacher_quiz_draft_v1(uuid,text,jsonb,integer)`. The 119 shared public function definitions matched. Effective anon and authenticated execution matched for all 119. Hosting grants the service role additional access. The two extra routines were traced to archived migrations in the follow-up below.
- The initial 152-migration Supabase replay, followed by its upgrade, matched a separate 154-migration replay across 481 application functions. The upgrade catalog is `/tmp/sparks-architecture-upgrade-catalog.json` and the clean stack location is in `/tmp/sparks-architecture-clean-current`. Run the same catalog command with `SPARKS_TEST_DB_CONTAINER=supabase_db_sparks_architecture_clean_validation` and compare it to the upgraded catalog. The effective catalog comparison uses `--catalog`; the committed wallet snapshot and callable list use the default check mode.

## Migration history recovered from the production backup

The December 5 database dump records four migrations absent from the published source tree. The previous release staging copy contained the original SQL. The backup's recorded statements were used to verify and reconstruct the files, preserving the recorded versions so an already upgraded database will not rerun them.

| Version | Owns |
| --- | --- |
| 20261114220000 | School library topics table, permission policy, and save RPC |
| 20261115150000 | Grade-specific Spark questions, published content, and grading |
| 20261115163000 | Question-count rule for Spark response submissions |
| 20261116010000 | Teacher quiz draft table, permission policy, and save RPC |

The repository now includes every migration version recorded in that backup. The restored topic and quiz tables had 445 records and one draft respectively. The callable inventory now includes 121 public routines. A clean replay of all 158 migrations and a replay that applied the two new migrations as an upgrade matched 487 PostgreSQL application function definitions, owners, and grants in the embedded database. An explicit test selected the correct grade's Spark questions. The 17 focused tests passed after restoration.

Continue from the committed files. Keep the database upgrade ahead of the web publication and confirm the production migration list before shipping. The full browser suite needs a healthy isolated Supabase stack. The configured rerun reached the authenticated student-class-selector fixture, where PostgreSQL canceled the seed statement on timeout. The browser checks before that point passed, including the worker lifecycle and 13 HTML game sandboxes. Native clean Supabase replay of the final 158-file chain and live term measurements remain production acceptance items.

The two new migrations also passed a rollback rehearsal against the December 5 production restore. Fingerprints matched for all 238 wallet summaries, 61,524 coin actions, 107,025 progress receipts, 8 attempts, 445 topic records, and one quiz draft. The rehearsal rolled back both function replacements. Production has received no writes from this work.

The final unit run on the restored 158-file chain passed all 1,840 tests. A retry of the authenticated browser check against the explicitly isolated validation stack reached student sign-in, where the local Supabase gateway returned HTTP 504 before the changed wallet request ran. The log is `/tmp/sparks-architecture-class-selector.log`. The checked-in SQL reference also includes complete bodies and grants for all 121 callable public routines.

The wallet and public SQL references also matched the final 158-migration replay after sorting catalog entries independently of database collation. The comparison now yields the same files in the native and embedded test environments.

The final full-stack local run did not reach release acceptance. A clean Supabase attempt reached migration replay but reported unhealthy Realtime, Storage and Postgres Meta services. The last isolated retry stalled during schema initialization and was stopped. For the next native replay, use a disposable workdir with distinct ports. If only checking the SQL catalog, exclude the ancillary services using the names reported by the installed Supabase CLI, then run the contract check against the validation container. Use the full stack for signed-in browser checks. Keep the untouched December 5 dump as the rehearsal baseline.

## Live receipt verification, December 5 at 8:14 p.m. Panama time

- The linked Supabase CLI connected with its existing credentials and ran the read-only capacity report. A separate read-only Management API query returned the same figures. The earlier connection failure did not recur during this audit.
- Production allocated 67,436,544 bytes for receipts and 5,611,520 bytes for confirmation markers. The combined 69.66 MiB was within the 100 MiB budget, leaving 30.34 MiB. There were 82,968 receipts and zero receipts or confirmation markers past the 90-day threshold. The past seven days added 472 unit-work receipts and 20 Arcade-minute receipts. The most recent runs of both the progress-history prune and the activity-confirmation compaction succeeded.
- Production was still serving source `e8f1c5330` from Pages commit `30b5169f`. The live student and teacher pages, service worker, and vocabulary manifest matched the validated artifact byte for byte. The four recovered historical versions were already recorded in production. The newest applied version was `20261205163834`. The two follow-up candidate migrations are pending deployment, so this measurement is the pre-release baseline for the new single-receipt behavior.

## Production migration deployment, December 5 at 8:23 p.m. Panama time

- Applied `20261206005004_own_welcome_bonus_eligibility.sql` and `20261206005332_use_one_receipt_for_versioned_activity.sql` with the linked CLI after verifying a fresh backup. The backup and evidence are in `~/.local/share/sparks/backups/20261206T012050Z-welcome-receipt-production/`.
- Production history records both versions. All four affected database function definitions match the checked-in references. Students can use the public wallet endpoint while the direct eligibility helper remains private.
- The live test called production functions as an authenticated synthetic student, inside a transaction that rolled back. A new wallet qualified, received 100 coins once, and returned the same reply on replay. A returning wallet with zero coins remained ineligible. The first retained versioned save wrote one activity receipt. Replaying it returned the original accepted progress without adding a receipt or awarding coins twice. A separate live read confirmed zero remaining probe users or schools.
- This deployment covers the two database migrations. The published web client still serves the prior release. Post-deployment receipt growth remains to be measured under ordinary classroom use.

## Web deployment and live verification, December 5 at 9:26 p.m. Panama time

- [Validation run 47592983546](https://github.com/jc-bytes/vocab-planner/actions/runs/47592983546) passed on attempt 2 after attempt 1 timed out during Ubuntu package installation. GitHub `main` fast-forwarded to the validated source `dc624b19e897036e80536628638c3e6bc509c3c9`. [Promotion run 47597871389](https://github.com/jc-bytes/vocab-planner/actions/runs/47597871389) verified the hosted RPCs and deployed Pages commit `ac6b6fcf81093c88c29ac166d4314b3dbb367b5d`. All 781 files in the validation artifact matched production byte for byte.
- A temporary student signed in with a zero-balance wallet and received 100 welcome coins. Completing four Flashcards questions produced one activity attempt, one versioned receipt, and zero nested receipts. Replaying the browser request returned the original accepted progress at revision 1. The wallet stayed at 160 coins after the activity reward and replay. The teacher's Review view showed the activity complete with a score and accuracy of 100.
- Reloading the completed Flashcards route restored the completed view and kept the balance at 160. The reload also created a second completed attempt with its own receipt. The first save and its exact replay still shared one receipt.
- Signed out the temporary student and teacher and removed the synthetic school and both accounts. A separate production query confirmed zero fixture users or schools. The post-release receipt audit measured 69.66 MiB against the 100 MiB budget, with zero receipts or markers past retention. Storage growth through a busy term remains unmeasured.

## Completed activity reload fix

- The activity launcher requested a fresh verified attempt before Flashcards restored its board. Flashcards reported the restored completion, which saved a second attempt and receipt.
- The launcher now checks the confirmed result before starting a legacy activity attempt. Students can review completed Flashcards, or open the saved result for another activity and choose to start a new round. A checkpoint from another attempt still opens for editing. This is a web client change.
- The local browser regression reproduced the duplicate requests before the fix. It now verifies zero attempt starts and saves when opening, reloading, or reviewing completed Flashcards. It also checks that a finished Quiz opens without writes, an explicit retry starts exactly one attempt, and an unfinished checkpoint opens for editing. The source and built browser checks and all 1,840 unit tests passed.
- The [validated release](https://github.com/jc-bytes/vocab-planner/actions/runs/47600117704) was [published](https://github.com/jc-bytes/vocab-planner/actions/runs/47603679646) from source `278c271ad`. All 758 files in the artifact matched production. A synthetic student completed Flashcards, then reloaded the activity. The exact database records matched before and after reload, with one finished attempt and one activity receipt.
- The live run also revealed that a compact Flashcards result can retain accuracy evidence without the full card board. On reload, the completed outcome showed an unanswered first card. The browser regression now exercises the compact result, and the follow-up restores it as a completed, read-only set.
- [Validation run 47603995460](https://github.com/jc-bytes/vocab-planner/actions/runs/47603995460) passed all 71 steps for source `535f8d850`. [Promotion run 47608482600](https://github.com/jc-bytes/vocab-planner/actions/runs/47608482600) published Pages commit `81e5f0d4398c73b8c756c8dddf319a24f7f93e49`. All 758 validated files matched production.
- The same synthetic completion reopened with all four Flashcards marked complete. Two reloads and reviewing a previous card preserved the exact original attempt and receipt, score of 100, progress revision of 1, and balance of 160 coins. Signed out, removed the synthetic school and both test accounts, and confirmed zero remaining fixture users or schools.

## Architecture recheck and year-end forecast

- The live database had 158 migration versions, matching the repository count. Receipt and marker allocation was 69.66 MiB of the 100 MiB budget. The receipt table alone accounted for 61.8% of allocated public and private table space. The latest prune and compaction jobs succeeded, with zero expired receipts or markers.
- The regrade is Database B+, Application architecture B, and Release engineering B+. The wallet owns eligibility on the server, and CI verifies 121 public routines against a clean migration replay. The SQL history still includes 25 uses of installed function definitions. The additional file is a restored historical migration. A busy-term workload and production-shaped browser coverage remain part of the path to A.
- For the trimester forecast, retain anonymous workload totals and a small set of anonymized examples for grades, feedback, and saved work. Use those to size a fictional test trimester with a busy submission week and offline retries. The year-end inventory was read-only. No year-end records were removed.

## December 6 replay of the real third trimester

- Used the November 25 and December 2 backups. Matched the receipts across the two archives, excluded paired internal receipts, and replaced account and assignment identifiers. The replay preserved nine classes, 149 used vocabulary assignments, the activity mix and outcomes, and event order in 442 occupied 15-minute windows through December 1. Older unit-work acknowledgments omitted the original draft and assignment. Their timestamps were retained and the draft was reconstructed for the most recently observed assignment.
- Used the current write code and verified database function definitions for release `535f8d850`, on a disposable native PostgreSQL database. The accelerated run presented 178,546 events and accepted 178,339. It saved 101,300 draft updates into 2,434 current drafts, recorded 7,009 finishes, and created 51,642 activity receipts. Twenty starts hit current prerequisite checks, 186 dependent events had no accepted start, and one finish was already covered by the current attempt.
- Replayed the busiest recorded minute, November 19 at 11:59 a.m. Panama time, at its original pace with synchronous commits. All 546 events across 19 students passed. The local database handled 95% of draft writes within 10 ms and 95% of activity progress writes within 13 ms. The database timings exclude hosted network, browser rendering, and file storage.
- Before cleanup, receipts and confirmation markers allocated 51.1 MiB against the 100 MiB budget. In a separate copy, applied the seven-day cleanup using the archived receipt dates. The cleanup compacted 50,978 receipts into confirmation markers and left 664 full receipts. The combined tables occupied 10.7 MiB after a local table rewrite. Attempt, grade and draft fingerprints were identical before and after maintenance. The packed size measures the retained data in the test. Ordinary maintenance can leave space allocated for reuse.
- Verified that the compiled Pages release reopened a completed Flashcards board from the replay database. Reloading initiated no activity write and preserved the attempt and receipt counts. The archive ends in a partial week 12. Arcade purchases, the newer published learning activities, and real Wi-Fi reconnection behavior require separate coverage. The test used anonymized boards and did not measure production storage or modify hosted records.

### Arcade and upload replay

- Extended the same third-trimester trace through December 1 to 183,268 actions across 479 occupied 15-minute windows. The published build's write code and database routines accepted all 4,110 paid Arcade minutes and 360 saved leaderboard records. For Arcade purchases, restored each recorded pre-purchase balance so the current code could apply and check the original one-coin charge and 60-second debit. The score archives preserve leaderboard entries rather than a record of every game played.
- Verified all 2,859 files in the December 2 backup against its manifest. Replayed the 250 trimester files, totaling 546,940 bytes, with the original WebP bytes and anonymized assignment paths. The current Word Hunt upload method wrote through a local file adapter and the database enforced the current authenticated Storage rules. All 250 files matched the original checksums on readback. The other 2,609 files predate the replay period, including 14 classroom scenes. The archive only preserves the available versions of uploaded files.
- After applying the normal receipt compaction at the end of the replay, the local database measured 104,453,823 bytes. Together with the uploaded files it measured 105,000,763 bytes. Compaction preserved all 4,110 Arcade purchase receipts and left the classroom attempt, draft, and result checksums unchanged. The earlier classroom-only replay reached 89,978,559 bytes after compaction. The local forecast starts with a clean database and does not include prior-year records or hosted service overhead.
- The December 2 production snapshots use the same two storage categories. Before the year-end cleanup, the database measured 405,752,979 bytes and files totaled 8,932,662 bytes. After cleanup and compaction, the database measured 152,423,571 bytes and the files still totaled 8,932,662 bytes. The production snapshots include earlier school work.
