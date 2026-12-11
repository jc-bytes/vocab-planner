// Real source/built acceptance for shared material framing and captured actions.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { ensureViteServer } from './lib/local-vite-server.mjs';
import { installTeacherFeatureFixture, teacherFeatureIds as ids } from './lib/teacher-feature-fixture.mjs';

const port = Number(process.env.UI_TEACHER_MATERIAL_ACTIONS_PORT || 19912);
const baseUrl = `http://127.0.0.1:${port}`;
const built = process.env.UI_TEACHER_MATERIAL_ACTIONS_DIST === '1';
const backend = 'teacher-feature-fixture.supabase.co';
const cloudId = '66666666-6666-4666-8666-666666666661';
const cloud = { id: cloudId, name: 'Cloud networks', subjectSlug: ids.subject, grades: ['6'],
    trimester: 'IT', month: 'march', week: 1, wordCount: 2 };
const local = { id: 'material-action-local', name: 'Draft protocols', subjectSlug: ids.subject, grades: ['6'],
    trimester: 'IT', month: 'march', week: 2, words: [{ word: 'Protocol', definition: 'An agreed rule.' }] };
const remote = { id: 'material-action-remote', name: 'G6 - Compare wired and wireless classroom networks', subjectSlug: ids.subject, grades: ['6'],
    trimester: 'IT', month: 'march', week: 3, path: 'vocabularies/material-action-remote.json' };
