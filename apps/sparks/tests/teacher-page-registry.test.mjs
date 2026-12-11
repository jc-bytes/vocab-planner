import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const { defineTeacherPages, teacherPageRegistry } = await import('../js/teacherPageRegistry.js');

const EXPECTED_PRIMARY_PAGES = [
    { id: 'overview', viewId: 'teacher-overview-view' },
    { id: 'classes', viewId: 'teacher-classes-view' },
    { id: 'students', viewId: 'teacher-class-students-view' },
    { id: 'vocabulary', viewId: 'teacher-dashboard-view' },
    { id: 'settings', viewId: 'teacher-data-management-view' }
];
const EXPECTED_SETTINGS_SUBPAGES = [
    { id: 'administration', viewId: 'teacher-administration-view' },
    { id: 'platform', viewId: 'teacher-platform-view' }
];

function readAttribute(tag, name) {
    return tag.match(new RegExp(`\\b${name}=["']([^"']+)["']`))?.[1] || null;
}

test('teacher page registry matches every top-level navigation destination', async () => {
    const [teacherHtml, teacherShell] = await Promise.all([
        readFile(new URL('../teacher.html', import.meta.url), 'utf8'),
        readFile(new URL('../js/teacherShell.js', import.meta.url), 'utf8')
    ]);
    const htmlPages = Array.from(teacherHtml.matchAll(/<button\b[^>]*>/g), match => match[0])
        .filter(tag => (readAttribute(tag, 'class') || '').split(/\s+/).includes('teacher-tab'))
        .map(tag => ({
            id: readAttribute(tag, 'data-section'),
            viewId: readAttribute(tag, 'aria-controls')
        }));

    assert.equal(Object.isFrozen(teacherPageRegistry), true);
    assert.equal(Object.isFrozen(teacherPageRegistry.pages), true);
    teacherPageRegistry.pages.forEach(page => {
        assert.equal(Object.isFrozen(page), true);
        assert.deepEqual(Object.keys(page), ['id', 'viewId']);
        assert.equal(teacherPageRegistry.get(page.id), page);
    });
    assert.deepEqual(htmlPages, EXPECTED_PRIMARY_PAGES);
    assert.doesNotMatch(teacherHtml, /id="tab-assignments"/);
    assert.equal(teacherPageRegistry.get('assignments').viewId, 'teacher-assignments-view');
    const allSettingsAndPrimary = [...EXPECTED_PRIMARY_PAGES, ...EXPECTED_SETTINGS_SUBPAGES];
    assert.deepEqual(
        teacherPageRegistry.pages.filter(page => allSettingsAndPrimary.some(primary => primary.id === page.id)),
        allSettingsAndPrimary
    );
    assert.match(teacherShell, /teacherPageRegistry\.pages\.map\(page => page\.viewId\)/);
    allSettingsAndPrimary.forEach(page => {
        assert.match(teacherHtml, new RegExp(`\\sid=["']${page.viewId}["']`));
    });
    assert.equal(teacherPageRegistry.get('quizzes'), null);
    assert.doesNotMatch(teacherHtml, /id="tab-quizzes"|id="teacher-quizzes-view"|data-content-destination="quizzes"/);
    assert.equal(teacherPageRegistry.get('word-hunt-review'), null);
    assert.equal(teacherPageRegistry.get('student-profile'), null);
});

test('teacher page descriptors reject ambiguous registration', () => {
    const base = { id: 'overview', viewId: 'overview-view' };
    assert.throws(() => defineTeacherPages([]), /at least one descriptor/);
    assert.throws(() => defineTeacherPages([null]), /descriptors must be objects/);
    assert.throws(() => defineTeacherPages([{ ...base, label: 'Overview' }]), /unsupported field label/);
    assert.throws(() => defineTeacherPages([base, { ...base }]), /Duplicate teacher page id/);
    assert.throws(() => defineTeacherPages([
        base,
        { id: 'students', viewId: 'overview-view' }
    ]), /Duplicate teacher page view/);

    const sharedDataView = defineTeacherPages([
        { id: 'data', viewId: 'data-view' },
        { id: 'settings', viewId: 'data-view' }
    ]);
    assert.equal(sharedDataView.pages.length, 2);
});

test('teacher history has one hash-route event authority', async () => {
    const listenerSource = await readFile(new URL('../js/teacherGlobalListeners.js', import.meta.url), 'utf8');
    assert.equal((listenerSource.match(/addEventListener\('hashchange'/g) || []).length, 1);
    assert.doesNotMatch(listenerSource, /addEventListener\('popstate'/);
});
