import test from 'node:test';
import assert from 'node:assert/strict';
import { assignmentResultRows, vocabularyStudentRows, assignmentResultsCsv, assignmentStatus } from '../js/teacherAssignmentResults.js';
import { assignmentListTab, loadAssignmentReviewQueue } from '../js/teacherAssignmentReviewQueue.js';

test('assignment views separate future, current and historical work', () => {
    const assignment = { release_at: '2026-10-01', close_at: '2026-11-01' };
    assert.equal(assignmentListTab(assignment, {}, Date.parse('2026-09-01')), 'scheduled');
    assert.equal(assignmentListTab(assignment, {}, Date.parse('2026-10-19')), 'current');
    assert.equal(assignmentListTab(assignment, {}, Date.parse('2026-12-01')), 'history');
    assert.equal(assignmentListTab(assignment, { archived: true }, 0), 'history');
    assert.equal(assignmentListTab({ ...assignment, withdrawn: true }, {}, 0), 'history');
});

test('review queue counts new revisions and omits reviewed, automatic and unrelated work', async () => {
    const calls = [];
    const queue = await loadAssignmentReviewQueue({
        listReviewResponses: async ids => {
            assert.deepEqual(ids, ['spark']);
            return [
                { assignment_id: 'spark', student_id: 'new', revision: 2 },
                { assignment_id: 'spark', student_id: 'done', revision: 1 },
                { assignment_id: 'spark', student_id: 'automatic', evaluation: { needsTeacherReview: false } },
                { assignment_id: 'unrelated', student_id: 'secret' }
            ];
        },
        assignmentFeedback: async id => { calls.push(id); return [
            { student_id: 'new', activity_type: '', review_status: 'reviewed', response_revision: 1 },
            { student_id: 'done', activity_type: '', review_status: 'needs_revision', response_revision: 1 }
        ]; }
    }, [{ id: 'spark', kind: 'spark' }, { id: 'vocab', kind: 'vocabulary' }]);
    assert.deepEqual([...queue], [['spark', 1]]); assert.deepEqual(calls, ['spark']);
});

test('review queue propagates failed or aborted reads instead of claiming no work needs review', async () => {
    const repository = { listReviewResponses: async () => [{ assignment_id: 'spark', student_id: 's' }],
        assignmentFeedback: async () => { throw new Error('Review unavailable'); } };
    await assert.rejects(loadAssignmentReviewQueue(repository, [{ id: 'spark', kind: 'spark' }]), /Review unavailable/);
    const controller = new AbortController(); controller.abort();
    await assert.rejects(loadAssignmentReviewQueue(repository, [{ id: 'spark', kind: 'spark' }], { signal: controller.signal }), { name: 'AbortError' });
});

test('review preserves zero results and represents absent work without an invented score', () => {
    const rows = assignmentResultRows('vocabulary', [{ studentId: 'a', name: 'A', activity: 'matching', score: 0, accuracy: 0, complete: false }], [{ studentId: 'a', name: 'A' }, { studentId: 'b', name: 'B' }]);
    assert.equal(rows[0].score, 0); assert.equal(rows[0].accuracy, 0);
    assert.equal(rows[1].score, ''); assert.equal(rows[1].status, 'No work submitted');
});
test('scoped CSV exports only selected students, exact content, and neutralizes spreadsheet formulas', () => {
    const rows = assignmentResultRows('spark', [{ student_id: 'a', response: ' =SUM(1,2)\n"quoted"', evaluation: { correct: 0, automaticTotal: 2, needsTeacherReview: true } }], [{ studentId: 'a', name: 'A' }, { studentId: 'b', name: 'B' }]);
    const csv = assignmentResultsCsv({ rows, studentIds: ['a'], kind: 'spark', className: '6A', assignmentTitle: 'My Spark', includeDates: false });
    assert.match(csv, /"a","A","Submitted"/); assert.ok(!csv.includes('"b","B"'));
    assert.ok(csv.includes('"\' =SUM(1,2)\n""quoted"""')); assert.match(csv, /"0","2","Yes"/);
    assert.ok(!csv.includes('Updated at'));
});
test('assignment statuses distinguish release, response close, and withdrawal', () => {
    const assignment = { release_at: '2026-09-10T00:00:00Z', close_at: '2026-09-12T00:00:00Z' };
    assert.equal(assignmentStatus(assignment, Date.parse('2026-09-09')), 'Scheduled');
    assert.equal(assignmentStatus(assignment, Date.parse('2026-09-11')), 'Available');
    assert.equal(assignmentStatus(assignment, Date.parse('2026-09-13')), 'Closed');
    assert.equal(assignmentStatus({ ...assignment, withdrawn: true }, 0), 'Withdrawn');
});

