# Sparks deployment and final audit scores, 2026-10-27

The audited application and eleven database migrations are deployed. The confirmed preview-content injection found during live verification is repaired and deployed too. GitHub Pages reports built; deployment 7351747554 reports success for merged commit `bfe39eb6c7cc0cebfa6cf15c541bc6c77f86ee09` at 2026-10-27 06:15:57 UTC.

Live site: https://jc-bytes.github.io/vocab-planner/

## Final scores

These are evidence-backed half-point bands, not a claim of a perfect system. All urgent/high application findings identified in this pass are repaired. Auth configuration advisories and unmeasured operational acceptance remain explicit below.

| Category | Score | Evidence and remaining limit |
| --- | ---: | --- |
| Modularity | 9.5/10 | Explicit feature ownership, private save coordinator and narrow grouping/material interfaces. Some composed Manager/prototype structure remains. |
| Maintainability | 9.5/10 | Owned recovery and mutation contracts, reproducible regression controls and matching source/build validation. Compatibility/context-bound helpers remain. |
| Simplicity | 9/10 | Removed exposed save state, unnecessary grouping descriptors and discarded row cards. Distinct actor/document/navigation/receipt lifetimes still require separate ownership. |
| Efficiency | 9.5/10 | Grouping helper calls fell from 4,757 to 896. Initial delivery is 188.2/210 KiB student and 161.1/180 KiB teacher gzip, preserving over ten percent headroom without raising limits. |
| Scalability | 9/10 | Bounded projections, reused aggregates and cached invariant identity have SQL/SDK equivalence coverage. Sustained school-scale production capacity remains unmeasured. |
| Reusability | 9.5/10 | Shared grouping/filter ownership and prepared material frames; normal and preview Crossword use the same text-only renderer. Some placement helpers retain composed context. |
| Reliability | 9.5/10 | Source/compiled/SQL/SDK/cross-browser/recovery checks and strict live artifact verification pass; confirmed preview injection is closed. Authenticated classroom and physical-device acceptance remain manual. |
| Developer experience | 9.5/10 | Full release and CI reach required checks, reject DB warnings and verify artifact identity. Integration still requires database infrastructure and a substantial browser matrix. |

## Published source and validation

- Audited release PR26: https://github.com/jc-bytes/vocab-planner/pull/26
- Artifact promotion repair PR27: https://github.com/jc-bytes/vocab-planner/pull/27
- Preview security repair PR28: https://github.com/jc-bytes/vocab-planner/pull/28
- Final validated application commit: `1c0964efaf05fa1ea1aaf612b7e122b119a17c6f`.
- Final full Linux release run: https://github.com/jc-bytes/vocab-planner/actions/runs/40456164107
- Final exact-artifact promotion: https://github.com/jc-bytes/vocab-planner/actions/runs/40459852498

The full release run passes 1,585 portable tests with zero failures/skips, every source and compiled browser gate, eleven actual database rehearsals, authorization acceptance, dependency audit, Firefox/WebKit, responsive layouts, strict DB lint/advisors, worker upgrades and packaging. The prior complete local `npm run test:release` also exited zero. The final preview patch additionally passes independent review, the source and compiled two-layer security gate, normal preview activity/scoring/export/retry/storage checks and thirteen compiled preview widths including 320px. Previous source/built presentation comparisons had zero differences across 182 snapshots in each mode.

Promotion verifies a successful validation run and identical application/public source trees. It publishes that artifact without rebuilding it, refreshes actual hosted immutable assets and enforces the unchanged 30 MB cap. Only redundant main runs triggered by these merges were canceled; the validated run and promotion checks were not bypassed. The original dirty project checkout was preserved; release work used this isolated managed checkout.

## Hosted database

Supabase project `ifofhiypzffruzhiukst` received exactly eleven audited migrations through the normal linked migration push. No seeds, migration-history repair or hosted reset ran. Migration history has zero mismatches. Hosted schema lint and RLS/database advisories have no findings. All nine required owned RPC signatures reject anonymous execution, including the final pre-publication gate.

Schema-only before/after comparison records exactly five changed existing functions, eleven added functions and eight changed policies, with zero unexpected existing-function changes. No Edge Function source change required deployment.

Two separate hosted Auth settings advisories remain: `auth_leaked_password_protection` and `auth_insufficient_mfa_options`. This release preserves billing and sign-in policy. References: [password security](https://supabase.com/docs/guides/auth/password-security) and [MFA](https://supabase.com/docs/guides/auth/auth-mfa).

## Final live verification

The unmodified strict hosted verifier passes all 698 deployable current-file SHA256/MIME/HTTP checks, complete manifest/lazy edges and 103-file student offline coverage, CSP on all four HTML entries, and twelve fresh live landing/student/teacher Chromium samples at 320/390/768/1280px. Layout containment, controls and WCAG 2/2.1 AA Axe checks pass.

The live synthetic preview test independently passes literal hostile clue rendering with CSP bypassed and inline-handler blocking with CSP enforced. It also verifies normal Crossword/Flashcards, ephemeral preview progress and parent storage preservation. Its parent shell is a controlled fixture; child preview documents and modules come from the deployed site. It attempted zero backend reads or writes. This is deployed code acceptance, not an authenticated teacher/student account test.

The downloaded CI artifact matches the independent local Node22 build for every deployable stamped file. The pinned official Pages action excludes hidden build metadata and eight bundled-game source metadata files. The verifier uses a recorded packaging view of the local manifest/stamp only after all 698 packaged public bytes match; it does not invent or substitute a runtime asset. Final input digest: `3694463dd75e7350c6875e17079c21ff7ce70c606771fe1e778a7cd3e8d4dc59`.

The initial strict verification failure and harmless local security reproduction remain preserved separately. The final strict run has no waived CSP finding.

## Evidence

- `/tmp/sparks-preview-security-ci-success.log`
- `/tmp/sparks-preview-security-promotion-success.log`
- `/tmp/sparks-hosted-final-verification/report.json` and twelve public screenshots
- `/tmp/sparks-live-preview-security-final.log`
- `/tmp/sparks-live-preview-security-final-used.mjs`
- `/tmp/sparks-preview-security-artifact-parity.json`
- `/tmp/sparks-preview-content-security-red.log`
- `/tmp/sparks-preview-security-portable-final2.log`
- `/tmp/sparks-preview-security-compiled-final2.log`
- `/tmp/sparks-preview-security-layout-compiled-final.log`
- `/tmp/sparks-deploy-database-apply.log`
- `/tmp/sparks-deploy-migrations-after.log`
- `/tmp/sparks-deploy-lint-after.log`
- `/tmp/sparks-deploy-advisors-after.log`
- `/tmp/sparks-deploy-schema-comparison.json`

## Remaining acceptance

The user will test signed-in teacher/student workflows, especially the original assigned Flashcards failure, saved progress after reload and teacher activity previews. Public browser checks use emulated dimensions and do not establish physical classroom-device acceptance or sustained production load. These limits are why the scores remain 9–9.5 rather than unsupported tens.
