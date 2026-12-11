import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { ensureViteServer } from './lib/local-vite-server.mjs';

const baseUrl = 'http://127.0.0.1:8161';
let server, browser;
try {
    server = await ensureViteServer({ baseUrl, probePath: '/teacher.html', host: '127.0.0.1', port: 8161 });
    browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => localStorage.setItem('teacher_session_reserved', 'true'));
    let releaseEntry;
    const entryGate = new Promise(resolve => { releaseEntry = resolve; });
    await page.route('**/js/teacher.js*', async route => { await entryGate; await route.fulfill({ contentType: 'text/javascript', body: '' }); });
    await page.goto(`${baseUrl}/teacher.html#/teacher/students?class=fixture`, { waitUntil: 'commit' });
    await page.locator('#teacher-tab-shell[data-session-reserved="true"]').waitFor({ state: 'visible', timeout: 5000 });
    assert.equal(await page.locator('#teacher-tab-shell').evaluate(element => element.inert), true);
    assert.equal(await page.locator('#tab-students').evaluate(element => getComputedStyle(element).animationName), 'teacher-navigation-pending');
    const before = await page.locator('#teacher-tab-shell').boundingBox();
    releaseEntry();
    await page.waitForLoadState('networkidle');
    await page.evaluate(async () => {
        const { installTeacherShellMethods } = await import('/js/teacherShell.js');
        class Manager {
            isAuthenticated = true;
            authDisabled = true;
            ensureAuthenticated() { return this.isAuthenticated; }
            updateTeacherRouteForView() {}
        }
        installTeacherShellMethods(Manager);
        window.loadingManager = new Manager();
        for (const template of document.querySelectorAll('template')) {
            const section = template.content.querySelector('.view');
            if (!section || document.getElementById(section.id)) continue;
            document.querySelector(`[data-teacher-feature-mount="${template.id.replace(/^teacher-/, '').replace(/-template$/, '')}"]`)?.replaceWith(template.content.cloneNode(true));
        }
    });
    const viewIds = ['teacher-overview-view', 'teacher-classes-view', 'teacher-class-students-view',
        'teacher-assignments-view', 'teacher-dashboard-view', 'teacher-sparks-view', 'teacher-quizzes-view',
        'teacher-groups-view', 'teacher-data-management-view', 'teacher-administration-view', 'teacher-platform-view',
        'teacher-student-profile-view'];
    for (const viewId of viewIds) {
        await page.evaluate(viewId => {
            window.finishPageLoading = window.loadingManager.beginTeacherPageLoading(viewId);
            const root = document.getElementById(viewId);
            const partial = document.createElement('button'); partial.className = 'fixture-partial-content'; partial.textContent = 'Early filters';
            root.append(partial);
        }, viewId);
        assert.equal(await page.locator(`#${viewId} .fixture-partial-content`).isVisible(), false, viewId);
        assert.equal(await page.locator('.teacher-page-loading').isVisible(), true, viewId);
        assert.equal(await page.locator('#teacher-tab-shell').isVisible(), true, viewId);
        assert.equal(await page.locator('#teacher-tab-shell').evaluate(element => element.inert), false, viewId);
        await page.evaluate(() => window.finishPageLoading());
        assert.equal(await page.locator(`#${viewId} .fixture-partial-content`).isVisible(), true, viewId);
        assert.equal(await page.locator('.teacher-page-loading').count(), 0, viewId);
    }
    assert.deepEqual(await page.locator('#teacher-tab-shell').boundingBox(), before, 'The sidebar must not move at the session handoff');
    await page.evaluate(async () => {
        const { installTeacherLazyFeatureMethods } = await import('/js/teacherLazyFeatures.js');
        const manager = window.loadingManager;
        installTeacherLazyFeatureMethods(manager.constructor);
        Object.assign(manager, {
            currentUser: { id: 'loading-fixture' }, vocabularyMode: 'assign', libraryDrilldown: {},
            createTeacherVocabularyOperationGuard: () => () => true,
            captureTeacherNavigation: () => ({}), isTeacherNavigationCurrent: () => true,
            refreshTeacherClassSelector: async () => {}, getSubjects: () => [],
            getTeacherLibrary: () => new Promise(resolve => { window.resolveLibrary = resolve; })
        });
        window.loadingLibrary = manager.loadLibrary();
    });
    await page.waitForFunction(() => Boolean(window.resolveLibrary));
    assert.equal(await page.locator('#teacher-dashboard-view .activity-workflow-tabs').isVisible(), false);
    assert.equal(await page.locator('.teacher-page-loading').isVisible(), true);
    await page.evaluate(async () => { window.resolveLibrary({ items: [] }); await window.loadingLibrary; });
    assert.equal(await page.locator('#teacher-dashboard-view .activity-workflow-tabs').isVisible(), true);
    assert.equal(await page.locator('.teacher-page-loading').count(), 0);
    await page.evaluate(() => {
        const oldFinish = window.loadingManager.beginTeacherPageLoading('teacher-classes-view');
        window.finishPageLoading = window.loadingManager.beginTeacherPageLoading('teacher-classes-view');
        oldFinish();
    });
    assert.equal(await page.locator('#teacher-classes-view').getAttribute('data-page-loading'), 'true');
    assert.equal(await page.locator('.teacher-page-loading').count(), 1);
    await page.evaluate(() => window.loadingManager.switchView('teacher-login-view', { updateRoute: false }));
    assert.equal(await page.locator('.teacher-page-loading').count(), 0);
    assert.equal(await page.locator('[data-page-loading]').count(), 0);
    assert.equal(await page.locator('#teacher-tab-shell').isVisible(), false);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.evaluate(() => {
        window.loadingManager.switchView('teacher-classes-view', { updateRoute: false });
        document.querySelector('.app-container').classList.add('teacher-session-restoring');
    });
    assert.equal(await page.locator('#tab-classes').evaluate(element => getComputedStyle(element).animationName), 'none');
    assert.deepEqual(errors, []);
    console.log('Teacher page loading passed: independent startup sidebar, stable session handoff, 12 page boundaries, delayed library feature load, partial-content concealment, stale cleanup, sign-out, and reduced motion.');
} finally {
    await browser?.close(); server?.kill();
}