test('PDF contains only selected students and preserves missing scores', async () => {
    const { createAssignmentResultsPdf } = await import('../js/teacherAssignmentPdf.js');
    const rows = assignmentResultRows('vocabulary', [{ studentId: 'a', name: 'Selected student', activity: 'matching', score: 0 }], [{ studentId: 'b', name: 'Excluded student' }]);
    const blob = createAssignmentResultsPdf({ rows, studentIds: ['a'], kind: 'vocabulary', className: 'Technology 6A', assignmentTitle: 'Vocabulary assessment', orientation: 'landscape' });
    const pdf = Buffer.from(await blob.arrayBuffer()).toString('latin1');
    assert.ok(pdf.startsWith('%PDF-')); assert.ok(pdf.includes('Selected student')); assert.ok(!pdf.includes('Excluded student'));
    assert.ok(pdf.includes('Vocabulary assessment')); assert.ok(pdf.includes('Technology 6A'));
});

test('written-only Spark responses have no invented automatic score', () => {
    const rows = assignmentResultRows('spark', [{ student_id: 'a', response: '<script>plain text</script>', evaluation: { correct: 0, automaticTotal: 0, needsTeacherReview: true } }], []);
    assert.equal(rows[0].score, ''); assert.equal(rows[0].automaticTotal, ''); assert.equal(rows[0].needsTeacherReview, true);
});

test('legacy written Spark responses still need review without automatic evaluation', () => {
    const [row] = assignmentResultRows('spark', [{ student_id: 'a', response: 'My written explanation.' }], []);
    assert.equal(row.needsTeacherReview, true); assert.equal(row.score, '');
});

test('vocabulary summary averages attempted required accuracy and retains missing students', () => {
    const rows = assignmentResultRows('vocabulary', [
        {studentId:'a',activity:'flashcards',accuracy:20,complete:true},
        {studentId:'a',activity:'matching',accuracy:50,complete:true},
        {studentId:'a',activity:'quiz',accuracy:100,complete:true}
    ], [{studentId:'a',name:'Ana'}, {studentId:'b',name:'Ben'}]);
    const result = vocabularyStudentRows(rows, {requiredActivities:['flashcards','matching']}, [
        {user_id:'a',activity_type:'flashcards'}, {user_id:'a',activity_type:'matching'}, {user_id:'a',activity_type:'matching'}
    ]);
    assert.equal(result.length, 2);
    assert.equal(result[0].averageAccuracy, 35);
    assert.equal(result[0].completed, 2);
    assert.equal(result[0].inProgress, 0);
    assert.equal(result[0].notStarted, 0);
    assert.equal(result[0].status, 'Complete');
    assert.equal(result[1].required, 2);
    assert.equal(result[1].completed, 0);
    assert.equal(result[1].inProgress, 0);
    assert.equal(result[1].notStarted, 2);
    assert.equal(result[1].status, 'Not started');
    assert.equal(result[1].averageAccuracy, null);
    assert.equal(vocabularyStudentRows(rows, null, null)[0].required, null);
    assert.equal(vocabularyStudentRows(rows, null, null)[0].status, 'Progress unavailable');
    assert.equal(vocabularyStudentRows(rows, {requiredActivities:['matching']}, [])[0].status, 'In progress');
});