const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*',
    'access-control-allow-methods': 'GET,POST,DELETE,OPTIONS', 'access-control-expose-headers': 'content-range' };
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
async function bounded(promise, label) {
    let timer;
    try { return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(label)), 10000); })]); }
    finally { clearTimeout(timer); }
}
const item = (page, name) => page.locator('#library-list .teacher-material-item').filter({ hasText: name });
async function action(page, name, selector) {
    const material = item(page, name);
    await material.locator('button[aria-label^="More actions"]').click();
    await material.locator(selector).click();
}
let browser, server;
try {
    server = await ensureViteServer({ baseUrl, probePath: '/teacher.html', host: '127.0.0.1', port,
        ...(built ? { args: ['vite', 'preview', '--outDir', 'dist-desktop', '--host', '127.0.0.1', '--port', String(port), '--strictPort'] } : {}) });
    browser = await chromium.launch();
    const allScenarios = ['shape', 'cloud-delete', 'cloud-failure', 'cloud-stale-ack', 'local-delete', 'stale-actions', 'role', 'held-module', 'reentrant-cloud', 'reentrant-local', 'review-copy', 'reentrant-review'];
    const requestedCase = process.env.UI_TEACHER_MATERIAL_ACTIONS_CASE;
    if (requestedCase && !allScenarios.includes(requestedCase)) throw new Error(`Unknown material action case: ${requestedCase}`);
    const scenarios = requestedCase ? [requestedCase] : allScenarios;
    for (const mode of ['cards', 'rows']) for (const scenario of scenarios) {
        const context = await browser.newContext({ serviceWorkers: 'block' }), page = await context.newPage();
        const fixture = await installTeacherFeatureFixture(page), dialogs = [], deletes = [], forbidden = [], publicCatalogReads = [];
        page.on('request', request => { if (new URL(request.url()).pathname.endsWith('/vocabularies/manifest.json')) publicCatalogReads.push(request.url()); });
        const release = deferred(), entered = deferred();
        let deleted = false, metadataReads = 0;
        await page.addInitScript(mode => {
            localStorage.setItem('teacher_vocabulary_view_modes', JSON.stringify({ month: mode }));
            // Count the real shared face constructor through its native class assignment.
            // A row must not create and discard any student-vocab-card face.
            const create = document.createElement, className = Object.getOwnPropertyDescriptor(Element.prototype, 'className');
            window.__materialCardFaces = 0; window.__materialPreviewScreens = 0;
            document.createElement = function (...args) {
                const node = create.apply(this, args);
                if (node.tagName === 'BUTTON' || node.tagName === 'SECTION') Object.defineProperty(node, 'className', {
                    configurable: true, get() { return className.get.call(this); },
                    set(value) {
                        const classes = String(value).split(/\s+/);
                        if (classes.includes('student-vocab-card')) window.__materialCardFaces++;
                        if (classes.includes('teacher-unit-preview-screen')) window.__materialPreviewScreens++;
                        className.set.call(this, value);
                    }
                });
                return node;
            };
        }, mode);
        page.on('dialog', async dialog => { dialogs.push({ type: dialog.type(), message: dialog.message() }); await dialog.accept(); });
        await page.route(url => /\/(?:rest|auth|storage|functions)\/v1\//.test(url.pathname) && url.hostname !== backend,
            route => { forbidden.push(route.request().url()); return route.abort(); });
        await page.route(`https://${backend}/rest/v1/rpc/list_vocabulary_metadata_school_v1`, route => {
            metadataReads++; return route.fulfill({ status: 200, headers, json: deleted ? [] : [cloud] });
        });
        if (scenario === 'role') await page.route(`https://${backend}/rest/v1/rpc/my_school_access_v1`, route => route.fulfill({
            status: 200, headers, json: { platformAdmin: false,
                schools: [{ id: ids.school, name: 'Fixture school', active: true, roles: ['school_admin'] }] }
        }));
        // Optional path-backed imported draft retains face/count coverage without a public catalogue read.
        await page.route('**/vocabularies/material-action-remote.json*', route => route.fulfill({ json: { ...remote,
            words: ['Device', 'Router', 'Switch'].map(word => ({ word, definition: `A ${word.toLowerCase()} connects computers.` })) } }));
        await page.route(`https://${backend}/rest/v1/rpc/preview_vocabulary_change_v1`, route => route.fulfill({ status: 200, headers, json: { token: 'fixture-reviewed-archive' } }));
        await page.route(`https://${backend}/rest/v1/rpc/apply_vocabulary_change_v1`, async route => {
            const request = route.request().postDataJSON();
            deletes.push({ id: `eq.${request.p_material_id}`, school: `eq.${request.p_school_id}` });
            if (scenario === 'cloud-stale-ack') { entered.resolve(); await release.promise; }
            if (scenario === 'cloud-failure') return route.fulfill({ status: 403, headers,
                json: { code: '42501', message: 'Fixture denied archive.' } });
            deleted = true;
            return route.fulfill({ status: 200, headers, json: { changes: [], studentRecordsDeleted: 0 } });
        });
        if (scenario === 'held-module') await page.route(url => url.origin === baseUrl
            && /teacher(?:UnitCard|MaterialItem)[^/]*\.js/.test(url.pathname), async route => {
            entered.resolve(); await release.promise; await route.continue();
        });
        try {
            await page.goto(`${baseUrl}/teacher.html#/teacher/overview`);
            await page.waitForFunction(() => window.teacherApp?.isAuthenticated && teacherApp.routeReady && !teacherApp.isApplyingRoute);
            await page.evaluate(({ local, cloud, remote, scenario }) => {
                teacherApp.saveToLocal(local);
                // Explicit remote-face construction fixture. Keep real private reads and
                // cloud/local operations, while testing the supported remote action policy.
                const readPrivateLibrary = teacherApp.getTeacherLibrary.bind(teacherApp);
                teacherApp.getTeacherLibrary = async options => {
                    const library = await readPrivateLibrary(options);
                    return library.stale ? library : { ...library, remoteVocabs: [remote],
                        items: [...library.items, { vocab: remote, type: 'remote' }] };
                };
                if (['review-copy', 'reentrant-review', 'stale-actions'].includes(scenario))
                    teacherApp.saveToLocal({ ...cloud, words: [{ word: 'Original local copy', definition: 'Retained failed edit.' }] });
            }, { local, cloud, remote, scenario });
            // Observe the existing application use case, rather than invoking the
            // publisher or writing an assignment while testing its action adapter.
            await page.evaluate(() => {
                window.__materialAssignments = [];
                teacherApp.openAssignmentPublisher = options => window.__materialAssignments.push(options);
            });
            await page.evaluate(({ subject }) => {
                const route = { view: 'vocabulary', subject, grade: '6', trimester: 'IT', month: 'march' };
                teacherApp.setRoute(route); window.__materialRead = teacherApp.applyRoute(route);
            }, { subject: ids.subject });
            if (scenario === 'held-module') {
                await bounded(entered.promise, 'The real material module was not requested');
                await page.evaluate(() => teacherApp.showTeacherSection('overview'));
                release.resolve(); await page.evaluate(() => window.__materialRead); await page.waitForLoadState('networkidle');
                assert.equal(await page.locator('#library-list .teacher-material-item').count(), 0, 'late material module must not paint after navigation');
                assert.equal(await page.locator('#teacher-overview-view').evaluate(node => node.classList.contains('active')), true);
                assert.deepEqual(forbidden, []); assert.deepEqual(publicCatalogReads, []);
                assert.deepEqual(fixture.errors, []);
                console.log(`${mode}: held material module cannot paint into a departed view`);
                continue;
            }
            await page.waitForFunction(() => document.querySelectorAll('#library-list .teacher-material-item').length === 3);
            if (scenario.startsWith('reentrant-')) {
                await page.evaluate(local => {
                    window.__confirmCalls = 0;
                    window.confirm = () => {
                        window.__confirmCalls++;
                        teacherApp.clearTeacherVocabularySessionState();
                        teacherApp.currentUser = { ...teacherApp.currentUser, uid: 'replacement-actor', id: 'replacement-actor' };
                        teacherApp.showTeacherSection('overview');
                        teacherApp.saveToLocal({ ...local, words: [{ word: 'Replacement actor work', definition: 'Must survive old action.' }] });
                        return true;
                    };
                }, local);
                await action(page, scenario === 'reentrant-local' ? local.name : cloud.name,
                    scenario === 'reentrant-review' ? '.review-local-copy-btn' : '.delete-vocab-btn');
                await page.waitForLoadState('networkidle');
                assert.equal(await page.evaluate(() => window.__confirmCalls), 1);
                assert.equal(deletes.length, 0, 'confirmation retiring the owner must prevent an old cloud delete');
                assert.equal(await page.evaluate(id => teacherApp.getLocalVocabs().find(v => v.id === id)?.words[0].word, local.id), 'Replacement actor work',
                    'the old draft delete cannot remove the replacement actor draft');
                assert.equal(await page.locator('#teacher-overview-view').evaluate(node => node.classList.contains('active')), true,
                    'old Review must not change the replacement view');
            } else if (scenario === 'review-copy') {
                await item(page, cloud.name).getByText('Local copy available', { exact: true }).waitFor();
                assert.equal(await page.locator('#library-list .teacher-material-item').count(), 3, 'recovery does not duplicate the cloud item');
                await page.evaluate(cloud => teacherApp.saveToLocal({ ...cloud, words: [{ word: 'Fresh local recovery', definition: 'Changed after rendering.' }] }), cloud);
                await action(page, cloud.name, '.review-local-copy-btn');
                await page.locator('#teacher-editor-view.active').waitFor();
                assert.equal(await page.evaluate(() => teacherApp.vocabSet.words[0].word), 'Fresh local recovery');
                assert.match(page.url(), /copy=local/);
                assert.ok(dialogs.some(dialog => dialog.message.includes('cloud version may have changed')));
                assert.equal(deletes.length, 0);
            } else if (scenario === 'shape') {
                assert.equal(await page.evaluate(() => window.__materialCardFaces), mode === 'cards' ? 3 : 0,
                    'Rows must build their own face instead of manufacturing and discarding complete cards');
                assert.equal(await page.locator('#library-list .teacher-material-row').count(), mode === 'rows' ? 3 : 0);
                if (mode === 'rows') await item(page, remote.name).getByText('3 words', { exact: true }).waitFor();
                await item(page, remote.name).locator(mode === 'cards' ? '.student-vocab-card' : '.student-vocab-unit-row').click();
                await page.locator('#teacher-editor-view.active').waitFor();
                assert.equal(await page.locator('#vocab-name').inputValue(), remote.name);
                assert.equal(await page.locator('#vocab-editor-tab-details').getAttribute('aria-selected'), 'true');
                assert.equal(await page.locator('.teacher-unit-preview-frame').count(), 0);
                assert.equal(await page.locator('#vocab-editor-subtitle').textContent(), remote.name);
                assert.equal(await page.locator('#vocab-editor-panel-details .vocab-editor-panel-header').count(), 0);
                const documentBeforeLayout = await page.evaluate(() => JSON.stringify(teacherApp.vocabSet));
                for (const width of [1276, 850, 390, 320]) {
                    await page.setViewportSize({width, height:801});
                    const layout = await page.evaluate(() => {
                        const view = document.querySelector('#teacher-editor-view').getBoundingClientRect();
                        const heading = document.querySelector('.vocab-editor-heading').getBoundingClientRect();
                        const grid = document.querySelector('.vocab-details-grid').getBoundingClientRect();
                        const controls = ['vocab-subject', 'vocab-grade', 'vocab-week', 'vocab-trimester', 'vocab-month'].map(id => document.getElementById(id).getBoundingClientRect());
                        return {height:grid.bottom-view.top, headerHeight:heading.height,
                            aligned:controls.every(control => Math.abs(control.top-controls[0].top)<1),
                            touch:controls.every(control => control.height>=44),
                            fits:document.documentElement.scrollWidth<=innerWidth};
                    });
                    assert.equal(layout.fits, true, `Editor overflow at ${width}: ${JSON.stringify(layout)}`);
                    if (process.env.UI_TEACHER_MATERIAL_ACTIONS_SCREENSHOTS && [1276,390].includes(width)) await page.screenshot({path:`${process.env.UI_TEACHER_MATERIAL_ACTIONS_SCREENSHOTS}/${mode}-details-${width}.png`,fullPage:true,animations:'disabled'});
                    if (width === 1276) assert.ok(layout.height<430 && layout.headerHeight<72 && layout.aligned, `Compact desktop editor: ${JSON.stringify(layout)}`);
                    else assert.equal(layout.touch, true, `Editor touch controls at ${width}`);
                }
                assert.equal(await page.evaluate(() => JSON.stringify(teacherApp.vocabSet)), documentBeforeLayout);
                await page.locator('#vocab-name').focus();
                await page.keyboard.press('Tab');
                assert.equal(await page.locator('#vocab-desc').evaluate(control => control === document.activeElement), true);
                await page.keyboard.press('Tab');
                assert.equal(await page.locator('#vocab-subject').evaluate(control => control === document.activeElement), true);
                await page.setViewportSize({width:1440, height:1000});
                for (const tab of ['config', 'words']) {
                    await page.locator(`#vocab-editor-tab-${tab}`).click();
                    const panel = page.locator(`#vocab-editor-panel-${tab}`);
                    if (tab === 'config') {
                        await panel.locator('.vocabulary-grading-settings fieldset').waitFor({state:'visible'});
                        assert.equal(await panel.getByLabel('Base points', {exact:true}).isDisabled(), true);
                        assert.equal(await panel.locator('.vocabulary-grading-settings > p:not(.vocabulary-grading-status)').count(), 0);
                    }
                    assert.equal(await panel.locator('details, summary').count(), 0, `${tab} settings must not be collapsed`);
                    for (const width of [1276,390,320]) {
                        await page.setViewportSize({width,height:width === 320 ? 568 : 801});
                        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `${tab} overflow at ${width}`);
                        const scrolling = await page.evaluate(tab => {
                            const workspace = document.querySelector('#teacher-editor-view > .vocab-editor-workspace');
                            const panel = document.querySelector(`#vocab-editor-panel-${tab}`);
                            const content = panel.querySelector(tab === 'words' ? '.word-card' : '.activity-flow-choice');
                            const copies = Array.from({length:30}, () => content.cloneNode(true));
                            content.parentElement.append(...copies);
                            const fixed = [...document.querySelectorAll('#teacher-editor-view > .vocab-editor-heading, #teacher-editor-view > .vocab-editor-summary, #teacher-editor-view > .vocab-editor-tabs')];
                            workspace.scrollTop = 0;
                            const positions = fixed.map(element => element.getBoundingClientRect().top);
                            const before = content.getBoundingClientRect().top;
                            workspace.scrollTop = 250;
                            const result = {scrolled:workspace.scrollTop>0, moved:content.getBoundingClientRect().top<before,
                                fixed:fixed.every((element,index) => Math.abs(element.getBoundingClientRect().top-positions[index])<1),
                                height:workspace.clientHeight, contained:workspace.getBoundingClientRect().bottom<=innerHeight,
                                headerHeights:fixed.map(element => element.getBoundingClientRect().height), mainHeight:document.querySelector('main.teacher-main').clientHeight,
                                outerScroll:document.querySelector('main.teacher-main').scrollTop, bodyScroll:document.scrollingElement.scrollTop};
                            copies.forEach(copy => copy.remove());
                            workspace.scrollTop = 0;
                            return result;
                        }, tab);
                        if (process.env.UI_TEACHER_MATERIAL_ACTIONS_SCREENSHOTS && width===320) await page.screenshot({path:`${process.env.UI_TEACHER_MATERIAL_ACTIONS_SCREENSHOTS}/${mode}-${tab}-${width}.png`,fullPage:true,animations:'disabled'});
                        assert.ok(scrolling.scrolled && scrolling.moved && scrolling.fixed && scrolling.height>60 && scrolling.contained, `${tab} inner scrolling at ${width}: ${JSON.stringify(scrolling)}`);
                        assert.equal(scrolling.outerScroll, 0);
                        assert.equal(scrolling.bodyScroll, 0);
                        if (tab === 'config') {
                            if (width === 1276) assert.ok(await panel.locator('.activity-flow-choice').evaluateAll(rows => rows.every(row => row.getBoundingClientRect().height < 64)), 'Compact visible activity rows');
                            assert.equal(await panel.locator('#flow-matching').isVisible(), true);
                            if (width < 700) assert.ok(await panel.locator('#flow-matching').evaluate(control => control.getBoundingClientRect().height) >= 44);
                            assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `Advanced settings overflow at ${width}`);
                            assert.equal(await panel.getByLabel('Base points', {exact:true}).isVisible(), true);
                            if (width === 1276) {
                                assert.ok(await panel.locator('.vocabulary-grading-settings').evaluate(element => element.getBoundingClientRect().height)<90, 'Compact desktop grading row');
                                assert.ok(await panel.locator('#activity-preset-controls').evaluate(element => element.getBoundingClientRect().height)<48, 'Compact desktop preset row');
                            }
                        } else {
                            const heights = await panel.locator('.word-card').evaluateAll(rows => rows.map(row => row.getBoundingClientRect().height));
                            const maximumRowHeight = width === 1276 ? 64 : width < 360 ? 168 : 144;
                            assert.ok(heights.length === 3 && heights.every(height => height <= maximumRowHeight), `Compact word rows at ${width}: ${heights}`);
                            assert.equal(await panel.getByRole('button', {name:'Edit Device', exact:true}).isVisible(), true);
                        }
                        if (process.env.UI_TEACHER_MATERIAL_ACTIONS_SCREENSHOTS && [1276,390].includes(width)) await page.screenshot({path:`${process.env.UI_TEACHER_MATERIAL_ACTIONS_SCREENSHOTS}/${mode}-${tab}-${width}.png`,fullPage:true,animations:'disabled'});
                    }
                }
                assert.equal(await page.locator('#vocab-data-readiness [data-issue="missing-examples"]').isVisible(), false);
                for (const width of [1276, 390, 320]) {
                    await page.setViewportSize({ width, height: width === 320 ? 568 : 801 });
                    await page.locator('#vocab-issues-button').click();
                    const bounds = await page.locator('#vocab-issues-panel').boundingBox();
                    assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= width, `Issues panel fits at ${width}`);
                    assert.ok(bounds.y >= 0 && bounds.y + bounds.height <= (width === 320 ? 568 : 801), `Issues panel height fits at ${width}: ${JSON.stringify(bounds)}`);
                    if (process.env.UI_TEACHER_MATERIAL_ACTIONS_SCREENSHOTS) await page.screenshot({path:`${process.env.UI_TEACHER_MATERIAL_ACTIONS_SCREENSHOTS}/${mode}-issues-${width}.png`,animations:'disabled'});
                    await page.locator('#close-vocab-issues').click();
                    assert.equal(await page.locator('#vocab-issues-panel').isVisible(), false);
                }
                await page.locator('#vocab-issues-button').click();
                assert.equal(await page.locator('#vocab-data-readiness [data-issue="missing-examples"]').isVisible(), true);
                await page.locator('#vocab-issues').press('Escape');
                assert.equal(await page.locator('#vocab-issues-button').getAttribute('aria-expanded'), 'false');
                assert.equal(await page.locator('#vocab-issues-button').evaluate(element => element === document.activeElement), true);
                await page.locator('#vocab-issues-button').click();
                await page.locator('body').click({ position: { x: 2, y: 2 } });
                assert.equal(await page.locator('#vocab-issues-panel').isVisible(), false);
                await page.locator('#vocab-issues-button').click();
                await page.locator('[data-issue="missing-examples"] button').click();
                assert.equal(await page.locator('#example-input').evaluate(element => element === document.activeElement), true);
                assert.equal(await page.locator('#vocab-issues-panel').isVisible(), false);
                await page.locator('#word-modal .close-word-editor').first().click();
                const originalIssueWords = await page.evaluate(() => {
                    const original = teacherApp.vocabSet.words;
                    window.__originalIssueWords = original;
                    teacherApp.vocabSet.words = [];
                    teacherApp.renderVocabularyDataReadiness();
                    return original.length;
                });
                assert.ok(originalIssueWords > 0);
                assert.equal(await page.locator('#vocab-issues-button').isVisible(), false);
                await page.evaluate(() => {
                    teacherApp.vocabSet.words = window.__originalIssueWords;
                    delete window.__originalIssueWords;
                    teacherApp.renderVocabularyDataReadiness();
                });
                await page.locator('#teacher-editor-view > .vocab-editor-workspace').evaluate(element => { element.scrollTop=150; });
                await page.locator('#vocab-editor-tab-config').click();
                assert.equal(await page.locator('#teacher-editor-view > .vocab-editor-workspace').evaluate(element => element.scrollTop), 0);
                await page.locator('#vocab-editor-tab-words').click();
                await page.locator('#vocab-word-filter').fill('Router');
                assert.equal(await page.locator('#words-container .word-card').count(), 1);
                await page.locator('#vocab-word-filter').fill('');
                await page.getByRole('button', {name:'Edit Device', exact:true}).click();
                assert.equal(await page.locator('#word-input').inputValue(), 'Device');
                assert.equal(await page.locator('#word-modal').getAttribute('role'), 'region');
                assert.equal(await page.locator('#word-modal').getAttribute('aria-modal'), null);
                for (const width of [1276,390,320]) {
                    await page.setViewportSize({width,height:width === 320 ? 568 : 801});
                    const geometry = await page.locator('#word-modal').evaluate(panel => {
                        const body = panel.querySelector('.word-editor-body');
                        const footer = panel.querySelector('.word-editor-footer');
                        const before = footer.getBoundingClientRect().top;
                        const spacer = document.createElement('div'); spacer.style.height = '1000px'; body.append(spacer);
                        body.scrollTop = 200;
                        const result = {height:body.clientHeight, scrolled:body.scrollTop>0, footerFixed:footer.getBoundingClientRect().top===before,
                            width:panel.getBoundingClientRect().width, workspaceWidth:panel.parentElement.getBoundingClientRect().width,
                            actionsVisible:[...footer.querySelectorAll('button')].every(button => {const bounds=button.getBoundingClientRect(); return bounds.top>=0 && bounds.bottom<=innerHeight;}),
                            fits:document.documentElement.scrollWidth<=innerWidth, inert:panel.closest('[inert]')!==null};
                        spacer.remove(); body.scrollTop=0;
                        return result;
                    });
                    assert.ok(geometry.height>40 && geometry.scrolled && geometry.footerFixed && geometry.actionsVisible && geometry.fits && !geometry.inert, `Inline word editor at ${width}: ${JSON.stringify(geometry)}`);
                    assert.equal(await page.locator('#words-container').isVisible(), width===1276);
                    if (width===1276) assert.ok(geometry.width>geometry.workspaceWidth*.58, `Wider word editor: ${JSON.stringify(geometry)}`);
                    if (process.env.UI_TEACHER_MATERIAL_ACTIONS_SCREENSHOTS) await page.screenshot({path:`${process.env.UI_TEACHER_MATERIAL_ACTIONS_SCREENSHOTS}/${mode}-word-editor-${width}.png`,fullPage:true,animations:'disabled'});
                }
                await page.locator('#def-input').fill('Unsaved changes must be discarded by Cancel.');
                await page.locator('#word-modal').getByRole('button', {name:'Cancel', exact:true}).click();
                assert.equal(await page.evaluate(() => JSON.stringify(teacherApp.vocabSet)), documentBeforeLayout, 'Browsing tabs and opening controls must preserve the complete vocabulary');
                await page.setViewportSize({width:1276,height:801});
                await page.evaluate(() => { window.__wordOriginalSave=teacherApp.triggerAutoSave; window.__wordSaves=0; teacherApp.triggerAutoSave=()=>window.__wordSaves++; teacherApp.vocabSet.words[0].legacyMarker='retain'; });
                await page.getByRole('button', {name:'Edit Device', exact:true}).click();
                await page.locator('#def-input').fill('An updated definition.');
                await page.locator('#example-input').fill('A Device connects computers.');
                await page.locator('#pos-input').selectOption('noun');
                await page.locator('#difficulty-input').selectOption('2');
                await page.locator('#synonyms-input').fill('tool, gadget, tool');
                await page.locator('#antonyms-input').fill('output');
                await page.locator('#save-word-btn').click();
                const edited = await page.evaluate(() => ({word:teacherApp.vocabSet.words[0], saves:window.__wordSaves}));
                assert.equal(edited.saves, 1);
                assert.equal(edited.word.definition, 'An updated definition.');
                assert.equal(edited.word.legacyMarker, 'retain');
                assert.deepEqual(edited.word.synonyms, ['tool','gadget']);
                assert.deepEqual(edited.word.antonyms, ['output']);
                assert.equal(edited.word.difficulty, 2);
                assert.equal(edited.word.part_of_speech, 'noun');
                assert.equal(await page.locator('#words-container .edit-btn[data-index="0"]').evaluate(button => button===document.activeElement), true);
                await page.locator('#add-word-btn').click();
                await page.locator('#save-word-btn').click();
                await page.locator('#word-editor-error').filter({hasText:'Word and Definition are required'}).waitFor();
                assert.equal(await page.evaluate(() => window.__wordSaves), 1);
                await page.locator('#word-input').fill('Gateway');
                await page.locator('#def-input').fill('An entry point to a network.');
                await page.locator('#example-input').fill('The gateway joins two networks.');
                await page.locator('#save-word-btn').click();
                assert.equal(await page.evaluate(() => teacherApp.vocabSet.words.length), 4);
                assert.equal(await page.evaluate(() => window.__wordSaves), 2);
                await page.getByRole('button', {name:'Edit Device', exact:true}).click();
                await page.locator('#def-input').fill('Keep this unsaved draft when switching is declined.');
                await page.evaluate(() => { window.__wordOriginalConfirm=window.confirm; window.confirm=()=>false; });
                await page.getByRole('button', {name:'Edit Router', exact:true}).click();
                assert.equal(await page.locator('#word-input').inputValue(), 'Device');
                assert.equal(await page.locator('#def-input').inputValue(), 'Keep this unsaved draft when switching is declined.');
                await page.evaluate(() => { window.confirm=window.__wordOriginalConfirm; });
                await page.locator('#word-modal').getByRole('button', {name:'Cancel', exact:true}).click();
                await page.getByRole('button', {name:'Edit Device', exact:true}).click();
                const beforeStaleSave = await page.evaluate(() => { teacherApp.vocabSet=JSON.parse(JSON.stringify(teacherApp.vocabSet)); return JSON.stringify(teacherApp.vocabSet); });
                await page.locator('#def-input').fill('Must not overwrite another document.');
                await page.locator('#save-word-btn').click();
                assert.equal(await page.evaluate(() => JSON.stringify(teacherApp.vocabSet)), beforeStaleSave);
                assert.equal(await page.evaluate(() => window.__wordSaves), 2);
                await page.locator('#add-word-btn').click();
                await page.locator('#word-input').press('Escape');
                assert.equal(await page.locator('#word-modal').isVisible(), false);
                await page.evaluate(snapshot => { teacherApp.vocabSet=JSON.parse(snapshot); teacherApp.triggerAutoSave=window.__wordOriginalSave; teacherApp.renderWords(); }, documentBeforeLayout);
                await page.locator('#vocab-editor-tab-details').click();
                await page.setViewportSize({width:1440,height:1000});
                const previewRequests = [];
                context.on('request', request => {
                    if (/\/(?:rest|auth|storage|functions)\/v1\//.test(request.url()) && request.frame().page() !== page) previewRequests.push(request.url());
                });
                const previewTab = async trigger => {
                    const opened = page.waitForEvent('popup');
                    await trigger();
                    const preview = await opened;
                    await preview.addLocatorHandler(preview.getByRole('button', { name: 'Skip guide', exact: true }), locator => locator.click());
                    await preview.locator('#activity-menu-view:not(.hidden)').waitFor();
                    assert.equal(await preview.evaluate(() => window.opener), null);
                    return preview;
                };
                await page.evaluate(() => Object.defineProperty(crypto, 'randomUUID', {value:undefined, configurable:true}));
                const preview = await previewTab(() => page.locator('#preview-vocabulary-tab-btn').click());
                assert.equal(await page.locator('#teacher-editor-view.active').count(), 1);
                const storageBefore = await page.evaluate(() => JSON.stringify({...localStorage}));
                await preview.locator('[data-activity=flashcards]').click();
                await preview.locator('#activity-view:not(.hidden)').waitFor();
                assert.equal(await page.evaluate(() => JSON.stringify({...localStorage})), storageBefore, 'preview activity storage must not change teacher or student data');
                await preview.close();
                await page.locator('#vocab-editor-tab-words').click();
                await page.locator('#back-to-dashboard').click();
                await item(page, local.name).waitFor();
                const menuPreview = await previewTab(() => action(page, local.name, '.preview-vocab-btn'));
                const closed = menuPreview.waitForEvent('close');
                await menuPreview.locator('#back-to-vocab').click();
                await closed;
                assert.deepEqual(previewRequests, [], 'preview tabs must not access student or teacher backend data');
                assert.equal(await page.evaluate(() => window.__materialPreviewScreens), 0, 'vocabulary preview never crowds the teacher workspace');
                await action(page, cloud.name, '.assign-vocab-btn');
                assert.deepEqual(await page.evaluate(() => window.__materialAssignments), [{ materialId: cloudId, kind: 'vocabulary' }]);
                await action(page, local.name, '.edit-vocab-btn');
                await page.locator('#teacher-editor-view.active').waitFor();
                assert.equal(await page.locator('#vocab-name').inputValue(), local.name);
                assert.equal(await page.locator('#vocab-editor-tab-details').getAttribute('aria-selected'), 'true');
                await page.evaluate(() => { window.__originalOpen = window.open; window.open = () => null; });
                await page.locator('#preview-vocabulary-tab-btn').click();
                await page.getByRole('alert').filter({hasText:'Allow pop-ups for this site'}).waitFor();
                await page.evaluate(() => { window.open = window.__originalOpen; });
            } else if (scenario === 'role') {
                assert.equal(await page.locator('#library-list .assign-vocab-btn').count(), 0,
                    'the adapter must omit Assign without the teacher-role capability');
                assert.equal(await page.locator('#library-list .delete-vocab-btn').count(), 2, 'local and cloud delete remain independent of Assign visibility');
            } else if (scenario === 'local-delete') {
                await action(page, local.name, '.delete-vocab-btn');
                await item(page, local.name).waitFor({ state: 'detached' });
                assert.equal(await page.evaluate(id => teacherApp.getLocalVocabs().some(v => v.id === id), local.id), false);
                assert.equal(deletes.length, 0, 'draft deletion must not dispatch cloud deletion');
                await item(page, cloud.name).waitFor();
                assert.equal(await item(page, cloud.name).count(), 1);
            } else if (scenario === 'stale-actions') {
                await page.evaluate(() => {
                    window.__staleActions = [...document.querySelectorAll('#library-list :is(.delete-vocab-btn, .assign-vocab-btn, .edit-vocab-btn, .preview-vocab-btn, .review-local-copy-btn)')];
                    window.__materialDocumentBefore = JSON.stringify(teacherApp.vocabSet);
                    teacherApp.showTeacherSection('overview');
                    window.__staleActions.forEach(button => button.click());
                });
                await page.waitForLoadState('networkidle');
                assert.equal(deletes.length, 0);
                assert.equal(dialogs.length, 0, 'stale action must not even ask to delete');
                assert.deepEqual(await page.evaluate(() => window.__materialAssignments), []);
                assert.equal(await page.evaluate(() => window.__materialPreviewScreens), 0);
                assert.equal(await page.evaluate(() => JSON.stringify(teacherApp.vocabSet) === window.__materialDocumentBefore), true);
                assert.equal(await page.evaluate(id => teacherApp.getLocalVocabs().some(v => v.id === id), local.id), true);
            } else {
                assert.equal(await item(page, cloud.name).locator('.assign-vocab-btn').count(), 1, 'current cloud teacher item has Assign');
                assert.equal(await item(page, local.name).locator('.assign-vocab-btn').count(), 0);
                assert.equal(await item(page, remote.name).locator('.delete-vocab-btn').count(), 0);
                const before = metadataReads;
                await action(page, cloud.name, '.delete-vocab-btn');
                if (scenario === 'cloud-stale-ack') {
                    await bounded(entered.promise, 'Cloud delete did not reach the mocked backend');
                    await page.evaluate(() => {
                        teacherApp.clearTeacherVocabularySessionState(); teacherApp.showTeacherSection('overview');
                        document.querySelector('#library-list').textContent = 'Replacement view marker';
                    });
                    const readsAfterLeaving = metadataReads;
                    release.resolve(); await page.waitForLoadState('networkidle');
                    assert.equal(metadataReads, readsAfterLeaving, 'late acknowledgment cannot refresh a replacement browser');
                    assert.equal(await page.locator('#library-list').textContent(), 'Replacement view marker');
                    assert.equal(await page.locator('#teacher-overview-view').evaluate(node => node.classList.contains('active')), true);
                } else if (scenario === 'cloud-failure') {
                    await page.waitForFunction(() => !document.querySelector('#library-list [aria-busy="true"]'));
                    await page.waitForLoadState('networkidle');
                    assert.equal(await item(page, cloud.name).count(), 1, 'failed deletion cannot remove the item');
                    assert.equal(metadataReads, before, 'failed deletion cannot refresh as if acknowledged');
                    assert.ok(dialogs.some(dialog => dialog.type === 'alert' && /Could not delete/.test(dialog.message)));
                } else {
                    await item(page, cloud.name).waitFor({ state: 'detached' });
                    await item(page, local.name).waitFor();
                    await item(page, remote.name).waitFor();
                    assert.ok(metadataReads > before, 'acknowledged current delete refreshes the real catalog');
                    assert.equal(await item(page, local.name).count(), 1);
                    assert.equal(await item(page, remote.name).count(), 1);
                }
                assert.deepEqual(deletes, [{ id: `eq.${cloudId}`, school: `eq.${ids.school}` }]);
            }
            assert.deepEqual(forbidden, [], 'all backend traffic stays in the isolated mock fixture');
            assert.deepEqual(publicCatalogReads, [], 'Authenticated catalogue never requests the retired manifest');
            assert.deepEqual(fixture.errors, []);
            console.log(`${mode}/${scenario}: real private material actions passed`);
        } finally { release.resolve(); await context.close(); }
    }
} finally { await browser?.close(); server?.kill(); }
