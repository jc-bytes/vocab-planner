import test from 'node:test';
import assert from 'node:assert/strict';
import { classCompletionBoard } from '../js/services/teacherClassCompletionBoardReads.js';
const filters = { classId: 'class', schoolYear: 2026 };
const fixture = () => ({ class: { id: 'class', schoolYear: 2026 }, asOf: '2026-10-14T15:00:00Z', totalStudents: 1, totalAssignments: 1,
    studentOffset: 0, assignmentOffset: 0, students: [{ studentId: 'student' }], columns: [{ id: 'assignment' }], cells: [{ studentId: 'student', assignmentId: 'assignment', progress: [] }] });
test('board read requests a bounded page and checks its school after awaiting', async () => {
    let school = 'school', request;
    const rpc = async (name, args) => { request = { name, args }; return fixture(); };
    assert.equal((await classCompletionBoard(rpc, () => school, school, filters)).cells.length, 1);
    assert.equal(request.args.p_student_limit, 25); assert.equal(request.args.p_assignment_limit, 5);
    await assert.rejects(classCompletionBoard(async () => { school = 'other'; return fixture(); }, () => school, 'school', filters), /school changed/);
});
test('board read rejects missing, duplicate, foreign cells and truncated pages', async () => {
    for (const change of [report => report.cells.pop(), report => report.cells.push(report.cells[0]), report => report.cells[0].studentId = 'foreign',
        report => report.totalStudents = 2, report => report.class.id = 'other', report => report.asOf = 'invalid']) {
        const report = fixture(); change(report);
        await assert.rejects(classCompletionBoard(async () => report, () => 'school', 'school', filters), /incomplete/);
    }
});
test('cancelled board responses cannot render as empty work', async () => {
    const controller = new AbortController();
    await assert.rejects(classCompletionBoard(async () => { controller.abort(); return fixture(); }, () => 'school', 'school', filters, { signal: controller.signal }), { name: 'AbortError' });
});