test('required work shows partial activity separately without treating accuracy as completion', () => {
    const rows = assignmentResultRows('vocabulary', [
        {studentId:'a',activity:'matching',score:25,accuracy:75,complete:false},
        {studentId:'a',activity:'matching',score:40,accuracy:75,complete:false},
        {studentId:'b',activity:'quiz',score:90,accuracy:90,complete:false}
    ], [{studentId:'a',name:'Ana'}, {studentId:'b',name:'Ben'}]);
    const settings = {requiredActivities:['matching','flashcards']};
    const [partial, optionalOnly] = vocabularyStudentRows(rows, settings, []);
    assert.equal(partial.completed, 0);
    assert.equal(partial.inProgress, 1);
    assert.equal(partial.notStarted, 1);
    assert.equal(partial.averageAccuracy, 75);
    assert.deepEqual(partial.requiredTasks, [
        {activity:'matching',status:'in-progress',progress:25}, {activity:'flashcards',status:'not-started',progress:0}
    ]);
    assert.equal(optionalOnly.inProgress, 0);
    assert.equal(optionalOnly.status, 'Not started');
    const [completed] = vocabularyStudentRows(rows, settings, [{user_id:'a',activity_type:'matching'}]);
    assert.equal(completed.completed, 1);
    assert.equal(completed.inProgress, 0);
    assert.equal(completed.notStarted, 1);
    assert.equal(vocabularyStudentRows(rows, settings, null)[0].requiredTasks, null);
});

test('activity percentages measure saved work, never quiz accuracy', () => {
    const records = [
        {studentId:'a',activity:'matching',score:25,accuracy:75},
        {studentId:'a',activity:'quiz',score:100,accuracy:100,details:{evidence:{answeredCount:1,correctCount:1,totalCount:4}}},
        {studentId:'a',activity:'flashcards',score:50,details:{evidence:{masteredCount:3,correctCount:3,totalCount:6}}},
        {studentId:'a',activity:'synonym-antonym',score:100,accuracy:100},
        {studentId:'a',activity:'word-search',score:40},
        {studentId:'a',activity:'unknown',score:75}
    ];
    const settings = {requiredActivities:records.map(row => row.activity)};
    const summarize = values => vocabularyStudentRows(assignmentResultRows('vocabulary', values, []), settings, [])[0];
    const summary = summarize(records);
    assert.deepEqual(summary.requiredTasks.map(task => task.progress), [25,25,50,null,40,null]);
    assert.equal(summary.completed, 0);
    const finishedQuiz = summarize([{studentId:'a',activity:'quiz',score:50,details:{evidence:{answeredCount:4,totalCount:4}}}]);
    assert.equal(finishedQuiz.requiredTasks.find(task => task.activity === 'quiz').progress, 100);
    assert.equal(finishedQuiz.completed, 0);
    const invalidQuiz = summarize([{studentId:'a',activity:'quiz',score:100,details:{evidence:{answeredCount:8,totalCount:4}}}]);
    assert.equal(invalidQuiz.requiredTasks.find(task => task.activity === 'quiz').progress, null);
    const newest = summarize([
        {studentId:'a',activity:'matching',score:25,updatedAt:'2026-11-14T10:00:00Z'},
        {studentId:'a',activity:'matching',score:50,updatedAt:'2026-11-14T11:00:00Z'}
    ]);
    assert.equal(newest.requiredTasks.find(task => task.activity === 'matching').progress, 50);
});

test('overall activity progress averages every required segment and preserves unknown amounts', () => {
    const rows = assignmentResultRows('vocabulary', [
        {studentId:'a',activity:'matching',score:25,accuracy:75},
        {studentId:'a',activity:'quiz',score:100,accuracy:100}
    ], [{studentId:'b',name:'Ben'}]);
    const summarize = (requiredActivities, completions = []) => vocabularyStudentRows(rows, {requiredActivities}, completions);
    assert.equal(summarize(['matching','flashcards'])[0].overallProgress, 12.5);
    assert.equal(summarize(['matching','flashcards'])[1].overallProgress, 0);
    assert.equal(summarize(['matching','flashcards'], [{user_id:'a',activity_type:'flashcards'}])[0].overallProgress, 62.5);
    assert.equal(summarize(['matching'], [{user_id:'a',activity_type:'matching'}])[0].overallProgress, 100);
    assert.equal(summarize(['matching','quiz'])[0].overallProgress, null);
    assert.equal(summarize([])[0].overallProgress, null);
    assert.equal(summarize(['matching'], null)[0].overallProgress, null);
});
