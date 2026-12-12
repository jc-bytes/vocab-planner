# Sparks UI/UX Principles & Quality Standards

This document is the living UX reference for **Sparks** (`apps/sparks`). Use it when designing new screens, auditing existing pages, or cleaning up UI friction across both the **Teacher** and **Student** apps.

It combines:
1. Five neuroscience/psychology UX principles (Cross-Modal Perception, Habituation, Predictive Processing, Occupied vs. Unoccupied Time, and Hick's Law).
2. Direct visual and layout standards from live Teacher/Student reviews.

---

## Core Design Philosophy: Self-Evident Over Self-Explaining

> **If the interface is clear, it should not need to narrate where you are or explain how to use itself.**

* Let the **active layout, controls, and context** be the guide—not stacked headings and helper paragraphs.
* Never repeat the current section name three times (sidebar → top bar → big page heading → explanatory sentence) before the user reaches the first useful control.
* Keep **consequence warnings** (e.g., *"Editing a Library item won't change already-assigned copies"*) at the **moment of action** (inside the editor/publish/confirmation step), not permanently squatting at the top of browsing screens.

---

## Part 1: The 5 Neuroscience UX Principles Applied to Sparks

### 1. Cross-Modal Perception — *Tiny sensory details define perceived quality*
People subconsciously judge the quality of a product from small, cohesive micro-details (like the weight of a door closing, crisp tactile clicks, smooth motion, and spotless visual craft).

* **Target for Sparks:**
  * **Unified visual polish:** Every surface, modal, popover, button, and table must respect the semantic theme (`css/theme.css`). Zero mismatched inline styles (e.g., fix the white light-mode gift-coin popup in `js/student/studentCoinNotifications.js` that clashes with the dark Celestial theme).
  * **Cohesive product identity:** Align visible titles, copy, and branding consistently around Sparks rather than mixing legacy `"Vocabulary Master"` labels where student/teacher copy is visible (while respecting release packaging rules in `ARCHITECTURE.md`).
  * **Tactile micro-interactions:** Give primary controls crisp press (`:active`) feedback and intentional motion curves instead of flat/generic transitions. Respect `prefers-reduced-motion`.
  * **Meaningful reward moments (Student):** Make completing an activity, finishing a Spark, earning coins, or leveling up feel genuinely rewarding—smooth XP bar fill, animated counter increments, and coordinated Ember reactions, plus optional classroom-safe micro-sounds / mobile haptics (muted or toggleable cleanly).

### 2. Habituation (Sensory Processing) — *The brain tunes out anything that never changes*
Users go "blind" to static layouts and repeated banners. Products feel alive when freshness and progress are visibly reflected.

* **Target for Sparks:**
  * **Surface what is new:** Visually highlight newly published weekly units, new Sparks, or recently graded feedback (`New`, `Updated`, or subtle freshness indicators) so students and teachers immediately see what changed since their last visit.
  * **Dynamic momentum:** Replace static boilerplate (`Welcome!`) with lightweight, genuine progress cues (e.g., weekly completion momentum, richer level milestones beyond 4 titles in `js/student/studentExperience.js`, real class activity signals where backed by real data—never invented metrics).
  * **Avoid prompt blindness:** Do not auto-interrupt users with repetitive tutorials they instinctively skip (e.g., Ember spotlights in `js/student/studentEmber.js` should feel helpful and contextual, not a nagging popup on every screen).

### 3. Predictive Processing — *Familiar patterns feel calm; surprises feel broken*
Our brains constantly predict what an element does and where it will be. Matching familiar patterns and keeping geometry stable creates calm, effortless use; shifting layouts or inconsistent components create friction.

* **Target for Sparks:**
  * **Zero layout shift between tabs:** Shared shell chrome (top bar, class switcher, school label, sidebar) must stay at the exact same height and alignment across every route—never jumping up or down when switching sections.
  * **One pattern per UI job:** Use **one** sub-tab style, **one** primary button style, **one** table style, and **one** card-interaction pattern across the workspace.
  * **One clear home per concept:** Avoid showing the same destination in two competing shapes (e.g., `Sparks` appearing both as a secondary tab inside Student `Today` and as a primary sidebar destination with different layouts; or Teacher `Settings` vs. `School settings` ambiguity).
  * **Consistent interaction grammar in activities:** Keep primary action placement, keyboard controls (`Enter`, `Esc`, arrow keys), and mobile touch gestures (such as swiping flashcards) consistent across all 12 student activities.

### 4. Occupied vs. Unoccupied Time — *Unexplained waiting feels twice as long*
Waiting without knowing *what* is happening feels sluggish. Clear, staged progress copy makes waits feel noticeably shorter and more trustworthy.

* **Already working well (keep):** Layout-matched student skeleton templates (`student.html`, `js/student/studentLoadingSkeletons.js`) and hover/focus preloading on the Today hero (`js/student/studentHomeRenderer.js`).
* **Target for Sparks:**
  * **Staged status copy during real waits:** Replace mute spinners and generic `"Loading..."` / `"Loading session..."` strings (`js/ui/loadingState.js`, `teacher.html`) with brief, real stage feedback during auth/boot, class switches, heavy Arcade game launches, PDF/Word exports, and cloud saves (e.g., *"Loading class work..."*, *"Building PDF report..."*, *"Saving to cloud..."*).
  * **Readable sync status:** Make save/sync state clear without forcing users to hover over a tiny status dot (`#auth-status`, `#teacher-cloud-status`).

### 5. Hick's Law — *Fewer visible choices = less overwhelm and faster action*
Decision time rises with every extra option on screen. Show only what is relevant in the moment, hide edge controls behind clean disclosures, and guide users through clear checklists.

* **Already working well (keep):** Student `Today` single-priority hero recommendation (`docs/student-design-system.md`) and Unit `Required Path` separation (`js/student/studentUnitMenuGate.js`).
* **Target for Sparks:**
  * **Start with action, not preamble:** On Teacher pages, the first visible thing inside the main panel should be the tabs or filter/action row—not redundant titles or explanatory paragraphs.
  * **Progressive disclosure over clutter:** Hide pagination when there is 0 or 1 page; keep secondary filters and admin tools tucked cleanly behind disclosures.
  * **Trim Student HUD density:** Reduce competing top-bar/sidebar chrome so students see fewer simultaneous numbers/buttons before reaching their actual work.
  * **Checklist-first Unit Menu:** Highlight the required checklist (`Step 1 → Step 2 → Step 3`) clearly, and tuck the remaining optional activities (from the 12 in `js/student/studentActivityRegistry.js`) into a clean collapsible/secondary `"Extra practice"` section instead of a sprawling scroll wall.
  * **Curated Arcade:** Organize the 20 Arcade games (`js/student/studentGameRegistry.js`) into a small *"Continue playing"* pick plus 2–3 clear categories instead of a single undifferentiated grid.

---

## Part 2: Specific Concrete Fixes Logged from Live Review

### A. Teacher Shell & Navigation (High Priority)

| # | Area | Current Issue | Target Fix | Relevant Files |
|---|---|---|---|---|
| T1 | **Top bar stability (`Classwork` & `Students`)** | The `Class actions` (`⋮`) trigger stacks *below* the `Technology 6A` class switcher, doubling header height, pushing the page label (`Classwork`/`Students`) and school name onto the panel border, and making the top row jump vertically between tabs. | Keep `Class actions` inline beside the class switcher (or inside a fixed-height flex row) so `aside.teacher-top-bar` never changes height or collides with `main.teacher-main`. | `js/teacherClassWorkspace.js`, `css/teacher.css`, `css/teacher-class-workspace.css` |
| T2 | **Home (`teacher/overview`) redundancy** | Sidebar says `Home`, top bar repeats `Home`, then big `My classes` heading, then `"Choose a class to open its current work. Students and Review keep the same selected class."` before the filter row. | Remove the redundant `My classes` heading and helper paragraph so the filter/action row (`Search`, `Subject`, `Year`, `Status`, `Add subject`, `Create class`) sits directly at the top of the panel. (Keep accessible screen-reader heading `sr-only` if needed for a11y.) | `js/teacherClassWorkspace.js` (`L141`, `L450`) |
| T3 | **Home class cards** | Every class card renders an identical `"Open class"` button, creating visual repetition across 9+ cards. | Make the entire class card a clean interactive target (matching the crisp clickable card style in `Library` with a subtle chevron/hover state), removing redundant `"Open class"` pill buttons. | `js/teacherClassWorkspace.js`, `css/teacher-class-workspace.css` |
| T4 | **Classwork explainer & tab style** | Shows unnecessary text `"Work students can open now. Upcoming lessons and closed work are in their own views."` and uses pill tabs (`Current (0)`) instead of the underline tabs used everywhere else. | Remove the redundant explainer sentence and unify `Classwork` view tabs to the shared underline tab component used in `Students`, `Library`, and `Review`. | `js/teacherClassWorkspace.js` (`L370`, `L386`), `css/teacher-class-workspace.css` |
| T5 | **Students toolbar alignment** | `Invite students` and `Make groups` are aligned to the top of the toolbar while `Period`, `Month`, `Activity`, `Student`, and `Filters` sit lower due to field labels above the inputs. | Align all toolbar controls and action buttons cleanly on the bottom baseline (`align-items: flex-end`) so the entire row forms one crisp horizontal line. | `css/teacher-class-progress.css`, `js/teacherClassProgressView.js` |
| T6 | **Library top explainer** | Shows `"Prepare and reuse material for your classes. Editing here does not change already assigned copies."` above the `Vocabulary | Quizzes | Sparks` tabs. | Remove the persistent top blurb so the Library tabs start immediately at the top of the panel. Surface the assigned-copy note contextually inside edit/save/assign actions instead. | `teacher.html` (`L175`), `js/teacherVocabularyLibrary.js` / `js/teacherSparks.js` |
| T7 | **Review top & mid explainers + duplicate class label** | Shows two explanatory lines (`"Review student work and give feedback..."` and `"Spark submissions awaiting teacher review..."`) and repeats `Technology 6A` next to `Filters` even though the class is already selected in the top center switcher. | Remove both redundant explainer paragraphs and avoid repeating the already-selected class name inline; let `Needs review | Current work | History` start right at the top. | `js/teacherAssignmentsWorkspace.js` (`L44`, `L224`) |
| T8 | **Unified primary buttons** | `Create class` & `Invite students` use a heavy glowing cyan gradient, while `+ Create` in `Library` uses a flat solid indigo pill. | Standardize on **one** crisp primary button style across the entire Teacher app (calm elevation, no mismatched neon glow vs. flat styles). | `css/buttons.css`, `css/teacher.css`, `css/teacher-library-workspace.css` |
| T9 | **Unified tables & clean empty states** | `Classwork`, `Students`, and `Review` each style table headers differently; `Classwork` empty row divider stops halfway across the table; disabled `Previous` / `Next` pagination controls appear even when there are `0` results. | Use one shared compact table style across all Teacher lists, span empty states cleanly across all columns (`colspan`), and hide pagination controls whenever total pages `<= 1` (showing only a clean empty state with a helpful next action when 0 items exist). | `css/compact-workspace-table.css`, `js/teacherClassWorkspace.js`, `js/teacherAssignmentsWorkspace.js`, `js/teacherClassProgressView.js` |
| T10 | **Sidebar active vs. focus ring** | Clicking a sidebar tab leaves a heavy bright focus outline stuck around the active tab compared to subtle active styling. | Use `:focus-visible` for keyboard focus outlines so mouse clicks show a clean, calm active pill without a heavy lingering focus box. | `css/navigation.css`, `css/teacher.css` |
| T11 | **Settings vs. School settings clarity** | Two adjacent sidebar items (`Settings` and `School settings`) create mental ambiguity about where configuration lives. | Review naming/grouping so teachers immediately know what belongs where (without breaking existing routes or role gates). | `teacher.html`, `docs/teacher-office-page-roles.md` |

### B. Student Experience (Next Audit & Improvements)

| # | Area | Current Issue | Target Fix | Relevant Files |
|---|---|---|---|---|
| S1 | **Student HUD density** | Top header + `aside.student-top-bar` simultaneously display 10+ competing controls/metrics before the student reads any content. | Streamline HUD hierarchy so the active task stands out immediately and secondary account/status controls stay quiet. | `student.html`, `css/student.css`, `css/student-design-system.css` |
| S2 | **Theme craft leaks** | Gift-coin dialog injects bright white inline CSS over the dark Celestial theme. | Migrate coin notification badge/panel to semantic theme tokens (`css/theme.css`) and smooth transitions. | `js/student/studentCoinNotifications.js` |
| S3 | **Unit Activity Menu focus** | Up to 12 activity cards crowd the unit page (requiring a scroll cue). | Emphasize the Required Path as a clean checklist and place optional practice cleanly in a secondary/collapsible group. | `js/student/studentUnitMenuGate.js`, `css/student-unit-menu.css` |
| S4 | **Arcade curation** | 20 games listed in one large wall. | Add *"Continue playing"* / curated shelves so choosing a game is fast and fun instead of overwhelming. | `js/student/studentGameRegistry.js`, `js/student/studentGames.js`, `css/student-arcade.css` |
| S5 | **Tactile & reward polish** | Learning interactions and completions feel quiet/flat; Ember auto-spotlights trigger prompt blindness. | Add crisp micro-feedback, animated XP/coin/completion moments, optional subtle audio/haptics, and calmer contextual Ember triggers. | `css/buttons.css`, `css/feedback.css`, `js/student/studentEmber.js`, `js/activities/` |
| S6 | **Staged loading & freshness** | Skeletons/spinners give no stage feedback; new weekly units/Sparks have no freshness cue. | Add brief stage labels for real waits, clear save/sync status text, and subtle `"New this week"` / momentum cues. | `js/student/studentLoadingSkeletons.js`, `js/ui/loadingState.js`, `js/student/studentHomeRenderer.js` |

---

## Part 3: Pre-Ship UI/UX Review Checklist

Run every UI change against these 8 questions before considering it done:

1. **No narration:** Did we remove every heading or sentence that merely repeats the active tab or explains obvious controls?
2. **Zero layout jump:** Switching between sibling tabs keeps the top bar, sidebar, and main frame rock-solid at the exact same pixel height?
3. **One baseline:** Are search inputs, dropdowns, and action buttons in every toolbar aligned cleanly on a single row?
4. **One component grammar:** Do tabs, primary buttons, cards, and tables match the shared design language across every sibling page?
5. **Clean empty & zero-page states:** Do empty tables span full width cleanly, and are pointless `Previous / Next` buttons hidden when there is nothing to paginate?
6. **Staged waits:** Does every noticeable load, save, or export tell the user *what* is happening rather than hanging silently?
7. **Tactile craft & theme fidelity:** Do hover, `:active`, `:focus-visible`, and modal surfaces feel crisp, cohesive, and properly themed (with `prefers-reduced-motion` respected)?
8. **Focused choices (Hick's Law):** Is the user's primary next action unmistakable within 1 second of landing on the screen?

---

## Suggested Implementation Order

1. **Pass 1 — Teacher Shell & Layout Stability (`T1`–`T7`, `T10`):** Fix the jumping top bar (`Class actions`), remove redundant headings & `.teacher-library-scope` blurbs, align the `Students` toolbar, unify `Classwork` tabs, and clean up `:focus-visible` states.
2. **Pass 2 — Teacher Visual Craft & Component Unification (`T8`–`T9`, `T3`, `T11`):** Unify primary buttons, table styles, full-width empty states, smart pagination hiding, and clickable class cards.
3. **Pass 3 — Student Visual Audit & Shell Polish (`S1`–`S6`):** Review live Student screenshots, fix theme leaks (coin popup), streamline HUD & Unit Menu checklist, curate Arcade, and add tactile/loading/freshness polish.

*(Always verify changes against existing smoke tests, unit tests, accessibility checks, and bundle budgets per `ARCHITECTURE.md`.)*

---

## Progress Log & Next Queue (2026-12-11)

### Completed (Ready to Deploy)
- **Teacher Passes 1 & 2 (`T1`–`T11`):**
  - Rock-solid `52px` top bar (`Class actions` inline beside centered class switcher), uniform top padding, removed redundant headings/explainers on Home, Classwork, Students → Grades, Library, and Review.
  - Full-card clickable class cards with crisp hairline borders (removed lavender top-bar glare and redundant `"Open class"` buttons).
  - Unified calm indigo primary buttons (`#4f46e5`, WCAG AA `6.29:1`), quiet bordered secondary buttons, recessed dark inputs, compact table styles, full-width empty states, smart single-page pagination hiding, and readable sidebar sync status (`Ready`, `Connecting…`, `Saving…`).
- **Unified Settings Sidebar & Visual Craft Pass:**
  - Consolidated `Settings`, `School settings`, and `Platform` into a single bottom-pinned `Settings` button that swaps the left sidebar in place (`← Back to app` + grouped **Learning / School / Platform** navigation) and preserves Settings sidebar mode on refresh with zero flash.
  - Neutral-dark slate canvas (`#101624` over `#0a0e18`), sleek `34–36px` borderless sidebar rows, centered `860px` Settings width, zero nested boxes, quiet `↻` Refresh icon, emerald/amber/slate status pills, and Linear-style **Subjects** inline rows (circular color dots, borderless-at-rest text, subtle `↑ / ↓` reorder buttons, clickable `● Active` pills).
- **Students Progress Report Modal:**
  - Replaced the full-width `▸ Share a progress report` `<details>` bar with a compact **Share report** button on the date-range row opening a blurred dark modal dialog.
- **Student Pass 3 (`S2`–`S6`):**
  - Dark Celestial theme for gift-coin notifications (`Escape` dismissible), checklist-first Unit Activity Menu (locked `Extra practice` collapsed until Required Path finishes), categorized Arcade (4 shelves + `"Recent"` badge), `"New"` freshness pills on unstarted units, expanded level titles (`Pathfinder`, `Trailblazer`, `Luminary`), and calmer non-interrupting Ember.
- **Live Supabase v2 Fixes (Already Applied to Production DB):**
  - `20261211004000_sparks_v2_teacher_roster_and_class_shapes.sql` (Students roster, gradebook, teaching classes, assignment results, class teachers).
  - `20261211005000_sparks_v2_citext_and_school_admin_shapes.sql` (fixed `type "citext" does not exist` across all 5 invitation RPCs + aligned School/Platform admin RPC shapes).
  - `20261211006000_sparks_v2_spark_submission_rpc_fixes.sql` (fixed parameter & type casts in `v2_check_class_spark`, `v2_save_class_response`, and `v2_submit_spark_response`; `supabase db lint --linked --schema sparks --level error` returns 0 errors).
- **Student Visual Walkthrough & `S1` HUD Polish:**
  - Anchored Ember `What’s next?` to the left of the desktop top bar as a quiet ghost pill so the right-side HUD (`Class`, `Arcade Time`, `Level / XP`, student name) never shifts horizontally across tabs.
  - Aligned Student shell chrome (`#0a0e18`), slate main panel (`#101624`), borderless sidebar tabs, and calm `"This Week"` card with the Visual Craft standard while keeping the Celestial hero card unmistakable.
  - Softened harsh acid-yellow accents (`--color-xp`, Arcade Time, sidebar Coins) to warm luminous gold (`#fbbf24`), upgraded shared `.toast` notifications to dark-glass with semantic left borders, and fixed a sidebar refresh padding transition jitter.
  - Fixed Required Path SVG connector alignment (`--required-count` now reflects visible playable steps, higher specificity grid columns, opaque locked step masks) so dashed curves meet circle centers cleanly with zero dangling tails.
  - Merged Student `Units` and `Sparks` into a unified **`Classwork`** sidebar tab (4-tab Student rail matching Teacher's `Classwork`), showing Vocabulary Units and Sparks mixed chronologically by week with distinct cyan/orchid visual cues, automatic `All | Vocabulary | Sparks` filter pills when both exist, and seamless Spark reader breadcrumbs.
- **Final Teacher Inner-Page Polish:**
  - Applied dark-glass modals (`#131b2e`, hairline borders, blurred backdrops) across shared `.modal`, Classwork/Class Settings/Assign/Export/Student Activities dialogs, and filter popovers.
  - Updated Library Vocabulary/Quizzes/Sparks cards and rows to calm neutral-dark slate while preserving cyan/orchid work-type left accents (`Contrast 12.41:1`).
  - Refined Students → Grades toolbar, options popover, and sticky gradebook surfaces to hairline dividers and recessed controls.

### Optional Future Enhancements
- Classroom-safe optional completion micro-sounds / mobile haptics (`S5` toggleable audio/haptic polish).
- Additional live end-to-end QA pass across Teacher + Student once deployed.
