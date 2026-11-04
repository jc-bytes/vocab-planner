import test from 'node:test';
import assert from 'node:assert/strict';
import { safeStudentReturnRoute, studentProfileContext, studentProfileRoute, returnStudentProgress, openStudentProgress } from '../js/teacherStudentNavigation.js';

const board = '#/teacher/classes?class=class-a&tab=completion&studentOffset=25&assignmentOffset=5';
function manager() {
    const calls = [];
    return { calls, schoolContext: { getSchoolId: () => 'school-a' },
        parseRoute: hash => hash === board || hash === undefined ? { view: 'classes', classId: 'class-a', tab: 'completion' } : { view: 'classes', classId: 'class-b' },
        buildRoute: () => board, ensureAuthenticated: () => true,
        setRoute: route => calls.push(route), applyRoute: route => route,
        activeStudentId: 'student-a', activeStudentProfileTab: 'assigned' };
}
test('student return destinations cannot escape the local teacher workspace', () => {
    for (const hash of ['https://example.invalid/', '#/teacher/classes/extra', '#/teacher/settings', '#/teacher/classes?' + 'x'.repeat(4096)]) {
        assert.equal(safeStudentReturnRoute(hash, () => ({ view: 'classes' })), null);
    }
    assert.equal(safeStudentReturnRoute(board, () => { throw new Error('bad link'); }), null);
    assert.equal(safeStudentReturnRoute(board, () => ({ view: 'classes' })).view, 'classes');
});
test('student context rejects a different school or invalid year before data reads', () => {
    assert.throws(() => studentProfileContext(manager(), { schoolId: 'school-b' }), /different school/);
    for (const schoolYear of [NaN, '2026', 0, 2201]) assert.throws(() => studentProfileContext(manager(), { schoolYear }), /invalid school year/);
    assert.equal(studentProfileContext(manager(), { classId: 'class-a', returnRoute: '#/teacher/classes?class=class-b' }).returnRoute, undefined);
});
test('assignment drill-down carries the exact report return state through profile tabs', () => {
    const m = manager();
    const route = openStudentProgress(m, 'student-a', { classId: 'class-a', assignmentId: 'assignment-a', schoolYear: 2026 });
    assert.equal(route.returnRoute, board); assert.equal(route.tab, 'assigned'); assert.equal(route.schoolId, 'school-a');
    m.studentProfileNavigation = studentProfileContext(m, route);
    const next = studentProfileRoute(m, 'overview');
    assert.equal(next.assignmentId, 'assignment-a'); assert.equal(next.returnRoute, board);
    assert.deepEqual(returnStudentProgress(m), { view: 'classes', classId: 'class-a', tab: 'completion' });
});
test('changing school discards a cached report return destination', () => {
    const m = manager(); m.studentProfileNavigation = { returnRoute: board, schoolId: 'school-b' };
    assert.deepEqual(returnStudentProgress(m), { view: 'students' });
});
