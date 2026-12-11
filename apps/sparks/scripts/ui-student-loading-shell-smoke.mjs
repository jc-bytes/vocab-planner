import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright';
import { ensureViteServer } from './lib/local-vite-server.mjs';

const built = process.env.UI_STUDENT_LOADING_DIST === '1';
const port = built ? 18164 : 8164, baseUrl = `http://127.0.0.1:${port}`;
const manifest = built ? JSON.parse(await readFile(new URL('../dist-desktop/.vite/manifest.json', import.meta.url), 'utf8')) : null;
let server, browser;
try {
    server = await ensureViteServer({ baseUrl, probePath: '/student.html', host: '127.0.0.1', port,
        ...(built ? { args: ['vite', 'preview', '--outDir', 'dist-desktop', '--host', '127.0.0.1', '--port', String(port), '--strictPort'] } : {}) });
    browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' });
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => localStorage.setItem('was_logged_in', 'true'));
    let releaseEntry;
    const entryGate = new Promise(resolve => { releaseEntry = resolve; });
    await page.route(built ? `**/${manifest['student.html'].file}*` : '**/js/student.js*', async route => {
        await entryGate; await route.fulfill({ contentType: 'text/javascript', body: '' });
    });
    await page.goto(`${baseUrl}/student.html#/units`, { waitUntil: 'commit' });
    await page.locator('#student-tab-shell[data-session-reserved="true"]').waitFor({ state: 'visible', timeout: 5000 });
    assert.equal(await page.locator('#student-tab-shell').evaluate(element => element.inert), true);
    assert.equal(await page.locator('#student-tab-vocabulary').getAttribute('aria-selected'), 'true');
    assert.equal(await page.locator('#student-tab-vocabulary').evaluate(element => getComputedStyle(element).animationName), 'student-navigation-pending');
    const sidebar = await page.locator('#student-tab-shell').boundingBox();
    releaseEntry(); await page.waitForLoadState('networkidle');
    for (const [viewId, kind] of [['main-menu-view', 'dashboard'], ['vocab-selection-view', 'units'],
        ['student-sparks-view', 'sparks'], ['activity-menu-view', 'unit'], ['activity-view', 'activity'], ['arcade-view', 'arcade']]) {
        await page.evaluate(({ viewId, kind }) => {
            document.querySelectorAll('.view').forEach(view => {
                view.classList.toggle('active', view.id === viewId);
                view.classList.toggle('hidden', view.id !== viewId);
            });
            const view = document.getElementById(viewId);
            view.classList.add('student-page-loading'); view.setAttribute('aria-busy', 'true');
            const host = document.createElement('div'); host.className = 'fixture-loading-host';
            const filters = document.createElement('button'); filters.className = 'fixture-loading-filter'; filters.textContent = 'Filters';
            const template = document.getElementById(kind === 'dashboard' ? 'student-dashboard-loading-template' : `student-loading-${kind}-template`);
            host.append(filters, template.content.cloneNode(true)); view.append(host);
        }, { viewId, kind });
        assert.equal(await page.locator(`#${viewId} .fixture-loading-filter`).isVisible(), false, `${viewId}: partial controls must stay concealed`);
        assert.equal(await page.locator(`#${viewId} .fixture-loading-host [role="status"]`).isVisible(), true, viewId);
        await page.evaluate(viewId => {
            const view = document.getElementById(viewId);
            view.classList.remove('student-page-loading', 'student-home-loading'); view.setAttribute('aria-busy', 'false');
        }, viewId);
        assert.equal(await page.locator(`#${viewId} .fixture-loading-filter`).isVisible(), true, `${viewId}: ready content must appear`);
        await page.locator(`#${viewId} .fixture-loading-host`).evaluate(element => element.remove());
    }
    if (!built) {
        await page.evaluate(async () => {
            const { StudentShell } = await import('/js/studentShellMethods.js');
            window.loadingShell = new StudentShell({ activities: { updateArcadeGateDisplay() {} } });
            loadingShell.updateStudentNav('loading-view');
        });
        assert.equal(await page.locator('#student-tab-vocabulary').getAttribute('aria-selected'), 'true');
        await page.evaluate(() => loadingShell.updateStudentNav('vocab-selection-view'));
        assert.equal(await page.locator('#student-tab-shell').evaluate(element => element.inert), false);
        assert.equal(await page.locator('.app-container').evaluate(element => element.classList.contains('student-session-loading')), false);
        assert.deepEqual(await page.locator('#student-tab-shell').boundingBox(), sidebar);
        await page.evaluate(() => loadingShell.updateStudentNav('login-view'));
        assert.equal(await page.locator('#student-tab-shell').isVisible(), false);
    }
    for (const width of [390, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        await page.emulateMedia({ reducedMotion: 'reduce' });
        assert.equal(await page.locator('#student-tab-vocabulary').evaluate(element => getComputedStyle(element).animationName), 'none');
    }
    assert.deepEqual(errors, []);
    console.log(`Student loading shell passed${built ? ' in production build' : ''}: independent startup, six page boundaries, nested partial controls, route highlight, and reduced motion.`);
} finally {
    await browser?.close(); server?.kill();
}
