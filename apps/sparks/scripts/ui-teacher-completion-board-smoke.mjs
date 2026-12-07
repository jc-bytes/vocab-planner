import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { ensureViteServer } from './lib/local-vite-server.mjs';
import { installTeacherFeatureFixture, teacherFeatureIds as ids } from './lib/teacher-feature-fixture.mjs';
import { boardAssignmentId as assignmentId, boardFixtureStudents as students, boardFixtureColumns as columns, boardFixtureFacts as facts } from './lib/completion-board-fixture.mjs';

const port = Number(process.env.UI_TEACHER_COMPLETION_BOARD_PORT || 8246), baseUrl = `http://127.0.0.1:${port}`;
const output = process.env.UI_TEACHER_COMPLETION_BOARD_OUTPUT || join(tmpdir(), 'sparks-completion-board');
const server = await ensureViteServer({ baseUrl, probePath: '/teacher.html', host: '127.0.0.1', port });
const browser = await chromium.launch();
let release;
try {
    await mkdir(output, { recursive: true });
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
    const fixture = await installTeacherFeatureFixture(page);
    let incomplete = false, hold = false, pageGone = false, notifyHeld;
    const requests = [];
    await page.route('**/rest/v1/rpc/teacher_class_completion_board_v1', async route => {
        const args = route.request().postDataJSON(); requests.push(args);
        if (hold) await new Promise(resolve => { release = resolve; notifyHeld?.(); });
        let report;
        {
            const selected = columns.filter(column => (args.p_kind === 'all' || column.kind === args.p_kind)
                && column.title.toLowerCase().includes(args.p_search.toLowerCase()));
            const allStudents = pageGone ? students.slice(0, 25) : students;
            const roster = allStudents.slice(args.p_student_offset, args.p_student_offset + args.p_student_limit);
            const pageColumns = selected.slice(args.p_assignment_offset, args.p_assignment_offset + args.p_assignment_limit);
            report = { class: { id: ids.class, name: '6A', schoolYear: 2026 }, asOf: new Date().toISOString(), totalStudents: allStudents.length,
                totalAssignments: selected.length, studentOffset: args.p_student_offset, assignmentOffset: args.p_assignment_offset,
                students: roster, columns: pageColumns, cells: roster.flatMap(student => pageColumns.map(column => facts(student.studentId, column.id))) };
        }
        if (incomplete && report.cells) report.cells.pop();
        await route.fulfill({ json: report });
    });
    await page.route('**/rest/v1/rpc/class_roster_v1', route => route.fulfill({ json: students }));
    await page.route('**/rest/v1/rpc/get_student_progress_school_v3', async route => {
        const args = route.request().postDataJSON();
        const id = Object.values(args).find(value => students.some(student => student.studentId === value)) || ids.student;
        await route.fulfill({ json: { id, studentProfile: { name: students.find(student => student.studentId === id).name }, units: {} } });
    });
    await page.route('**/rest/v1/profiles?**', async route => {
        const query = new URL(route.request().url()).searchParams.get('user_id') || '';
        const student = students.find(student => query.includes(student.studentId));
        const [first_name, ...rest] = (student?.name || 'Fixture Teacher').split(' ');
        await route.fulfill({ json: { user_id: student?.studentId || ids.teacher, first_name, last_name: rest.join(' '),
            role: student ? 'student' : 'teacher', email: student ? 'student@fixture.invalid' : 'teacher@fixture.invalid' } });
    });
    await page.route('**/rest/v1/rpc/teacher_student_insight_v1', async route => {
        const args = route.request().postDataJSON();
        await route.fulfill({ json: { assignments: columns.map(column => ({ ...column,
            ...facts(args.p_student_id, column.id), enrolled: true })) } });
    });
    await page.goto(`${baseUrl}/teacher.html#/teacher/classes?class=${ids.class}`);
    await page.getByRole('button', { name: 'Completion board', exact: true }).click();
    await page.getByRole('table', { name: '6A · Student completion' }).waitFor();
    assert.match(await page.locator('.teacher-completion-table').innerText(), /In progress · 1\/2/);
    assert.match(await page.locator('.teacher-completion-table').innerText(), /Not started · 0\/2/);
    assert.equal(await page.locator('.teacher-completion-board img').count(), 0, 'Assignment titles are literal text');
    assert.ok(requests.every(args => args.p_student_limit === 25 && args.p_assignment_limit === 5));
    console.log('Completion board: bounded pages, untouched work and literal titles passed.');
    await page.screenshot({ path: join(output, 'board-initial-1280.png'), fullPage: true });
    await page.getByLabel('Material', { exact: true }).selectOption('spark');
    await page.getByRole('button', { name: 'Apply filters', exact: true }).click();
    await page.getByText('Assignments 1–1 of 1', { exact: true }).waitFor();
    await page.getByText('Release period', { exact: true }).click();
    await page.getByLabel('Released from', { exact: true }).fill('2026-01-01T00:00');
    await page.getByLabel('Released before', { exact: true }).fill('2026-02-01T00:00');
    await page.getByRole('button', { name: 'Apply filters', exact: true }).click();
    await page.getByText('Assignments 1–1 of 1', { exact: true }).waitFor();
    assert.equal(requests.at(-1).p_kind, 'spark');
    assert.equal(requests.at(-1).p_release_from, '2026-01-01T05:00:00.000Z');
    assert.equal(requests.at(-1).p_release_to, '2026-02-01T05:00:00.000Z');
    await page.getByLabel('Released from', { exact: true }).fill('2026-03-01T00:00');
    const beforeInvalidPeriod = requests.length;
    await page.getByRole('button', { name: 'Apply filters', exact: true }).click();
    await page.getByText('Released before must be later than Released from.', { exact: true }).waitFor();
    assert.equal(requests.length, beforeInvalidPeriod);
    await page.getByLabel('Released from', { exact: true }).fill('2026-01-01T00:00');
    await page.getByLabel('Material', { exact: true }).selectOption('all');
    await page.getByLabel('Assignment title', { exact: true }).fill('Safety & networks');
    await page.getByRole('button', { name: 'Apply filters', exact: true }).click();
    await page.getByRole('button', { name: 'Next students', exact: true }).click();
    await page.getByText('Students 26–26 of 26', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Next assignments', exact: true }).click();
    await page.getByText('Assignments 6–6 of 6', { exact: true }).waitFor();
    const boardHash = new URL(page.url()).hash;
    assert.ok(boardHash.includes('studentOffset=25') && boardHash.includes('assignmentOffset=5'), boardHash);
    await page.reload();
    await page.getByText('Students 26–26 of 26', { exact: true }).waitFor();
    await page.getByText('Assignments 6–6 of 6', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Student 25 · Safety & networks 6 · Not started · 0/2', exact: true }).click();
    await page.locator('#student-profile-assigned-panel:not(.hidden) [data-assignment-card]').waitFor();
    assert.equal(await page.locator('[data-assignment-card]').count(), 1);
    assert.equal(await page.locator('[data-assignment-card]').getAttribute('data-assignment-card'), assignmentId(5));
    await page.locator('[data-assignment-card] summary').click();
    assert.match(await page.locator('#student-profile-assigned-work').innerText(), /Not started/);
    await page.getByRole('button', { name: 'Back to completion board', exact: true }).click();
    await page.getByRole('table', { name: '6A · Student completion' }).waitFor();
    assert.equal(new URL(page.url()).hash, boardHash);
    console.log('Completion board: reload, assignment focus and exact return state passed.');
    for (const width of [1280, 768, 430, 320]) {
        await page.setViewportSize({ width, height: 900 });
        await page.waitForLoadState('networkidle');
        await page.evaluate(async () => {
            await document.fonts.ready;
            const finite = document.getAnimations().filter(animation => animation.effect?.getTiming().iterations !== Infinity);
            let timeout;
            try {
                await Promise.race([Promise.all(finite.map(animation => animation.finished.catch(() => {}))),
                    new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error('Board layout did not settle.')), 2000); })]);
            } finally { clearTimeout(timeout); }
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            window.scrollTo({ top: 0, left: 0, behavior: 'instant' });
        });
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `Page fits ${width}px; only the matrix may scroll horizontally`);
        const geometry = await page.evaluate(() => {
            const board = document.querySelector('.teacher-completion-board'), sidebar = document.querySelector('#teacher-tab-shell');
            const parents = [];
            for (let node = board; node; node = node.parentElement) {
                const rect = node.getBoundingClientRect();
                parents.push({ tag: node.tagName, id: node.id, classes: node.className, left: rect.left, right: rect.right,
                    client: node.clientWidth, scroll: node.scrollWidth, scrollLeft: node.scrollLeft, overflow: getComputedStyle(node).overflowX });
            }
            return { boardLeft: board.getBoundingClientRect().left, sidebarRight: innerWidth > 1120 ? Math.max(0, sidebar?.getBoundingClientRect().right || 0) : 0, parents };
        });
        assert.ok(geometry.boardLeft >= geometry.sidebarRight - 1, `Report is visible beside the sidebar at ${width}px: ${JSON.stringify(geometry)}`);
        await page.screenshot({ path: join(output, `board-${width}.png`), fullPage: true });
    }
    pageGone = true;
    await page.reload();
    await page.getByText('This student page is no longer available. Use Previous students.', { exact: true }).waitFor();
    await page.getByText('Students: 25 · Page unavailable', { exact: true }).waitFor();
    assert.equal(await page.getByText('No students are currently enrolled in this class.', { exact: true }).count(), 0);
    await page.getByRole('button', { name: 'Previous students', exact: true }).click();
    await page.getByRole('table', { name: '6A · Student completion' }).waitFor();
    pageGone = false;
    incomplete = true;
    await page.reload();
    await page.getByText('The completion board is incomplete. Refresh the board.', { exact: true }).waitFor();
    assert.equal(await page.locator('.teacher-completion-table').count(), 0, 'Missing evidence never appears as untouched or completed work');
    incomplete = false;
    await page.getByRole('button', { name: 'Retry completion', exact: true }).click();
    await page.getByRole('table', { name: '6A · Student completion' }).waitFor();
    console.log('Completion board: responsive containment and incomplete-read retry passed.');
    hold = true;
    const responseHeld = new Promise(resolve => { notifyHeld = resolve; });
    await page.getByRole('button', { name: 'Previous assignments', exact: true }).click();
    let deadline;
    try { await Promise.race([responseHeld, new Promise((_, reject) => { deadline = setTimeout(() => reject(new Error('Board fixture did not reach its held read.')), 5000); })]); }
    finally { clearTimeout(deadline); }
    await page.getByRole('button', { name: 'Back to classwork', exact: true }).click();
    await page.getByRole('button', { name: 'Completion board', exact: true }).waitFor();
    hold = false; release();
    await page.waitForLoadState('networkidle');
    assert.equal(await page.locator('.teacher-completion-table').count(), 0, 'A departed board never paints its held response');
    assert.deepEqual(fixture.errors, []);
    const result = { passed: true, backend: 'synthetic transport', boundedPages: true,
        assignmentFocus: true, returnState: true, incompleteReadRejected: true, staleResponseIgnored: true, screenshots: output };
    await writeFile(join(output, 'results.json'), JSON.stringify(result, null, 2) + '\n'); console.log(JSON.stringify(result));
} finally { release?.(); await browser.close(); server?.kill(); }
