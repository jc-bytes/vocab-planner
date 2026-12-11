import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { ensureViteServer } from './lib/local-vite-server.mjs';
import { installStudentAssignedFlowFixture, studentFlowIds as ids } from './lib/student-assigned-flow-fixture.mjs';

const port = 19862;
const baseUrl = `http://127.0.0.1:${port}`;
const filters = { classId: ids.class, from: '2026-10-01', to: '2026-10-31', activity: 'flashcards', vocabularyId: ids.vocabulary };
const otherClass = '33333333-2222-4333-8333-333333333333';
const archivedClass = '33333333-3333-4333-8333-444444444444';
const anna = ids.user, ben = '11111111-2222-4111-8111-111111111111', outsider = '11111111-3333-4111-8111-111111111111';
const roster = [{ studentId: anna, name: 'Ana María Núñez' }, { studentId: ben, name: 'Ben Fixture' }];
function rawReport(studentId, complete) {
    return {
        student: { id: studentId, name: roster.find(student => student.studentId === studentId).name, section: '9A' },
        class: { id: ids.class, name: 'Technology 9A', timezone: 'America/Panama' },
        asOf: '2026-12-01T12:00:00Z', vocabularyName: 'Internet Safety',
        assignments: [{
            id: ids.assignment, title: 'Fact checking', kind: 'vocabulary', releaseAt: '2026-10-01T12:00:00Z', vocabularyId: ids.vocabulary,
            enrolled: true, vocabularyName: 'Internet Safety', content: { activitySettings: { requiredActivities: ['flashcards'] } },
            progress: complete ? [{ activity_type: 'flashcards', verified: true, is_complete: true,
                completedAt: '2026-11-05T12:00:00Z', accuracy: '87.5', metricLabel: 'First-attempt accuracy' }] : []
        }]
    };
}

