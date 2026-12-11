import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { ensureViteServer } from './lib/local-vite-server.mjs';
import { installTeacherFeatureFixture, teacherFeatureIds as ids } from './lib/teacher-feature-fixture.mjs';

const port = Number(process.env.UI_TEACHER_TOPIC_LIBRARY_PORT || 19887);
const baseUrl = `http://127.0.0.1:${port}`;
const built = process.env.UI_TEACHER_TOPIC_LIBRARY_DIST === '1';
let server, browser, page;
try {
    server = await ensureViteServer({ baseUrl, probePath: '/teacher.html', host: '127.0.0.1', port,
        ...(built ? { args: ['vite', 'preview', '--outDir', 'dist-desktop', '--host', '127.0.0.1', '--port', String(port), '--strictPort'] } : {}) });
    browser = await chromium.launch();
    page = await browser.newPage(); page.setDefaultTimeout(10000);
    const fixture = await installTeacherFeatureFixture(page);
    const mutations = [];
    const words = [{ word: 'cell', definition: 'A place in a table' }, { word: 'row', definition: 'A horizontal line' }];
    const vocabularies = ['one', 'two', 'three'].map((id, index) => ({ id, school_id: ids.school,
        name: index < 2 ? 'Same title' : 'Unsorted material', grades: [index ? '9' : '6'],
        teacher_subject_id: ids.subject, content_revision: 4, words, activity_settings: { requiredActivities: ['flashcards', 'matching'] } }));
    let topics = [{ id: 'topic-one', school_id: ids.school, vocabulary_id: 'one', spark_id: null, topics: ['Data', 'Project design and testing'], revision: 1 },
        { id: 'topic-spark', school_id: ids.school, vocabulary_id: null, spark_id: 'spark-one', topics: ['Safety'], revision: 1 }];
    let failTopics = false;
    await page.route('https://teacher-feature-fixture.supabase.co/rest/v1/**', async route => {
        const name = new URL(route.request().url()).pathname.split('/').at(-1);
        const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,POST,PATCH,OPTIONS', 'access-control-expose-headers': 'content-range' };
        if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
        const response = data => route.fulfill({ json: data, headers: { ...cors, 'content-range': `0-${Math.max(0, data.length - 1)}/${data.length}` } });
        if (route.request().method() === 'POST' && (name === 'v2_save_library_topics' || name === 'save_library_topics_v1')) {
            const request = route.request().postDataJSON(); mutations.push({ name, request });
            assert.equal(request.p_material_id, 'one'); assert.equal(request.p_expected_revision, 1);
            const saved = { ...topics[0], topics: request.p_topics, revision: 2 }; topics[0] = saved;
            return route.fulfill({ json: saved, headers: cors });
        }
        if (!['GET', 'OPTIONS'].includes(route.request().method())) mutations.push({ name });
        if (name === 'vocabularies' || name === 'v_vocabularies') return response(vocabularies);
        if (name === 'list_teaching_classes_v1' || name === 'v2_list_teaching_classes') return response([
            { id: ids.class, name: '6A', school_year: 2026, canTeach: true, subject: { id: ids.subject, name: 'Technology' } },
            { id: '99999999-9999-4999-8999-999999999999', name: '9A', school_year: 2026, canTeach: true, subject: { id: ids.subject, name: 'Technology' } }
        ]);
        if (name === 'list_vocabulary_metadata_school_v1' || name === 'v2_list_vocabulary_metadata') return response(vocabularies.map(vocab => ({ id: vocab.id,
            name: vocab.name, grades: vocab.grades, subjectSlug: ids.subject, contentRevision: 4, wordCount: 2 })));
        if (name === 'v_library_material_topics' || name === 'library_material_topics') return failTopics ? route.fulfill({ status: 503, json: { message: 'Fixture topics unavailable' } }) : response(topics);
        if (name === 'weekly_sparks' || name === 'v_weekly_sparks') return response([{ id: 'spark-one', title: 'A reusable question', school_id: ids.school,
            status: 'scheduled', target_grades: ['6', '9'], spark_text: 'A short example', question: 'What would you do?',
            grade_questions: { '6': 'Grade six question', '9': 'Grade nine question' }, questions: [] },
            { id: 'spark-two', title: 'Another question', school_id: ids.school, status: 'draft', target_grades: ['9'], question: 'Why?', questions: [] }]);
        return route.fallback();
    });
    await page.goto(`${baseUrl}/teacher.html#/teacher/vocabulary`);
    await page.getByRole('button', { name: 'Data 1 material', exact: true }).waitFor();
    const coverHeights = await page.locator('#library-list .teacher-library-topic-cover').evaluateAll(covers => covers.map(cover => cover.getBoundingClientRect().height));
    assert.equal(coverHeights.every(height => height >= 44 && height <= 90), true, `Compact topic cover heights: ${coverHeights}`);
    assert.equal(await page.locator('#library-list .teacher-material-item').count(), 0);
    assert.equal(await page.locator('#teacher-dashboard-view .vocab-view-toggle').isVisible(), false);
    assert.equal(await page.getByRole('button', { name: 'Unsorted 2 materials', exact: true }).count(), 1);
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(await page.locator('#library-list').evaluate(host => host.scrollWidth <= host.clientWidth + 1), true);
    await page.setViewportSize({ width: 1280, height: 800 });
    const coverScroll = await page.locator('#library-list').evaluate(host => {
        const cover = host.querySelector('.teacher-library-topic-cover');
        const copies = Array.from({length:80}, () => cover.cloneNode(true));
        cover.parentElement.append(...copies);
        const scroller = host.closest('.library-section');
        const toolbar = document.querySelector('#teacher-dashboard-view .teacher-library-control-row');
        const before = toolbar.getBoundingClientRect().top;
        scroller.scrollTop = 300;
        const result = {scrolled:scroller.scrollTop > 0, fixed:toolbar.getBoundingClientRect().top === before,
            outerScroll:document.querySelector('main.teacher-main').scrollTop};
        copies.forEach(copy => copy.remove());
        scroller.scrollTop = 0;
        return result;
    });
    assert.deepEqual(coverScroll, {scrolled:true, fixed:true, outerScroll:0});
    assert.equal(await page.locator('#teacher-class-switcher').isVisible(), false);
    assert.equal(await page.locator('#library-list .teacher-library-choice-card').count(), 0);
    await page.getByRole('button', { name: 'Data 1 material', exact: true }).click();
    await page.waitForFunction(() => document.querySelectorAll('#library-list .teacher-material-item').length === 1);
    const backAndFilters = await page.evaluate(() => {
        const back = document.querySelector('#teacher-vocab-breadcrumb .teacher-library-topic-back').getBoundingClientRect();
        const search = document.querySelector('#teacher-library-filters input[type=search]').getBoundingClientRect();
        return { aligned: Math.abs(back.top - search.top) <= 1, height: search.height };
    });
    assert.deepEqual(backAndFilters, { aligned: true, height: 36 });
    assert.equal(await page.locator('#library-list .student-vocab-card-meta').count(), 0);
    assert.equal(await page.locator('#library-list [data-vocab-description]:visible').count(), 0);
    for (const width of [390, 320]) {
        await page.setViewportSize({ width, height: 844 });
        assert.equal(await page.locator('#teacher-library-filters input[type=search]').evaluate(input => input.getBoundingClientRect().height), 44);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    }
    await page.setViewportSize({ width: 1280, height: 800 });
    assert.equal(await page.getByRole('combobox', { name: 'Topic', exact: true }).inputValue(), 'Data');
    await page.getByRole('button', { name: 'Back to topics', exact: true }).click();
    await page.getByRole('button', { name: 'Data 1 material', exact: true }).waitFor();
    await page.getByRole('button', { name: 'All materials 3 materials', exact: true }).click();
    await page.waitForFunction(() => document.querySelectorAll('#library-list .teacher-material-item').length === 3);
    assert.equal(await page.locator('#library-list .student-vocab-card-meta').count(), 0);
    await page.getByRole('combobox', { name: 'Topic', exact: true }).selectOption('Data');
    await page.locator('#library-list button[aria-label^="More actions"]').click();
    await page.getByRole('menuitem', { name: 'Topics', exact: true }).click();
    await page.getByLabel('Topics, separated by commas').fill('Spreadsheets, Data');
    await page.getByRole('button', { name: 'Save topics', exact: true }).click();
    await page.locator('dialog').waitFor({ state: 'detached' });
    await page.getByRole('combobox', { name: 'Topic', exact: true }).selectOption('Spreadsheets');
    await page.waitForFunction(() => document.querySelectorAll('#library-list .teacher-material-item').length === 1);
    await page.locator('#teacher-library-filters .teacher-library-clear').click();
    await page.getByRole('button', { name: 'Data 1 material', exact: true }).waitFor();
    await page.getByRole('searchbox', { name: 'Search materials', exact: true }).fill('Same title');
    await page.waitForFunction(() => document.querySelectorAll('#library-list .teacher-material-item').length === 2);
    await page.getByRole('searchbox', { name: 'Search materials', exact: true }).fill('');
    await page.getByRole('button', { name: 'Unsorted 2 materials', exact: true }).click();
    await page.waitForFunction(() => document.querySelectorAll('#library-list .teacher-material-item').length === 2);
    await page.locator('#teacher-library-filters .teacher-library-clear').click();
    await page.getByRole('button', { name: 'All materials 3 materials', exact: true }).click();
    await page.locator('#library-list button[aria-label^="More actions"]').first().click();
    await page.getByRole('menuitem', { name: 'Assign', exact: true }).click();
    await page.locator('dialog input[name=classIds]').first().waitFor();
    assert.equal(await page.locator('dialog input[name=classIds]').count(), 2);
    assert.equal(await page.locator('dialog select[name=material] option').count(), 5);
    await page.locator('dialog').getByRole('button', { name: 'Cancel', exact: true }).click();
    await page.locator('#teacher-dashboard-view [data-content-destination=sparks]').click();
    await page.getByRole('button', { name: 'Safety 1 material', exact: true }).waitFor();
    assert.equal(await page.locator('#spark-library-list .teacher-material-item').count(), 0);
    assert.equal(await page.locator('#teacher-sparks-view .vocab-view-toggle').isVisible(), false);
    await page.getByRole('button', { name: 'Safety 1 material', exact: true }).click();
    await page.waitForFunction(() => document.querySelectorAll('#spark-library-list .teacher-material-item').length === 1);
    assert.equal(await page.evaluate(() => {
        const back = document.querySelector('#teacher-spark-breadcrumb .teacher-library-topic-back').getBoundingClientRect();
        const search = document.querySelector('#teacher-spark-filters input[type=search]').getBoundingClientRect();
        return Math.abs(back.top - search.top) <= 1 && search.height === 36;
    }), true, 'Spark back navigation shares the compact filter row');
    assert.equal(await page.locator('#spark-library-list .student-spark-library-choice').count(), 1);
    assert.equal(await page.locator('#spark-library-list .student-vocab-copy > small').count(), 0);
    const previewRequests = [];
    page.context().on('request', request => {
        if (/\/(?:rest|auth|storage|functions)\/v1\//.test(request.url()) && request.frame().page() !== page) previewRequests.push(request.url());
    });
    const previewErrors = [];
    const openSparkPreview = async trigger => {
        const opened = page.waitForEvent('popup');
        await trigger();
        const preview = await opened;
        preview.on('pageerror', error => previewErrors.push(error.message));
        await preview.locator('.student-spark-passage').waitFor();
        assert.equal(await preview.evaluate(() => window.opener), null);
        assert.equal(await page.locator('.teacher-unit-preview-screen').count(), 0);
        return preview;
    };
    for (const mode of ['cards', 'rows']) {
        await page.locator('#teacher-sparks-view').getByRole('button', { name: `Show ${mode}`, exact: true }).click();
        await page.locator('#spark-library-list .teacher-material-item > button').click();
        await page.locator('#teacher-spark-editor-view.active').waitFor();
        assert.match(page.url(), /#\/teacher\/sparks\/editor\/spark-one$/);
        assert.equal(await page.locator('#spark-title-input').inputValue(), 'A reusable question');
        assert.equal(await page.locator('#spark-modal-title').textContent(), 'A reusable question');
        assert.equal(await page.locator('#spark-details-panel').isVisible(), true);
        assert.equal(await page.locator('#spark-questions-panel').isVisible(), false);
        await page.getByRole('tab', { name: 'Questions', exact: true }).click();
        assert.equal(await page.locator('#spark-details-panel').isVisible(), false);
        assert.equal(await page.getByLabel('Question 1 prompt', { exact: true }).inputValue(), 'Grade six question');
        assert.equal(await page.locator('[data-spark-question-grade="7"]').isChecked(), false);
        assert.equal(await page.getByRole('tab', { name: 'Grade 7', exact: true }).count(), 0);
        await page.getByLabel('Question 1 prompt', { exact: true }).fill('Unsaved sixth grade question');
        await page.getByRole('tab', { name: 'Grade 9', exact: true }).click();
        assert.equal(await page.getByLabel('Question 1 prompt', { exact: true }).inputValue(), 'Grade nine question');
        await page.getByRole('tab', { name: 'Grade 6', exact: true }).click();
        assert.equal(await page.getByLabel('Question 1 prompt', { exact: true }).inputValue(), 'Unsaved sixth grade question');
        await page.locator('[data-spark-question-grade="6"]').uncheck();
        assert.equal(await page.getByLabel('Question 1 prompt', { exact: true }).inputValue(), 'Grade nine question');
        await page.locator('[data-spark-question-grade="6"]').check();
        assert.equal(await page.getByLabel('Question 1 prompt', { exact: true }).inputValue(), 'Unsaved sixth grade question');
        await page.getByLabel('Question 1 prompt', { exact: true }).fill('Grade six question');
        await page.locator('[data-spark-question-grade="7"]').check();
        await page.locator('#add-spark-question-btn').click();
        await page.getByLabel('Question 1 prompt', { exact: true }).fill('An unfinished grade seven draft');
        await page.locator('[data-spark-question-grade="7"]').uncheck();
        await page.getByRole('tab', { name: 'Grade 6', exact: true }).click();
        const formBeforeLayout = await page.locator('#spark-form').evaluate(form => JSON.stringify([...form.querySelectorAll('input, select, textarea')].map(field => [field.id, field.value, field.checked])));
        await page.locator('#add-spark-question-btn').click();
        await page.getByLabel('Question 2 type', { exact: true }).selectOption('multiple_choice');
        await page.locator('#add-spark-question-btn').click();
        await page.getByLabel('Question 3 type', { exact: true }).selectOption('multiple_choice');
        for (let questionNumber = 4; questionNumber <= 8; questionNumber += 1) {
            await page.locator('#add-spark-question-btn').click();
            await page.getByLabel(`Question ${questionNumber} prompt`, { exact: true }).fill(`Long activity question ${questionNumber}`);
        }
        for (const width of [1276, 390, 320]) {
            await page.setViewportSize({ width, height: width === 320 ? 568 : 801 });
            assert.equal(await page.locator('#spark-modal details').count(), 0);
            assert.equal(await page.locator('.spark-question-editor').count(), 8);
            const questionStyle = await page.locator('.spark-question-editor').first().evaluate(question => {
                const style = getComputedStyle(question);
                return { background: style.backgroundColor, border: style.borderLeftWidth, radius: style.borderRadius, shadow: style.boxShadow };
            });
            assert.deepEqual(questionStyle, { background: 'rgba(0, 0, 0, 0)', border: '0px', radius: '0px', shadow: 'none' });
            assert.equal(await page.locator('.spark-target-grade-option').first().evaluate(option => getComputedStyle(option).borderLeftWidth), '0px');
            const layout = await page.evaluate(() => {
                const body = document.querySelector('#spark-modal .spark-editor-body');
                body.scrollTop = 0;
                const heading = document.querySelector('.spark-editor-heading').getBoundingClientRect();
                const save = document.querySelector('#save-spark-draft-btn').getBoundingClientRect();
                const fieldTop = document.querySelector('#spark-question-builder').getBoundingClientRect().top;
                const tabsTop = document.querySelector('.spark-editor-tabs').getBoundingClientRect().top;
                body.scrollTop = body.scrollHeight;
                return {
                    height: body.clientHeight, scrolled: body.scrollTop > 0,
                    moved: document.querySelector('#spark-question-builder').getBoundingClientRect().top < fieldTop,
                    fixed: document.querySelector('.spark-editor-tabs').getBoundingClientRect().top === tabsTop && document.querySelector('.spark-editor-heading').getBoundingClientRect().top === heading.top && document.querySelector('#save-spark-draft-btn').getBoundingClientRect().top === save.top,
                    contained: body.getBoundingClientRect().bottom <= document.querySelector('main').getBoundingClientRect().bottom,
                    overflow: document.documentElement.scrollWidth > innerWidth,
                    outerScroll: document.querySelector('main').scrollTop, bodyScroll: document.scrollingElement.scrollTop
                };
            });
            assert.ok(layout.height > 80 && layout.scrolled && layout.moved && layout.fixed && layout.contained, `Bounded Spark editor at ${width}: ${JSON.stringify(layout)}`);
            assert.equal(layout.overflow, false);
            assert.equal(layout.outerScroll, 0);
            assert.equal(layout.bodyScroll, 0);
            if (width < 700) assert.ok(await page.locator('#save-spark-draft-btn').evaluate(button => button.getBoundingClientRect().height) >= 44, 'Spark touch actions retain 44px targets');
            assert.notEqual(await page.locator('[data-spark-correct-option]').first().evaluate(radio => getComputedStyle(radio).appearance), 'none');
            assert.equal(await page.locator('#spark-source-url-input').isVisible(), false);
            assert.equal(await page.locator('#spark-question-input').count(), 0);
            await page.locator('.spark-editor-body').evaluate(body => { body.scrollTop = 0; });
            if (process.env.UI_TEACHER_TOPIC_LIBRARY_SCREENSHOTS) await page.screenshot({ path: `${process.env.UI_TEACHER_TOPIC_LIBRARY_SCREENSHOTS}/spark-editor-${mode}-${width}.png`, animations: 'disabled' });
        }
        await page.setViewportSize({ width: 1276, height: 801 });
        for (let questionNumber = 8; questionNumber >= 4; questionNumber -= 1) {
            await page.getByRole('button', { name: `Remove question ${questionNumber}`, exact: true }).click();
        }
        await page.getByRole('button', { name: 'Remove question 3', exact: true }).click();
        await page.getByRole('button', { name: 'Remove question 2', exact: true }).click();
        assert.equal(await page.locator('#spark-form').evaluate(form => JSON.stringify([...form.querySelectorAll('input, select, textarea')].map(field => [field.id, field.value, field.checked]))), formBeforeLayout);
        await page.getByRole('tab', { name: 'Details', exact: true }).click();
        await page.locator('#spark-title-input').fill('Temporary editor title');
        assert.equal(await page.locator('#spark-modal-title').textContent(), 'Temporary editor title');
        await page.locator('#spark-title-input').fill('A reusable question');
        const storedBefore = await page.evaluate(() => JSON.stringify({ ...localStorage }));
        await page.locator('#spark-text-input').fill(`Unsaved ${mode} preview text`);
        const preview = await openSparkPreview(() => page.locator('#preview-spark-tab-btn').click());
        assert.equal(await page.locator('#teacher-spark-editor-view.active').isVisible(), true);
        assert.equal(await preview.locator('.student-spark-passage').textContent(), `Unsaved ${mode} preview text`);
        await preview.getByText('Grade six question', { exact: true }).waitFor();
        await preview.getByLabel('Preview grade', { exact: true }).selectOption('9');
        await preview.getByText('Grade nine question', { exact: true }).waitFor();
        await preview.getByLabel('Grade nine question', { exact: true }).fill('A fictional preview response');
        await preview.getByRole('button', { name: 'Check answers', exact: true }).click();
        await preview.getByText('Written answers saved. Your teacher will review your written answers.', { exact: true }).waitFor();
        await preview.getByLabel('Preview grade', { exact: true }).selectOption('6');
        await preview.getByLabel('Grade six question', { exact: true }).waitFor();
        await preview.getByLabel('Preview grade', { exact: true }).selectOption('7');
        await preview.getByText('Read this Spark. No response is required.', { exact: true }).waitFor();
        assert.equal(await preview.getByRole('button', { name: 'Check answers', exact: true }).count(), 0);
        assert.equal(await page.evaluate(() => JSON.stringify({ ...localStorage })), storedBefore);
        assert.equal(await page.locator('#spark-text-input').inputValue(), `Unsaved ${mode} preview text`);
        await preview.getByRole('button', { name: 'Close preview', exact: true }).click();
        await page.locator('#spark-modal').getByRole('button', { name: 'Cancel', exact: true }).click();
        await page.locator('#teacher-sparks-view.active').waitFor();
    }
    await page.locator('#spark-library-list button[aria-label^="More actions"]').click();
    const menuPreview = await openSparkPreview(() => page.locator('[data-spark-action="preview"]').click());
    assert.equal(await menuPreview.locator('.student-spark-passage').textContent(), 'A short example');
    await menuPreview.close();
    assert.deepEqual(previewRequests, [], 'Spark previews must not read or write live student services');
    assert.deepEqual(previewErrors, []);
    await page.getByRole('button', { name: 'Back to topics', exact: true }).click();
    await page.getByRole('button', { name: 'Safety 1 material', exact: true }).waitFor();
    await page.locator('#teacher-sparks-view [data-content-destination=vocabulary]').click();
    failTopics = true;
    await page.evaluate(() => teacherApp.showVocabularyLibrary());
    await page.waitForFunction(() => document.querySelectorAll('#library-list .teacher-material-item').length === 3);
    await page.waitForFunction(() => document.querySelector('#teacher-library-filters [aria-label=Topic]')?.disabled === true);
    assert.equal(await page.getByRole('button', { name: 'Back to topics', exact: true }).count(), 0);
    assert.deepEqual(mutations.map(item => item.name).filter(name => /save|publish|apply|delete|withdraw|upsert|insert|award|submit/.test(name)), ['v2_save_library_topics']);
    assert.deepEqual(fixture.errors, []);
    console.log('PASS topic covers, back navigation, all materials, search, independent grades, metadata-only save, Unsorted, publisher, Sparks and outage fallback');
} catch (error) {
    console.error(error);
    if (page) console.error(await page.evaluate(() => ({ route: location.hash, text: document.body.innerText.slice(-2200) })));
    throw error;
} finally { await browser?.close(); server?.kill(); }
