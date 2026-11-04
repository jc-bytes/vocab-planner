import test from 'node:test';
import assert from 'node:assert/strict';
import { buildClassCompletionBoard } from '../js/teacherClassCompletionBoardModel.js';

const now = Date.parse('2026-10-14T15:00:00Z');
const vocab = (id, extra = {}) => ({ id, kind: 'vocabulary', releaseAt: '2026-10-01T00:00:00Z', content: { activitySettings: { requiredActivities: ['matching', 'quiz', 'flashcards'] } }, ...extra });
const student = { studentId: 'student', name: 'Student' };
const facts = (assignmentId, extra = {}) => ({ assignmentId, studentId: 'student', progress: [], feedback: [], ...extra });
const board = (columns, cells) => buildClassCompletionBoard({ students: [student], columns, cells }, now).rows[0];

test('matrix matches the required checklist and ignores optional high scores', () => {
    const row = board([vocab('a')], [facts('a', { progress: [
        { activity_type: 'matching', verified: true, is_complete: true },
        { activity_type: 'quiz', verified: true, score: 100, is_complete: false },
        { activity_type: 'scramble', verified: true, is_complete: true }
    ] })]);
    assert.equal(row.cells[0].status, 'In progress');
    assert.equal(row.cells[0].completed, 1); assert.equal(row.cells[0].required, 3);
    assert.equal(row.summary.completed, 1); assert.equal(row.summary.required, 3);
});

test('untouched, unknown, optional-only, and missing cells stay distinct', () => {
    const row = board([vocab('untouched'), vocab('unknown', { content: {} }), vocab('optional', { content: { activitySettings: { requiredActivities: [] } } }), vocab('missing')],
        [facts('untouched'), facts('unknown'), facts('optional')]);
    assert.deepEqual(row.cells.map(cell => cell.status), ['Not started', 'Unavailable', 'No required work', 'Unavailable']);
    assert.equal(row.cells[1].required, null); assert.equal(row.cells[2].required, 0);
    assert.equal(row.summary.required, null);
});

test('scheduled, withdrawn, historical and retired cells do not inflate current totals', () => {
    const columns = [vocab('available'), vocab('scheduled', { releaseAt: '2027-01-01T00:00:00Z' }), vocab('withdrawn', { withdrawn: true }),
        vocab('archived', { archived: true }), vocab('retired', { content: { activitySettings: { requiredActivities: ['quiz'], retiredWeeklySet: true } } })];
    const row = board(columns, columns.map(column => facts(column.id)));
    assert.deepEqual(row.cells.map(cell => cell.lifecycle), ['Available', 'Scheduled', 'Withdrawn', 'Historical', 'Retired']);
    assert.equal(row.summary.required, 3);
});

test('reading review is bound to the current response revision and separated from student overdue work', () => {
    const column = { id: 'reading', kind: 'spark', releaseAt: '2026-10-01T00:00:00Z', dueAt: '2026-10-02T00:00:00Z', content: { checkMode: 'required' } };
    const response = { revision: 2, evaluation: { isComplete: true, needsTeacherReview: true } };
    const row = board([column], [facts('reading', { response, feedback: [{ activity_type: '', review_status: 'reviewed', response_revision: 1 }] })]);
    assert.equal(row.cells[0].status, 'Needs review'); assert.equal(row.summary.awaitingReview, 1); assert.equal(row.summary.overdue, 0);
    const accepted = board([column], [facts('reading', { response, feedback: [{ activity_type: '', review_status: 'reviewed', response_revision: 2 }] })]);
    assert.equal(accepted.cells[0].status, 'Completed'); assert.equal(accepted.summary.completed, 1);
});

test('closed unfinished work remains pending and optional reading adds no requirement', () => {
    const columns = [vocab('closed', { dueAt: '2026-10-02T00:00:00Z', closeAt: '2026-10-03T00:00:00Z' }),
        { id: 'optional', kind: 'spark', releaseAt: '2026-10-01T00:00:00Z', content: { checkMode: 'optional' } }];
    const row = board(columns, columns.map(column => facts(column.id)));
    assert.equal(row.cells[0].lifecycle, 'Closed'); assert.equal(row.summary.overdue, 3);
    assert.equal(row.cells[1].status, 'No required check'); assert.equal(row.summary.required, 3);
});