let server, browser;
try {
    server = await ensureViteServer({ baseUrl, probePath: '/student.html', host: '127.0.0.1', port });
    browser = await chromium.launch();
    const teacher = await browser.newPage();
    await teacher.goto(baseUrl);
    await teacher.evaluate(async ({ filters, roster, reports }) => {
        const { mountClassProgress } = await import('/js/teacherClassProgressView.js');
        const { teacherClassReportPage } = await import('/js/services/classProgressReport.js');
        const root = document.createElement('main');
        document.body.replaceChildren(root);
        Object.defineProperty(navigator, 'clipboard', { value: { writeText: async value => { window.copiedReport = value; } } });
        await mountClassProgress({
            root, active: { id: filters.classId, name: 'Technology 9A', school_year: 2026 }, roster,
            calendar: { schoolYear: 2026, trimesters: { IIIT: { startDate: '2026-09-01', endDate: '2026-12-31' } } }, timeZone: 'America/Panama',
            repository: {
                classProgress: async () => [],
                teacherClassReportPage: (scope, options) => teacherClassReportPage(async (_, params) => {
                    window.teacherReportArgs = params;
                    return { reports, units: [{ id: filters.vocabularyId, name: 'Internet Safety' }] };
                }, scope, options)
            },
            signal: new AbortController().signal, isCurrent: () => true, actions: document.createElement('div'),
            invitationsHost: document.createElement('div'), studentActions: () => document.createElement('span')
        });
    }, { filters, roster, reports: [rawReport(anna, true), rawReport(ben, false)] });

    await teacher.locator('summary', { hasText: 'Share a progress report' }).press('Enter');
    await teacher.getByLabel('Month', { exact: true }).selectOption({ label: 'October' });
    await teacher.getByLabel('Activity', { exact: true }).selectOption(filters.activity);
    await teacher.getByLabel('Report vocabulary unit').selectOption(filters.vocabularyId);
    await teacher.getByRole('table', { name: 'Class report progress' }).getByRole('button', { name: 'Ana María Núñez' }).click();
    await teacher.getByRole('heading', { name: 'Ana María Núñez · 9A' }).waitFor();
    await teacher.getByRole('button', { name: 'Copy report link' }).press('Enter');
    await teacher.getByText('Report link copied.', { exact: true }).waitFor();
    const { copiedReport, teacherReportArgs } = await teacher.evaluate(() => ({ copiedReport, teacherReportArgs }));
    const link = new URL(copiedReport);
    assert.equal(link.pathname, '/student.html');
    assert.deepEqual(Object.fromEntries(new URLSearchParams(link.hash.split('?')[1])), {
        class: ids.class, from: filters.from, to: filters.to, activity: filters.activity, unit: filters.vocabularyId
    });
    assert.deepEqual(teacherReportArgs, {
        p_class_id: ids.class, p_from: filters.from, p_to: filters.to, p_activity: filters.activity,
        p_vocabulary_id: filters.vocabularyId, p_student_ids: [anna, ben]
    });

    for (const [studentId, name, other] of [[anna, 'Ana María Núñez', 'Ben Fixture'], [ben, 'Ben Fixture', 'Ana María Núñez'], [outsider]]) {
        const page = await browser.newPage();
        const fixture = await installStudentAssignedFlowFixture(page, { studentId, startSignedIn: studentId !== anna });
        await page.clock.setFixedTime(new Date('2026-11-01T02:00:00Z'));
        await page.route('https://fixture.supabase.co/rest/v1/rpc/v2_my_teaching_classes', route => route.fulfill({
            json: [
                { id: ids.class, name: '9A', subjectName: 'Technology', schoolId: ids.school, schoolYear: 2026 },
                { id: otherClass, name: '9B', subjectName: 'Technology', schoolId: ids.school, schoolYear: 2026 },
                { id: archivedClass, name: 'Old class', schoolId: ids.school, schoolYear: 2025, archived: true }
            ],
            headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }
        }));
        const requests = [], errors = [];
        page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
        await page.route('https://fixture.supabase.co/rest/v1/rpc/v2_class_progress_report', async route => {
            const request = route.request();
            const subject = JSON.parse(Buffer.from(request.headers().authorization.split('.')[1], 'base64url')).sub;
            const report = name ? rawReport(subject, subject === anna) : { code: '42501' };
            const args = request.postDataJSON();
            if (name && !args.p_vocabulary_id) report.vocabularyName = null;
            if (name && args.p_class_id === otherClass) report.class = { ...report.class, id: otherClass, name: 'Technology 9B' };
            if (name && (args.p_class_id === otherClass || args.p_from !== filters.from || args.p_activity === 'reading-check')) report.assignments = [];
            requests.push({ subject, args: request.postDataJSON() });
            await route.fulfill({
                status: name ? 200 : 403, json: report,
                headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }
            });
        });
        await page.goto(copiedReport);
        if (studentId === anna) {
            await page.locator('#student-login-form').waitFor();
            assert.equal(requests.length, 0);
            await page.locator('#login-email').fill('student@fixture.invalid');
            await page.locator('#login-password').fill('test-password');
            await page.locator('#student-login-form button[type="submit"]').click();
        }
        const view = page.locator('#student-progress-report-view');
        if (name) {
            try {
                await view.getByRole('heading', { name: `${name} · 9A` }).waitFor({ timeout: 12000 });
            } catch (error) {
                console.error(await page.locator('.view.active').innerText(), fixture.calls.map(call => call.name), requests, errors);
                throw error;
            }
            await view.getByText(studentId === anna ? '1 of 1 known required activities completed.' : '0 of 1 known required activities completed.').waitFor();
            assert.equal(await view.getByText(other).count(), 0);
            assert.equal(await view.locator('select,input').count(), 0);
            const [download] = await Promise.all([
                page.waitForEvent('download'),
                view.getByRole('button', { name: 'Download PDF', exact: true }).press('Enter')
            ]);
            assert.equal(download.suggestedFilename(), `Sparks Progress - ${name} - 2026-10-01 to 2026-10-31 - Flashcards - Internet Safety.pdf`);
            assert.equal(await download.failure(), null);
            const contents = await readFile(await download.path());
            assert.match(contents.toString('ascii', 0, 8), /^%PDF-/);
            const output = process.env.SPARKS_REPORT_PDF_TEST_OUTPUT;
            if (output) await download.saveAs(join(output, download.suggestedFilename()));
            await view.getByText('Attach the downloaded PDF to your Google Classroom assignment.').waitFor();
        } else {
            await view.getByText('This report is unavailable for your account.', { exact: false }).waitFor();
            assert.equal(await view.getByRole('heading', { level: 2 }).count(), 0);
            assert.equal(await view.getByRole('button', { name: 'Download PDF' }).count(), 0);
        }
        assert.equal(new URL(page.url()).hash, link.hash);
        const { p_student_ids: _, ...expected } = teacherReportArgs;
        assert.deepEqual(requests, [{ subject: studentId, args: { ...expected, p_student_id: null } }]);
        if (studentId === anna) {
            const fixedScope = await view.locator('dl').innerText();
            await page.evaluate(() => { location.hash = '#/menu'; });
            const navToggle = page.locator('#student-mobile-menu-toggle');
            if (await navToggle.isVisible()) await navToggle.click();
            await page.getByRole('tab', { name: 'My Progress' }).press('Enter');
            const personal = page.locator('#student-my-progress-view');
            await personal.getByText('1 of 1 known required activities completed.').waitFor();
            assert.equal(new URL(page.url()).hash, '#/my-progress');
            assert.equal(await personal.getByLabel('Period').inputValue(), 'current');
            assert.equal(requests.at(-1).args.p_from, '2026-10-01');
            assert.equal(requests.at(-1).args.p_to, '2026-10-31');
            assert.equal(await personal.locator(`option[value="${archivedClass}"]`).count(), 0);
            const showProgress = personal.getByRole('button', { name: 'Show progress' });
            await personal.getByLabel('Period').selectOption('previous');
            await showProgress.click();
            await personal.getByText('No required work matches this report.').waitFor();
            assert.equal(requests.at(-1).args.p_from, '2026-09-01');

            await personal.getByLabel('Period').selectOption('custom');
            await personal.getByLabel('Available from', { exact: true }).fill(filters.from);
            await personal.getByLabel('Available through', { exact: true }).fill('2026-09-30');
            const beforeInvalid = requests.length;
            await showProgress.press('Enter');
            await personal.getByText('Choose an end date on or after the start date.').waitFor();
            assert.equal(requests.length, beforeInvalid);
            await personal.getByLabel('Available through', { exact: true }).fill(filters.to);
            await showProgress.press('Enter');
            await personal.getByText('1 of 1 known required activities completed.').waitFor();
            await personal.getByLabel('Activity', { exact: true }).selectOption(filters.activity);
            await personal.getByLabel('Vocabulary unit', { exact: true }).selectOption({ label: 'Internet Safety' });
            assert.equal(await personal.getByRole('button', { name: 'Download PDF' }).count(), 0);
            await showProgress.press('Enter');
            await personal.getByText(/Running first-attempt accuracy 87.5%/).waitFor();
            assert.equal(await personal.locator('dl').innerText(), fixedScope);
            assert.deepEqual(requests.at(-1).args, { ...expected, p_student_id: null });
            const [personalPdf] = await Promise.all([
                page.waitForEvent('download'),
                personal.getByRole('button', { name: 'Download PDF' }).press('Enter')
            ]);
            assert.equal(personalPdf.suggestedFilename(), 'Sparks Progress - Ana María Núñez - 2026-10-01 to 2026-10-31 - Flashcards - Internet Safety.pdf');
            await page.setViewportSize({ width: 375, height: 820 });
            await showProgress.scrollIntoViewIfNeeded();
            assert.ok(await personal.locator('form').evaluate(form => form.scrollWidth <= form.clientWidth + 1));
            await personal.getByLabel('Class', { exact: true }).selectOption(otherClass);
            await showProgress.press('Enter');
            await personal.getByText('No required work matches this report.').waitFor();
            assert.equal(requests.at(-1).args.p_class_id, otherClass);

            await page.evaluate(hash => { location.hash = hash; }, link.hash);
            await view.getByText(/Running first-attempt accuracy 87.5%/).waitFor();
            assert.equal(await view.locator('dl').innerText(), fixedScope);
            assert.equal(await view.locator('select,input').count(), 0);
            const requestCount = requests.length;
            await page.evaluate(() => { location.hash += '&from=2026-11-01'; });
            await view.getByText('This report link is incomplete or invalid.', { exact: false }).waitFor();
            assert.equal(await view.getByRole('heading', { level: 2 }).count(), 0);
            assert.equal(requests.length, requestCount);
            assert.equal(await view.getByRole('button', { name: 'Download PDF' }).count(), 0);
            await page.evaluate(() => { location.hash = location.hash.split('&from=2026-11-01')[0].replace('2026-10-01', '2026-10-02'); });
            await view.getByText('No required work matches this report.').waitFor();
            assert.equal(await view.getByRole('button', { name: 'Download PDF' }).count(), 0);
        }
        if (name) {
            const beforeCards = requests.length;
            await page.evaluate(() => {
                localStorage.setItem('student_vocabulary_view_mode', 'cards');
                location.hash = '#/units?trimester=IIIT&month=october';
            });
            const card = page.locator('#vocab-list .student-vocab-card').first();
            await card.locator('.student-vocab-completion-label').getByText('Completion', { exact: false }).waitFor();
            await card.getByText(studentId === anna ? 'Flashcards: Running first-attempt accuracy 87.5%' : 'No measured results yet', { exact: true }).waitFor();
            assert.equal(requests.length, beforeCards + 1, 'Visible vocabulary cards share one report read.');
            assert.equal(requests.at(-1).args.p_student_id, null);
            assert.equal(requests.at(-1).args.p_class_id, ids.class);
            assert.match(await card.getAttribute('aria-label'), /% complete.*Accuracy\./);
            assert.ok(await card.evaluate(element => element.scrollWidth <= element.clientWidth + 1));
            await card.press('Enter');
            await page.locator('#activity-menu-view.active').waitFor();
        }
        assert.deepEqual(fixture.errors, []);
        await page.close();
    }
    console.log('Two students downloaded their own PDFs. My Progress filtered by month, custom dates, class, activity, and unit and matched the same fixed report and filename. The original teacher link kept its filters. Vocabulary cards separated completion from the exact running accuracy.');
} finally {
    await browser?.close();
    server?.kill();
}
