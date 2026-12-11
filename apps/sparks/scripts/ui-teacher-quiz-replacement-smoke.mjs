import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { teacherFeatureIds as ids, installTeacherFeatureFixture } from './lib/teacher-feature-fixture.mjs';
import { ensureViteServer } from './lib/local-vite-server.mjs';

const port = Number(process.env.UI_TEACHER_QUIZ_REPLACEMENT_PORT || 19877);
const baseUrl = `http://127.0.0.1:${port}`;
const built = process.env.UI_TEACHER_QUIZ_REPLACEMENT_DIST === '1';
const vocabularies = ['Networks', 'Protocols'].map((name, index) => ({
    id: `quiz-replacement-${index}`, name, subjectSlug: ids.subject, grades: ['6'],
    trimester: 'IT', month: 'march', week: index + 1, activitySettings: {},
    words: Array.from({ length: 6 }, (_, word) => ({ word: `${name} term ${word + 1}`, definition: `${name} definition ${word + 1}` }))
}));
const entries = vocabularies.map((vocabulary, index) => ({ ...vocabulary,
    path: `vocabularies/quiz-replacement-${index}.json`, wordCount: vocabulary.words.length }));
const readRpcs = new Set(['my_school_access_v1', 'v2_my_school_access', 'get_school_settings_v1', 'v2_get_school_settings',
    'list_teaching_classes_v1', 'v2_list_teaching_classes', 'list_vocabulary_metadata_school_v1', 'v2_list_vocabulary_metadata',
    'list_school_years_v1', 'v2_list_school_years', 'class_roster_v1', 'v2_class_roster',
    'list_student_identity_roster_school_v1', 'v2_list_student_identity_roster',
    'list_student_progress_summaries_school_v1', 'v2_list_student_progress_summaries',
    'list_student_roster_filters_school_v1', 'v2_list_student_roster_filters',
    'get_student_progress_school_v3', 'v2_get_student_progress_school',
    'teacher_student_insight_v1', 'v2_teacher_student_insight']);
