import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { ensureViteServer } from './lib/local-vite-server.mjs';
const baseUrl = 'http://127.0.0.1:8156';
let server, browser;
try {
    server = await ensureViteServer({ baseUrl, probePath: '/teacher.html', host: '127.0.0.1', port: 8156 });
    browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    await page.goto(baseUrl);
    await page.evaluate(async () => {
        const template = new DOMParser().parseFromString(await fetch('/teacher.html').then(r => r.text()), 'text/html');
        document.querySelectorAll('link[rel="stylesheet"], style').forEach(item => item.remove());
        for (const link of template.querySelectorAll('link[rel="stylesheet"]')) document.head.append(link.cloneNode(true));
        document.body.className = template.body.className;
        document.body.innerHTML = template.body.innerHTML;
        document.querySelectorAll('script').forEach(item => item.remove());
        document.querySelectorAll('.view').forEach(item => item.classList.add('hidden'));
        document.querySelector('#teacher-tab-shell').classList.remove('hidden');
        document.querySelectorAll('.teacher-tab').forEach(item => { item.classList.remove('active', 'primary-nav__item--active'); item.setAttribute('aria-selected', 'false'); });
        document.querySelector('#tab-students').classList.add('active', 'primary-nav__item--active');
        document.querySelector('#tab-students').setAttribute('aria-selected', 'true');
        document.querySelector('.teacher-top-bar').classList.remove('hidden');
        document.querySelector('#teacher-top-bar-section').textContent = 'Students';
        document.querySelector('#teacher-mobile-section-label').textContent = 'Students';
        const root = document.querySelector('#teacher-class-students-view'); root.classList.remove('hidden'); root.classList.add('active');
        const { createTeacherClassWorkspace } = await import('/js/teacherClassWorkspace.js');
        const { installTeacherRoutingMethods } = await import('/js/teacherRouting.js');
        class Router {} installTeacherRoutingMethods(Router); const router = new Router();
        window.progressCalls = []; window.progressReadCalls = []; window.progressOwner = 'teacher-a';
        const roster = ['Ana', 'Ben', 'Cara', 'Dan', 'Eva'].map((name, i) => ({ name, studentId: String(i), email: `${name}@example.test` }));
        const vocabulary = {id:'vocab-march', class_id:'class-a', title:'March vocabulary', kind:'vocabulary', release_at:'2026-03-14T12:00:00Z',
            content:{activitySettings:{requiredActivities:['flashcards','quiz']}}};
        const repository = {
            listClasses: async () => [{ id: 'class-a', name: '8A', school_year: 2026, subject: { name: 'Technology' } }],
            getRoster: async (classId, { signal }) => {
                window.progressReadCalls.push('roster');
                if (window.holdProgressRoster) {
                    window.holdProgressRoster = false; window.oldProgressRosterSignal = signal;
                    return new Promise(resolve => { window.resolveProgressRoster = resolve; });
                }
                if (window.failProgressRoster) throw new Error('Fixture roster request failed');
                return roster;
            },
            listInvitations: async () => {
                window.progressReadCalls.push('invitations');
                if (window.failProgressInvitations) throw new Error('Fixture invitation request failed');
                return [];
            },
            classGradebook: async () => {
                window.progressReadCalls.push('gradebook');
                if (window.holdGrades) { window.holdGrades = false; await new Promise(resolve => { window.resolveGrades = resolve; }); }
                return {assignments:[{id:'vocab-a',title:'Vocabulary one',releaseAt:'2026-01-01',grading:{enabled:false,maxPoints:100,bonusPerActivity:0,bonusCap:null,capAtMaxPoints:false},revision:0}],students:roster.map(student=>({...student,grades:[{assignmentId:'vocab-a',enabled:false,status:'ungraded',published:null}]}))};
            },
            listProgressVocabulary: async () => [vocabulary, {...vocabulary, id:'vocab-feb', title:'February vocabulary', release_at:'2026-02-10T12:00:00Z'},
                {...vocabulary, id:'reading', kind:'spark'}, {...vocabulary, id:'withdrawn', withdrawn:true}],
            readAssignment: async () => vocabulary,
            listVerifiedVocabularyCompletions: async () => [{user_id:'1',activity_type:'quiz'}, {user_id:'1',activity_type:'matching'}],
            classProgress: async (classId, from, to, { signal, activity }) => {
                window.progressReadCalls.push('progress');
                window.progressCalls.push({ classId, from, to, activity });
                if (window.holdProgress) { window.holdProgress = false; return new Promise(resolve => { window.resolveOldProgress = resolve; }); }
                if (window.failProgress) throw new Error('Fixture failure');
                return roster.map((student, i) => ({ studentId: student.studentId, required: i === 4 ? 0 : 10, completed: [0, 4, 10, 10, 0][i], credited: i === 1 ? 2 : 0, review: i === 1 ? 2 : 0, unknown: i === 3 ? 1 : 0 }));
            }
        };
        const calendar = { schoolYear: 2026, trimesters: { IT: { startDate: '2026-01-01', endDate: '2026-03-31' }, IIT: { startDate: '2026-04-01', endDate: '2026-06-30' }, IIIT: { startDate: '2026-07-01', endDate: '2026-12-31' } } };
        window.progressWorkspace = createTeacherClassWorkspace({ root, repository, getUserId: () => window.progressOwner, getSchoolCalendar: async () => { window.progressReadCalls.push('calendar'); return calendar; },
            onNavigate: context => window.progressWorkspace.show(context), onGroups: () => {},
            onProgressState: context => { window.progressContext = context; history.replaceState(null, '', router.buildRoute({ view: 'students', ...context })); },
            onGradebookState: context => { window.gradebookContext = context; history.replaceState(null, '', router.buildRoute({view:'students',...context})); },
            onStudent: context => { window.openedProgressStudent = context; } });
        await window.progressWorkspace.show({ classId: 'class-a', tab: 'students' });
    });
    const isolatedReads = await page.evaluate(async () => {
        const root = document.querySelector('#teacher-class-students-view');
        const show = async (mode, failInvitations, failRoster = false) => {
            window.progressReadCalls = []; window.failProgressInvitations = failInvitations; window.failProgressRoster = failRoster;
            await window.progressWorkspace.show({ classId: 'class-a', tab: 'students',
                ...(mode === 'progress' ? { progressContext: {} } : mode === 'grades' ? { gradebookContext: {} } : {}) });
            return { calls: [...window.progressReadCalls].sort(), progress: Boolean(root.querySelector('.class-progress')),
                grades: Boolean(root.querySelector('.vocabulary-gradebook')), error: Boolean(root.querySelector('.section-load-error')),
                retry: [...root.querySelectorAll('button')].some(button => button.textContent === 'Try again'), busy: root.getAttribute('aria-busy') };
        };
        const result = {
            progress: await show('progress', true),
            grades: await show('grades', true, true),
            roster: await show('roster', false),
            rosterFailure: await show('roster', true)
        };
        window.failProgressInvitations = window.failProgressRoster = false;
        await window.progressWorkspace.show({ classId: 'class-a', tab: 'students' });
        return result;
    });
    assert.deepEqual(isolatedReads.progress, { calls: ['calendar', 'invitations', 'progress', 'roster'], progress: true, grades: false, error: false, retry: false, busy: 'false' });
    assert.deepEqual(isolatedReads.grades, { calls: ['calendar', 'gradebook'], progress: false, grades: true, error: false, retry: false, busy: 'false' });
    assert.deepEqual(isolatedReads.roster, isolatedReads.progress);
    assert.deepEqual(isolatedReads.rosterFailure, isolatedReads.progress, 'An invitation failure must leave the roster and progress available.');

    const obsoleteRoster = await page.evaluate(async () => {
        window.progressReadCalls = []; window.holdProgressRoster = true; window.resolveProgressRoster = null;
        const oldShow = window.progressWorkspace.show({ classId: 'class-a', tab: 'students', progressContext: {} });
        while (!window.resolveProgressRoster) await new Promise(resolve => setTimeout(resolve, 0));
        const tabsWhileLoading = [...document.querySelectorAll('.class-detail-tab')].filter(tab => tab.checkVisibility()).map(tab => tab.textContent);
        const busyWhileLoading = document.querySelector('#teacher-class-students-view').getAttribute('aria-busy');
        await window.progressWorkspace.show({ classId: 'class-a', tab: 'students', gradebookContext: {} });
        const aborted = window.oldProgressRosterSignal.aborted;
        window.resolveProgressRoster([{ studentId: 'old-only', name: 'Obsolete roster', email: 'old@example.test' }]);
        await oldShow;
        const result = { aborted, tabsWhileLoading, busyWhileLoading,
            calls: [...window.progressReadCalls].sort(),
            grades: Boolean(document.querySelector('.vocabulary-gradebook')), progress: Boolean(document.querySelector('.class-progress')),
            staleText: document.querySelector('#teacher-class-students-view').textContent.includes('Obsolete roster') };
        await window.progressWorkspace.show({ classId: 'class-a', tab: 'students' });
        return result;
    });
    assert.deepEqual(obsoleteRoster, { aborted: true, tabsWhileLoading: [], busyWhileLoading: 'true',
        calls: ['calendar', 'calendar', 'gradebook', 'roster'], grades: true, progress: false, staleText: false });
    const initialLoading = await page.evaluate(async () => {
        window.holdProgress = true; window.resolveOldProgress = null;
        const showing = window.progressWorkspace.show({ classId: 'class-a', tab: 'students' });
        while (!window.resolveOldProgress) await new Promise(resolve => setTimeout(resolve, 0));
        const visible = selector => [...document.querySelectorAll(selector)].some(element => element.checkVisibility());
        const during = { tabs: visible('.class-detail-tabs'), filters: visible('.class-progress-toolbar'),
            table: visible('.class-progress table'), skeleton: visible('.class-workspace-loading') };
        window.resolveOldProgress([]); await showing;
        return { during, after: { tabs: visible('.class-detail-tabs'), filters: visible('.class-progress-toolbar'),
            table: visible('.class-progress table'), skeleton: visible('.class-workspace-loading') } };
    });
    assert.deepEqual(initialLoading, {
        during: { tabs: false, filters: false, table: false, skeleton: true },
        after: { tabs: true, filters: true, table: true, skeleton: false }
    });
    const gradesLoading = await page.evaluate(async () => {
        window.holdGrades = true; window.resolveGrades = null;
        const showing = window.progressWorkspace.show({ classId: 'class-a', tab: 'students', gradebookContext: {} });
        while (!window.resolveGrades) await new Promise(resolve => setTimeout(resolve, 0));
        const visible = selector => [...document.querySelectorAll(selector)].some(element => element.checkVisibility());
        const during = { tabs: visible('.class-detail-tabs'), grades: visible('.vocabulary-gradebook'), skeleton: visible('.class-workspace-loading') };
        window.resolveGrades(); await showing;
        return { during, after: { tabs: visible('.class-detail-tabs'), grades: visible('.vocabulary-gradebook'), skeleton: visible('.class-workspace-loading') } };
    });
    assert.deepEqual(gradesLoading, {
        during: { tabs: false, grades: false, skeleton: true },
        after: { tabs: true, grades: true, skeleton: false }
    });
    await page.evaluate(() => window.progressWorkspace.show({ classId: 'class-a', tab: 'students' }));
    await page.getByRole('table', { name: 'Required work completion' }).getByText('Complete', { exact: true }).waitFor();
    assert.equal(await page.locator('progress[data-band="0"]').count(), 1);
    assert.equal(await page.locator('progress[data-band="2"]').count(), 1);
    assert.equal(await page.locator('progress[data-band="4"]').count(), 1);
    assert.equal(await page.locator('progress[data-band="unknown"]').count(), 1);
    assert.equal(await page.locator('progress[data-band="empty"]').count(), 1);
    const ben = page.getByRole('row').filter({ has: page.getByRole('button', { name: 'Ben', exact: true }) });
    assert.match(await ben.textContent(), /4 \/ 10.*40%.*2/);
    assert.ok(await ben.evaluate(row => row.getBoundingClientRect().height <= 64), 'Desktop progress rows stay compact even with replacement credit');
    assert.match(await ben.textContent(), /2 completed with replacement credit/);
    await page.setViewportSize({ width: 980, height: 844 });
    await page.getByRole('button', { name: 'Filters', exact: true }).click();
    assert.ok(await page.getByLabel('Unfinished only').evaluate(el=>el.closest('label').getBoundingClientRect().height>=44), 'Checkbox label has a full touch target');
    await page.getByLabel('Unfinished only').check();
    assert.equal(await page.getByRole('button', { name: 'Cara', exact: true }).count(), 0);
    await page.getByLabel('Unfinished only').uncheck();
    await page.getByRole('button', { name: 'Done', exact: true }).click();
    await page.setViewportSize({ width: 1280, height: 900 });
    const progressPanel = page.getByRole('region', { name: 'Trimester progress' });
    await progressPanel.getByLabel('Period', { exact: true }).selectOption('1');
    await progressPanel.getByLabel('Month', { exact: true }).selectOption('2026-03');
    const vocabulary = progressPanel.getByLabel('Vocabulary', { exact: true });
    await vocabulary.selectOption('vocab-march');
    await ben.getByText('1 / 2 tasks', { exact: true }).waitFor();
    assert.deepEqual(await vocabulary.locator('option').allTextContents(), ['All work', 'March vocabulary']);
    await page.getByRole('button', { name: 'Ben', exact: true }).click();
    assert.equal(await page.evaluate(() => window.openedProgressStudent.progressContext.vocabulary), 'vocab-march');
    const boxes = await progressPanel.locator('.class-progress-toolbar :is(select, input[type="search"], button):visible').evaluateAll(controls =>
        controls.map(control => control.getBoundingClientRect().bottom));
    assert.equal(boxes.length, 7);
    assert.ok(Math.max(...boxes) - Math.min(...boxes) < 1, 'Toolbar controls align on the same bottom edge');
    assert.equal(await page.getByRole('table', { name: 'Required work completion' }).locator('tbody tr').count(), 5);
    await page.getByLabel('Period', { exact: true }).selectOption('custom');
    assert.equal(await vocabulary.inputValue(), '');
    assert.equal(await progressPanel.getByLabel('Month', { exact: true }).isVisible(), false);
    await page.getByLabel('Available from').fill('2026-03-31'); await page.getByLabel('Available through').fill('2026-04-01');
    await page.getByRole('button', { name: 'Apply dates', exact: true }).click();
    await page.getByText(/Work available from 2026-03-31 through 2026-04-01/).waitFor();
    assert.equal(await page.evaluate(() => window.progressCalls.at(-1).to), '2026-04-01');
    await page.getByLabel('Search students').fill('Ben');
    await page.getByRole('button', { name: 'Ben', exact: true }).click();
    const opened = await page.evaluate(() => window.openedProgressStudent);
    assert.equal(opened.tab, 'overview'); assert.equal(opened.progressContext.from, '2026-03-31'); assert.equal(opened.progressContext.search, 'Ben');
    await page.evaluate(async () => {
        window.progressWorkspace.hide();
        await window.progressWorkspace.show({ classId: 'class-a', tab: 'students', progressContext: window.openedProgressStudent.progressContext });
    });
    assert.equal(await page.getByLabel('Search students').inputValue(), 'Ben');
    await page.getByLabel('Search students').fill('');
    // A slow, obsolete range cannot overwrite a newer result, even if transport ignores abort.
    await page.evaluate(() => { window.holdProgress = true; });
    await page.getByLabel('Period', { exact: true }).selectOption('1');
    await page.waitForFunction(() => Boolean(window.resolveOldProgress));
    await page.getByLabel('Period', { exact: true }).selectOption('2');
    await page.getByText(/Work available from 2026-04-01 through 2026-06-30/).waitFor();
    await page.evaluate(() => window.resolveOldProgress([]));
    assert.equal(await page.getByRole('button', { name: 'Ben', exact: true }).count(), 1);
    await page.evaluate(() => { window.failProgress = true; });
    await page.getByLabel('Period', { exact: true }).selectOption('1');
    await page.getByRole('button', { name: 'Retry progress', exact: true }).waitFor();
    assert.equal(await page.locator('progress[data-band="unknown"]').count(), 5);
    await page.evaluate(() => { window.failProgress = false; });
    await page.getByRole('button', { name: 'Retry progress', exact: true }).click();
    await page.getByText('Complete', { exact: true }).waitFor();
    await page.evaluate(async () => { await document.fonts.ready; window.scrollTo(0, 0); });
    await page.screenshot({ path: '/tmp/sparks-trimester-progress-desktop.png', fullPage: true, animations: 'disabled' });
    await page.setViewportSize({ width: 320, height: 844 });
    assert.ok(await page.getByRole('button', { name: 'Ben', exact: true }).evaluate(el=>el.getBoundingClientRect().height>=44), 'Student names have a full mobile touch target');
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.screenshot({ path: '/tmp/sparks-trimester-progress-mobile.png', fullPage: true, animations: 'disabled' });
    await page.getByRole('button', {name:'Grades',exact:true}).click();
    await page.getByRole('region', {name:'Vocabulary grades',exact:true}).waitFor();
    await page.getByLabel('Grade student', {exact:true}).waitFor();
    await page.getByRole('button', {name:'Open student work',exact:true}).click();
    const gradeNavigation = await page.evaluate(() => window.openedProgressStudent);
    assert.ok(gradeNavigation.gradebookContext);
    assert.equal(gradeNavigation.progressContext, undefined);
    await page.evaluate(() => { window.progressOwner = 'teacher-b'; window.progressWorkspace.hide(); });
    assert.equal(await page.locator('progress').count(), 0);
    assert.deepEqual(errors, []);
    console.log('Class progress browser checks passed: per-view required reads, unrelated invitation/roster failure isolation, concealed tabs and filters during initial progress/grades loading, obsolete initial roster cancellation, bands, review counts, custom dates, filtered student navigation, return state, stale reads, retry, mobile and account isolation.');
} finally {
    await browser?.close(); server?.kill();
}