let server, browser;
try {
    server = await ensureViteServer({ baseUrl, probePath: '/teacher.html', host: '127.0.0.1', port,
        ...(built ? { args: ['vite', 'preview', '--outDir', 'dist-desktop', '--host', '127.0.0.1', '--port', String(port), '--strictPort'] } : {}) });
    browser = await chromium.launch();
    const context = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 1440, height: 1000 } });
    const page = await context.newPage();
    const fixture = await installTeacherFeatureFixture(page);
    const errors = [], unexpectedBackend = [], failedResponses = [], savedQuizzes = new Map();
    const spark = { id: 'quiz-spark-fixture', title: 'Measuring carefully', teacher_subject_id: ids.subject,
        target_grades: ['6', '7'], spark_text: 'A model represents an object. Check its length, width and height.',
        grade_questions: { '6': [{ id: 'six-choice', type: 'multiple_choice', prompt: 'What represents an object?', options: ['A model', 'A folder'], correctOption: 0 },
            { id: 'six-written', type: 'short_text', prompt: 'Why should you check each dimension?' }],
        '7': [{ id: 'seven-written', type: 'short_text', prompt: 'How could a scale error affect the model?' }] } };
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    page.on('response', response => { if (response.status() >= 400) failedResponses.push(`${response.status()} ${new URL(response.url()).pathname}`); });
    // The fixture owns authentication/read responses. Reject writes and any
    // accidental backend outside that synthetic host before network dispatch.
    await page.route(/\/(?:rest|auth|storage|functions)\/v1(?:\/|$)/, async route => {
        const request = route.request(), url = new URL(request.url());
        if (url.hostname === 'teacher-feature-fixture.supabase.co') {
            const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,POST,PATCH,OPTIONS', 'access-control-expose-headers': 'content-range' };
            if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
            const offset = Number(url.searchParams.get('offset') || 0);
            if (url.pathname.endsWith('/teacher_quiz_drafts')) return route.fulfill({ json: [...savedQuizzes.values()].slice(offset), headers: { ...headers, 'content-range': `0-0/${savedQuizzes.size}` } });
            if (url.pathname.endsWith('/weekly_sparks') || url.pathname.endsWith('/v_weekly_sparks')) return route.fulfill({ json: offset ? [] : [spark], headers: { ...headers, 'content-range': '0-0/1' } });
            if (url.pathname.endsWith('/rpc/v2_save_teacher_quiz_draft') || url.pathname.endsWith('/rpc/save_teacher_quiz_draft_v1')) {
                const body = request.postDataJSON();
                const previous = savedQuizzes.get(body.p_quiz_id);
                assert.equal(body.p_expected_revision, previous?.revision || 0);
                const row = { quiz_id: body.p_quiz_id, draft: body.p_draft, revision: (previous?.revision || 0) + 1 };
                savedQuizzes.set(body.p_quiz_id, row);
                return route.fulfill({ json: row, headers });
            }
        }
        const rpc = url.pathname.includes('/rpc/');
        const allowedRead = ['GET', 'HEAD', 'OPTIONS'].includes(request.method())
            || request.method() === 'POST' && rpc && readRpcs.has(url.pathname.split('/').at(-1));
        if (url.hostname !== 'teacher-feature-fixture.supabase.co' || !allowedRead) {
            unexpectedBackend.push(`${request.method()} ${url.pathname}`);
            return route.abort('blockedbyclient');
        }
        return route.fallback();
    });
    // The authenticated catalogue is private. Real scoped drafts supply Quiz inputs.

    for (const [index, entry] of entries.entries()) {
        await page.route(`**/${entry.path}*`, route => route.fulfill({ json: vocabularies[index] }));
    }
    const route = `#/teacher/vocabulary?subject=${ids.subject}&grade=6&trimester=IT&month=march&mode=quizzes`;
    await page.goto(`${baseUrl}/teacher.html#/teacher/overview`);
    await page.waitForFunction(() => window.teacherApp?.isAuthenticated && teacherApp.routeReady && !teacherApp.isApplyingRoute);
    await page.evaluate(async ({ vocabularies, route }) => {
        vocabularies.forEach(vocab => teacherApp.saveToLocal(vocab));
        const next = teacherApp.parseRoute(route);
        teacherApp.setRoute(next);
        await teacherApp.applyRoute(next);
    }, { vocabularies, route });
    await page.locator('#teacher-dashboard-view.active').waitFor();
    assert.equal(await page.locator('#tab-quizzes, #teacher-quizzes-view, [data-content-destination="quizzes"]').count(), 0);
    const openVocabulary = async index => {
        await page.evaluate(async id => { await teacherApp.loadVocabularyById(id, { localCopy: true }); }, vocabularies[index].id);
        await page.locator('#teacher-editor-view.active').waitFor();
        await page.locator('#generate-quiz-btn').click();
    };

    const activeDraft = () => page.evaluate(() => {
        const keys = Object.keys(localStorage).filter(key => key.startsWith('teacher_quiz_builder_active_draft:'));
        return { keys, values: keys.map(key => JSON.parse(localStorage.getItem(key))),
            unscoped: localStorage.getItem('teacher_quiz_builder_active_draft'),
            document: JSON.parse(JSON.stringify(teacherApp.vocabSet)), generation: teacherApp.teacherVocabularyDocumentGeneration };
    });
    const waitEditor = name => page.waitForFunction(name =>
        document.querySelector('#quiz-maker-view')?.classList.contains('active')
        && document.querySelector('#quiz-title-input')?.value === name
        && document.querySelectorAll('#quiz-section-list .quiz-section-card').length > 0, name);
    const waitVocabularyQuizzes = async () => {
        await page.locator('#teacher-editor-view.active').waitFor();
        await page.locator('#vocab-editor-panel-quizzes:not(.hidden)').waitFor();
        await page.locator('#vocab-quizzes-list .vocab-quiz-row').first().waitFor();
        assert.equal(await page.locator('#tab-vocabulary').getAttribute('aria-selected'), 'true');
    };
    const exerciseControls = async title => {
        await page.locator('[data-quiz-tool-tab="details"]').click();
        await page.locator('#quiz-title-input').fill(title);
        assert.ok((await page.locator('#quiz-questions-list').innerText()).includes(title), 'Details update the live document');
        await page.locator('[data-quiz-tool-tab="build"]').click();
        await page.locator('#generate-questions-btn').click();
        assert.ok(await page.locator('#quiz-questions-list .doc-q-card').count() > 0, 'Generate populates question editor');
        let beforePreview = (await activeDraft()).values[0].state;
        await page.locator('.quiz-section-card').first().locator('[data-field="points"]').fill('4');
        const popupPromise = context.waitForEvent('page');
        await page.locator('#quiz-maker-preview-btn').click();
        const expectedPreview = structuredClone(beforePreview);
        expectedPreview.quizSections[0].points = 4;
        expectedPreview.questions = expectedPreview.questions.map(question => question.sectionId === expectedPreview.quizSections[0].id ? { ...question, points: 4 } : question);
        expectedPreview.meta.rubric.find(row => row.title === 'Content:').points = expectedPreview.questions.reduce((sum, question) => sum + question.points, 0);
        beforePreview = (await activeDraft()).values[0].state;
        assert.deepEqual(beforePreview, expectedPreview, 'Opening preview applies queued points edits without regenerating any questions');
        const popup = await popupPromise;
        popup.on('pageerror', error => errors.push(error.message));
        await popup.locator('.document-page').first().waitFor();
        assert.ok((await popup.locator('#quiz-questions-list').innerText()).includes(title));
        assert.equal(await popup.evaluate(() => window.opener), null);
        assert.equal(await popup.locator('[contenteditable="true"], .quiz-question-reorder').count(), 0);
        assert.equal(await popup.evaluate(() => localStorage.length), 0);
        assert.equal(await popup.locator('.doc-q-card').count(), beforePreview.questions.length);
        assert.equal(await popup.locator('.document-page').first().evaluate(element => getComputedStyle(element).fontSize), '16px');
        const previewText = await popup.locator('#quiz-questions-list').innerText();
        await page.locator('[data-quiz-tool-tab="details"]').click();
        await page.locator('#quiz-title-input').fill(`${title} changed after preview`);
        assert.equal(await popup.locator('#quiz-questions-list').innerText(), previewText, 'Open preview is an independent snapshot');
        await page.locator('#quiz-title-input').fill(title);
        await page.locator('[data-quiz-tool-tab="build"]').click();
        for (const width of [1276, 390, 320]) {
            await popup.setViewportSize({ width, height: 801 });
            await popup.waitForFunction(() => document.querySelector('.document-page').getBoundingClientRect().right <= innerWidth);
            assert.equal(await popup.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
        }
        await popup.emulateMedia({ media: 'print' });
        assert.equal(await popup.locator('.quiz-preview-toolbar').isVisible(), false);
        assert.equal(await popup.locator('.document-page').first().evaluate(element => getComputedStyle(element).zoom), '1');
        assert.equal(await popup.locator('#quiz-questions-list').evaluate(element => Math.round(element.getBoundingClientRect().width)), 320, 'Print layout uses the full page width, not the small-screen preview width');
        assert.deepEqual((await activeDraft()).values[0].state, beforePreview, 'Preview must not change the draft');
        await popup.close();
        const draft = await activeDraft();
        assert.equal(draft.keys.length, 1);
        assert.ok(draft.keys[0].includes(ids.teacher), 'Draft belongs to the active teacher');
        assert.equal(draft.unscoped, null);
        assert.equal(draft.values[0].state.meta.title, title);
        assert.equal(draft.values[0].vocabSet.id, draft.document.id);
        return draft;
    };

    await openVocabulary(0);
    await waitEditor('Networks');
    await page.evaluate(() => { window.originalQuizWindowOpen = window.open; window.open = () => null; });
    await page.locator('#quiz-maker-preview-btn').click();
    await page.getByRole('alert').filter({ hasText: 'Allow pop-ups' }).waitFor();
    // Browser-setting guidance must survive the normal four-second toast expiry.
    await page.waitForTimeout(4400);
    assert.equal(await page.getByRole('alert').filter({ hasText: 'Allow pop-ups' }).isVisible(), true);
    await page.getByRole('alert').filter({ hasText: 'Allow pop-ups' }).getByRole('button', { name: 'Dismiss notification' }).click();
    await page.getByRole('alert').filter({ hasText: 'Allow pop-ups' }).waitFor({ state: 'detached' });
    await page.evaluate(() => { window.open = window.originalQuizWindowOpen; delete window.originalQuizWindowOpen; });
    const originalQuestions = (await activeDraft()).values[0].state.questions;
    await page.locator('.quiz-question-move-down').first().click();
    assert.deepEqual((await activeDraft()).values[0].state.questions[1], originalQuestions[0], 'Question reorder remains available in the editor');
    const beforeSectionMove = (await activeDraft()).values[0].state.questions;
    await page.locator('.quiz-section-down').first().click();
    const afterSectionMove = (await activeDraft()).values[0].state.questions;
    assert.deepEqual([...afterSectionMove].sort((first, second) => first.id.localeCompare(second.id)), [...beforeSectionMove].sort((first, second) => first.id.localeCompare(second.id)), 'Moving sections preserves every generated question and answer');
    assert.match(await page.locator('.document-page .section-header').first().innerText(), /True or False/, 'Section moves update the live page immediately');
    await page.locator('.quiz-section-up').nth(1).click();
    const beforeDrag = (await activeDraft()).values[0].state.questions;
    const dragPageIndex = await page.locator('.document-page').evaluateAll(pages => pages.findIndex(paper => paper.querySelectorAll(':scope > .doc-q-card').length >= 2));
    const dragCards = page.locator('.document-page').nth(dragPageIndex).locator(':scope > .doc-q-card');
    const dragIndex = Number(await dragCards.first().getAttribute('data-index'));
    const dropIndex = Number(await dragCards.nth(1).getAttribute('data-index'));
    await dragCards.first().evaluate(card => card.scrollIntoView({ block: 'center' }));
    const dragHandle = await dragCards.first().locator('.quiz-question-drag-handle').boundingBox();
    const dropTarget = await dragCards.nth(1).boundingBox();
    await page.mouse.move(dragHandle.x + dragHandle.width / 2, dragHandle.y + dragHandle.height / 2);
    await page.mouse.down();
    await page.mouse.move(dragHandle.x + dragHandle.width / 2, dragHandle.y + dragHandle.height / 2 + 10, { steps: 4 });
    await page.locator('.quiz-question-chosen').first().waitFor();
    await page.mouse.move(dropTarget.x + 20, dropTarget.y + dropTarget.height - 4, { steps: 20 });
    await page.waitForFunction(({ dragPageIndex, dragIndex }) => [...document.querySelectorAll('.document-page')[dragPageIndex].querySelectorAll(':scope > .doc-q-card')]
        .filter(card => !card.classList.contains('quiz-question-dragging') && getComputedStyle(card).display !== 'none')[1]?.dataset.index === String(dragIndex), { dragPageIndex, dragIndex });
    await page.mouse.up();
    await page.waitForFunction(({ firstId, dropIndex }) => {
        const key = Object.keys(localStorage).find(key => key.startsWith('teacher_quiz_builder_active_draft:'));
        return JSON.parse(localStorage.getItem(key)).state.questions[dropIndex].id === firstId;
    }, { firstId: beforeDrag[dragIndex].id, dropIndex });
    assert.deepEqual((await activeDraft()).values[0].state.questions[dropIndex], beforeDrag[dragIndex], 'Dragging the live page moves the same question without regenerating it');
    assert.equal(await page.locator('#quiz-maker-view details').count(), 0);
    assert.ok(await page.locator('.quiz-section-card').first().evaluate(section => section.getBoundingClientRect().height) < 135, 'Desktop sections use compact rows');
    assert.equal(await page.locator('label[for="quiz-section-type-select"]').innerText(), 'Add a section');
    assert.equal(await page.locator('#generate-questions-btn').innerText(), 'Regenerate whole quiz');
    assert.equal(await page.locator('.quiz-section-number').first().innerText(), '1.');
    assert.equal(await page.locator('.quiz-section-card').first().locator('[data-field="count"]').getAttribute('aria-label'), 'Section 1: Questions');
    assert.ok(await page.locator('.quiz-section-fields').first().evaluate(fields => {
        const inputs = [...fields.querySelectorAll('input')].map(input => input.getBoundingClientRect());
        return inputs.every(input => input.width >= 100) && inputs[0].top === inputs[1].top;
    }), 'Section values have aligned, comfortably sized fields');
    assert.ok(await page.locator('.quiz-question-reorder').first().evaluate(controls => Number(getComputedStyle(controls).opacity) >= .8), 'Live question controls remain visible without hovering');
    const firstCount = page.locator('.quiz-section-card').first().locator('[data-field="count"]');
    const beforeRegenerate = (await activeDraft()).values[0].state;
    await page.locator('.quiz-section-regenerate').first().click();
    const afterRegenerate = (await activeDraft()).values[0].state;
    assert.deepEqual(afterRegenerate.quizSections, beforeRegenerate.quizSections, 'Section regeneration preserves all settings');
    assert.deepEqual(afterRegenerate.questions.filter(question => question.type !== 'mc'), beforeRegenerate.questions.filter(question => question.type !== 'mc'), 'Section regeneration leaves other sections unchanged');
    const previousIds = new Set(beforeRegenerate.questions.map(question => question.id));
    assert.ok(afterRegenerate.questions.filter(question => question.type === 'mc').every(question => !previousIds.has(question.id)), 'Section button regenerates only the selected questions');
    assert.equal(await page.locator('.quiz-section-regenerate').first().evaluate(button => button === document.activeElement), true);
    const beforeQuestionRegeneration = (await activeDraft()).values[0].state.questions;
    await page.locator('.quiz-question-regenerate').first().click();
    const afterQuestionRegeneration = (await activeDraft()).values[0].state.questions;
    assert.deepEqual(afterQuestionRegeneration.slice(1), beforeQuestionRegeneration.slice(1));
    assert.equal(afterQuestionRegeneration[0].id, beforeQuestionRegeneration[0].id);
    assert.equal(afterQuestionRegeneration[0].points, beforeQuestionRegeneration[0].points);
    assert.equal(await page.locator('.quiz-question-regenerate').first().evaluate(button => button === document.activeElement), true);
    const beforeSectionEdit = (await activeDraft()).values[0].state.questions;
    assert.equal(await firstCount.getAttribute('max'), '6');
    await firstCount.fill('35');
    assert.equal(await firstCount.inputValue(), '6', 'Typing above the source vocabulary size clamps the control');
    await page.waitForFunction(() => {
        const key = Object.keys(localStorage).find(key => key.startsWith('teacher_quiz_builder_active_draft:'));
        return JSON.parse(localStorage.getItem(key)).state.questions.filter(question => question.type === 'mc').length === 6;
    });
    const afterSectionEdit = (await activeDraft()).values[0].state.questions;
    assert.deepEqual(afterSectionEdit.filter(question => question.type !== 'mc'), beforeSectionEdit.filter(question => question.type !== 'mc'), 'Changing MC count preserves all other question objects and order');
    assert.deepEqual(afterSectionEdit.filter(question => question.type === 'mc').slice(0, 5), beforeSectionEdit.filter(question => question.type === 'mc'), 'Increasing a count preserves its existing questions');
    const pointInput = page.locator('.quiz-section-card').first().locator('[data-field="points"]');
    await pointInput.fill('4');
    await page.waitForFunction(() => {
        const key = Object.keys(localStorage).find(key => key.startsWith('teacher_quiz_builder_active_draft:'));
        return JSON.parse(localStorage.getItem(key)).state.questions.filter(question => question.type === 'mc').every(question => question.points === 4);
    });
    assert.deepEqual((await activeDraft()).values[0].state.questions, afterSectionEdit.map(question => question.type === 'mc' ? { ...question, points: 4 } : question), 'Points edits do not regenerate any content');
    await pointInput.fill('1');
    await page.locator('#generate-questions-btn').click();
    const bounded = (await activeDraft()).values[0].state.questions.filter(question => question.type === 'mc');
    assert.equal(bounded.length, 6);
    assert.equal(new Set(bounded.map(question => question.prompt)).size, 6, 'An oversized request cannot generate repeated MC prompts');
    assert.equal(await page.locator('#quiz-section-type-select option[value="mc"]').isDisabled(), true);
    await firstCount.fill('3');
    await page.locator('#quiz-section-type-select').selectOption('mc');
    await page.locator('#add-quiz-section-btn').click();
    await page.locator('#generate-questions-btn').click();
    assert.equal(await firstCount.getAttribute('max'), '3', 'Additional sections share the same source-word budget');
    const split = (await activeDraft()).values[0].state.questions.filter(question => question.type === 'mc');
    assert.equal(split.length, 6);
    assert.equal(new Set(split.map(question => question.prompt)).size, 6);
    await page.locator('.quiz-section-remove').last().click();
    await firstCount.fill('5');
    await page.locator('#generate-questions-btn').click();
    const synonymCount = page.locator('.quiz-section-card[data-section-id="section-5"] [data-field="count"]');
    assert.equal(await synonymCount.inputValue(), '0');
    assert.equal(await synonymCount.isDisabled(), true, 'Vocabulary without relations cannot create synonym/antonym questions');
    assert.equal(await page.locator('.quiz-section-card[data-section-id="section-5"] .quiz-section-regenerate').isDisabled(), true);
    await page.setViewportSize({ width: 1276, height: 801 });
    await page.locator('.quiz-tool-body').evaluate(panel => { panel.scrollTop = 0; });
    await page.locator('.quiz-canvas').evaluate(canvas => { canvas.scrollTop = 0; });
    await page.screenshot({ path: '/tmp/quiz-live-workspace-desktop.png' });
    for (let sectionIndex = 0; sectionIndex < 6; sectionIndex += 1) await page.locator('#add-quiz-section-btn').click();
    await page.locator('#generate-questions-btn').click();
    const scrollPositions = await page.evaluate(() => {
        return ['.quiz-tool-body', '.quiz-canvas'].map(selector => {
            const pane = document.querySelector(selector);
            pane.scrollTop = (pane.scrollHeight - pane.clientHeight) / 2;
            return pane.scrollTop;
        });
    });
    assert.ok(scrollPositions.every(position => position > 100), 'Both quiz panes are scrolled for edit regression checks');
    for (const selector of ['.quiz-section-regenerate:not(:disabled)', '.quiz-question-regenerate:not(:disabled)',
        '.quiz-question-move-down:not(:disabled)', '.quiz-section-down:not(:disabled)']) {
        await page.locator(selector).first().evaluate(button => button.click());
        await page.waitForTimeout(100);
        assert.deepEqual(await page.evaluate(() => ['.quiz-tool-body', '.quiz-canvas'].map(selector => document.querySelector(selector).scrollTop)),
            scrollPositions, `${selector} preserves both independently scrolled panes`);
    }
    await page.locator('.quiz-section-card [data-field="points"]').first().evaluate(input => {
        input.value = String(Number(input.value) + 1);
        input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await page.waitForTimeout(500);
    assert.deepEqual(await page.evaluate(() => ['.quiz-tool-body', '.quiz-canvas'].map(selector => document.querySelector(selector).scrollTop)),
        scrollPositions, 'Debounced section edits preserve both pane positions');
    const beforeResize = (await activeDraft()).values[0].state;
    for (const viewport of [{ width: 1440, height: 1000 }, { width: 1276, height: 801 }, { width: 900, height: 801 }, { width: 390, height: 801 }, { width: 320, height: 568 }]) {
        await page.setViewportSize(viewport);
        await page.waitForFunction(() => document.querySelector('.document-page').getBoundingClientRect().right <= document.querySelector('.quiz-canvas').getBoundingClientRect().right + 1);
        const layout = await page.evaluate(() => {
            const settings = document.querySelector('.quiz-tool-body');
            const preview = document.querySelector('.quiz-canvas');
            const header = document.querySelector('.quiz-maker-header');
            const tabs = document.querySelector('.quiz-tool-tabs');
            const headerTop = header.getBoundingClientRect().top;
            const tabsTop = tabs.getBoundingClientRect().top;
            settings.scrollTop = settings.scrollHeight;
            preview.scrollTop = preview.scrollHeight;
            return {
                settingsHeight: settings.clientHeight,
                settingsScrolled: settings.scrollTop > 0 || settings.scrollHeight === settings.clientHeight,
                previewScrolled: preview.scrollTop > 0,
                previewHeight: preview.clientHeight,
                documentFits: document.querySelector('.document-page').getBoundingClientRect().right <= preview.getBoundingClientRect().right + 1,
                actionsFit: [...document.querySelectorAll('.quiz-maker-actions > .btn')].every(button => button.scrollWidth <= button.clientWidth + 1),
                fixed: header.getBoundingClientRect().top === headerTop && tabs.getBoundingClientRect().top === tabsTop,
                contained: document.querySelector('.quiz-maker-container').getBoundingClientRect().bottom <= document.querySelector('main.teacher-main').getBoundingClientRect().bottom,
                overflow: document.documentElement.scrollWidth > innerWidth,
                outerScroll: document.scrollingElement.scrollTop + document.querySelector('main.teacher-main').scrollTop
            };
        });
        if (layout.settingsHeight < 80) await page.screenshot({ path: '/tmp/quiz-versions-mobile.png' });
        assert.ok(layout.settingsHeight > 80 && layout.previewHeight > 60 && layout.settingsScrolled && layout.previewScrolled && layout.documentFits && layout.actionsFit && layout.fixed && layout.contained, `Compact quiz at ${viewport.width}: ${JSON.stringify(layout)}`);
        assert.equal(layout.overflow, false);
        assert.equal(layout.outerScroll, 0);
        if (viewport.width < 700) assert.ok(await page.locator('.quiz-section-actions .btn').first().evaluate(button => button.getBoundingClientRect().height) >= 44);
    }
    assert.deepEqual((await activeDraft()).values[0].state, beforeResize, 'Resizing must not regenerate or change quiz questions');
    await page.setViewportSize({ width: 1440, height: 1000 });
    for (let sectionIndex = 0; sectionIndex < 6; sectionIndex += 1) await page.locator('.quiz-section-remove').last().click();
    await page.locator('#generate-questions-btn').click();
    const first = await exerciseControls('Networks reviewed');
    assert.equal(first.document.id, vocabularies[0].id);
    assert.match(page.url(), /vocabulary\/editor\/quiz-replacement-0\/quiz\?copy=local&draft=/);
    await page.locator('#quiz-maker-back-btn').click();
    await waitVocabularyQuizzes();
    assert.equal(await page.locator('.vocab-quiz-row').count(), 1);
    for (const width of [1276, 390, 320]) {
        await page.setViewportSize({ width, height: 801 });
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `Quiz list fits at ${width}px`);
        assert.ok(await page.locator('.vocab-quiz-row').getByRole('button', { name: 'Edit quiz' }).evaluate(button => button.getBoundingClientRect().height) >= 36);
    }
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.locator('#new-vocab-quiz-btn').click();
    await waitEditor('Networks');
    await exerciseControls('Networks second quiz');
    await page.locator('#quiz-maker-close-btn').click();
    await waitVocabularyQuizzes();
    assert.equal(await page.locator('.vocab-quiz-row').count(), 2);
    for (const width of [1276, 768, 390, 320]) {
        await page.setViewportSize({ width, height: 801 });
        const alignment = await page.locator('.vocab-quiz-row').evaluateAll(rows => rows.map(row => {
            const create = row.querySelector('[data-version-vocab-quiz]').getBoundingClientRect();
            const edit = row.querySelector('[data-open-vocab-quiz]').getBoundingClientRect();
            return { createLeft: create.left, createRight: create.right, createTop: create.top,
                editLeft: edit.left, editRight: edit.right, editTop: edit.top };
        }));
        for (const row of alignment) {
            assert.ok(Math.abs(row.createTop - row.editTop) < 1, `Quiz actions share a baseline at ${width}px`);
            assert.ok(Math.abs(row.editLeft - row.createRight - 8) < 1, `Quiz actions stay grouped at ${width}px`);
            assert.ok(Math.abs(row.createLeft - alignment[0].createLeft) < 1, `Create version aligns across rows at ${width}px`);
            assert.ok(Math.abs(row.editRight - alignment[0].editRight) < 1, `Edit quiz aligns across rows at ${width}px`);
        }
        const newQuizRight = await page.locator('#new-vocab-quiz-btn').evaluate(button => button.getBoundingClientRect().right);
        assert.ok(Math.abs(newQuizRight - alignment[0].editRight) < 1, `New quiz aligns with row actions at ${width}px`);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `Quiz actions fit at ${width}px`);
    }
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.evaluate(() => { teacherApp.vocabSet.words[0].definition = 'Changed vocabulary definition'; });
    await page.locator('.vocab-quiz-row').filter({ hasText: 'Networks reviewed' }).getByRole('button', { name: 'Edit quiz' }).click();
    await waitEditor('Networks reviewed');
    assert.equal((await activeDraft()).values[0].vocabSet.words[0].definition, vocabularies[0].words[0].definition);
    await page.locator('#quiz-maker-back-btn').click();
    await waitVocabularyQuizzes();

    await openVocabulary(1);
    await waitEditor('Protocols');
    const second = await exerciseControls('Protocols reviewed');
    assert.equal(second.document.id, vocabularies[1].id);
    assert.equal(second.generation, first.generation + 1);
    assert.deepEqual(second.document.words, vocabularies[1].words);
    await page.locator('#quiz-maker-close-btn').click();
    await waitVocabularyQuizzes();
    assert.equal(await page.locator('.vocab-quiz-row').count(), 1);
    assert.equal(await page.locator('.vocab-quiz-row').filter({ hasText: 'Networks' }).count(), 0);
    await page.locator('.vocab-quiz-row').getByRole('button', { name: 'Edit quiz' }).click();
    await waitEditor('Protocols reviewed');
    await page.reload();
    await waitEditor('Protocols reviewed');
    await page.locator('#quiz-maker-back-btn').click();
    await waitVocabularyQuizzes();

    await page.evaluate(() => {
        teacherApp.disposeLoadedTeacherFeatures();
        return teacherApp.openQuizMaker({ restoreDraft: true, returnTo: 'editor' });
    });
    await waitEditor('Protocols reviewed');
    const restored = await exerciseControls('Protocols reopened');
    assert.equal(restored.document.id, vocabularies[1].id);
    const originalVersion = (await activeDraft()).values[0];
    await page.locator('[data-quiz-tool-tab="details"]').click();
    await page.locator('#quiz-create-version-btn').click();
    await waitEditor('Protocols reopened · Version B');
    const copyVersion = (await activeDraft()).values[0];
    assert.notEqual(copyVersion.quizId, originalVersion.quizId);
    assert.deepEqual(copyVersion.state.questions, originalVersion.state.questions);
    assert.equal(copyVersion.rootQuizId, originalVersion.quizId);
    await page.locator('[data-quiz-tool-tab="sparks"]').click();
    await page.waitForFunction(() => document.querySelector('#quiz-spark-list input') || /No questions|Could not/.test(document.querySelector('#quiz-spark-status').textContent), null, { timeout: 5000 }).catch(async error => {
        throw new Error(`${error.message}; Spark status: ${await page.locator('#quiz-spark-status').innerText()}; errors: ${JSON.stringify(errors)}; fixture: ${JSON.stringify(fixture.errors)}`);
    });
    assert.ok(await page.locator('#quiz-spark-list input').count(), `Spark import: ${await page.locator('#quiz-spark-status').innerText()}; errors ${JSON.stringify(errors)}; source ${JSON.stringify(copyVersion.vocabSet)}`);
    assert.equal(await page.locator('#quiz-spark-list input').count(), 2);
    await page.locator('#quiz-spark-grade').selectOption('7');
    assert.equal(await page.locator('#quiz-spark-list input').count(), 1);
    assert.ok((await page.locator('#quiz-spark-list').innerText()).includes('scale error'));
    await page.locator('#quiz-spark-grade').selectOption('6');
    await page.locator('#quiz-spark-list input').first().check();
    await page.locator('#quiz-spark-list input').nth(1).check();
    await page.locator('#quiz-spark-add').click();
    const importedVersion = (await activeDraft()).values[0];
    assert.deepEqual(importedVersion.state.questions.slice(0, -2), copyVersion.state.questions);
    assert.equal(importedVersion.state.questions.at(-2).answer, 'A model');
    assert.equal(importedVersion.state.questions.at(-1).sourceType, 'spark');
    assert.ok((await page.locator('#quiz-questions-list').innerText()).includes(spark.spark_text));
    assert.equal(await page.locator('#quiz-spark-list input:disabled').count(), 2);
    assert.equal(await page.locator('#quiz-spark-retry').isVisible(), false);
    await page.screenshot({ path: '/tmp/quiz-spark-import-editor.png' });
    const previewPromise = context.waitForEvent('page');
    await page.locator('#quiz-maker-preview-btn').click();
    const sparkPreview = await previewPromise;
    await sparkPreview.locator('.quiz-spark-passage').waitFor();
    assert.ok((await sparkPreview.locator('.quiz-spark-passage').innerText()).includes(spark.spark_text));
    assert.equal(await sparkPreview.locator('.quiz-question-remove').count(), 0);
    await sparkPreview.close();
    await page.waitForFunction(() => document.querySelector('#quiz-save-status').textContent === 'Saved to account');
    assert.ok(savedQuizzes.has(copyVersion.quizId));
    assert.deepEqual(savedQuizzes.get(originalVersion.quizId).draft.state.questions, originalVersion.state.questions);
    await page.reload();
    await waitEditor('Protocols reopened · Version B');
    assert.deepEqual((await activeDraft()).values[0].state.questions, importedVersion.state.questions);
    await page.locator('.quiz-question-remove').first().click();
    assert.equal((await activeDraft()).values[0].state.questions.filter(question => question.sourceType === 'spark').length, 1);
    await page.waitForFunction(() => document.querySelector('#quiz-save-status').textContent === 'Saved to account');
    const accountQuestions = (await activeDraft()).values[0].state.questions;
    await page.evaluate(() => {
        Object.keys(localStorage).filter(key => key.startsWith('teacher_quiz_builder_')).forEach(key => localStorage.removeItem(key));
    });
    await page.reload();
    await waitEditor('Protocols reopened · Version B');
    assert.deepEqual((await activeDraft()).values[0].state.questions, accountQuestions, 'Account storage restores the version after browser quiz storage is cleared');
    await page.locator('#quiz-maker-close-btn').click();
    await page.locator('#teacher-editor-view.active').waitFor();
    await page.evaluate(() => teacherApp.disposeLoadedTeacherFeatures());
    assert.deepEqual(unexpectedBackend, [], 'Only fixture quiz draft writes; no unrelated mutation or real backend request');
    assert.deepEqual(failedResponses, []);
    assert.deepEqual(errors, []);
    assert.deepEqual(fixture.errors, []);
    console.log(`${built ? 'Built' : 'Source'} actual teacher Quiz workflow passed: draft isolation; versions; grade-specific Spark imports; reading preview; removal; account save and recovery; resizing/reordering; scroll preservation during edits and regeneration; disposal/reopen; only fixture quiz writes.`);
    await context.close();
} finally { await browser?.close(); server?.kill(); }
