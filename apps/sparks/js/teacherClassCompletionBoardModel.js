import { buildStudentInsight } from './teacherStudentInsightModel.js';

// The matrix uses the same evidence and labels as the student drill-down.
export function buildClassCompletionBoard(report, now = Date.now()) {
    const evidence = new Map((report.cells || []).map(cell => [JSON.stringify([cell.studentId, cell.assignmentId]), cell]));
    const rows = report.students.map(student => {
        const summary = { required: 0, completed: 0, overdue: 0, awaitingReview: 0, unavailable: 0 };
        const cells = report.columns.map(column => {
            const facts = evidence.get(JSON.stringify([student.studentId, column.id]));
            // Missing cells are a failed/incomplete read, never untouched work.
            if (!facts) {
                const scope = buildStudentInsight({ assignments: [{ ...column, enrolled: true }] }, now).work[0];
                if (scope.current) summary.unavailable++;
                return { assignmentId: column.id, status: 'Unavailable', required: null, completed: null, current: scope.current, lifecycle: scope.lifecycle };
            }
            const insight = buildStudentInsight({ assignments: [{ ...column, ...facts, id: column.id, enrolled: true }] }, now);
            const work = insight.work[0];
            const required = work.known ? work.kind === 'spark' ? Number(work.readingRequired) : work.activities.filter(activity => activity.required).length : null;
            const completed = work.known ? work.kind === 'spark' ? Number(work.readingRequired && work.readingStatus === 'Completed')
                : work.activities.filter(activity => activity.required && activity.status === 'Completed').length : null;
            const status = !work.known ? 'Unavailable' : required === 0 ? work.kind === 'spark' ? 'No required check' : 'No required work'
                : work.kind === 'spark' ? work.readingStatus : completed === required ? 'Completed'
                    : work.activities.some(activity => activity.required && activity.status !== 'Not started') ? 'In progress' : 'Not started';
            if (work.current) {
                summary.required += required ?? 0; summary.completed += completed ?? 0;
                summary.overdue += insight.summary.overdue; summary.awaitingReview += insight.summary.review;
                summary.unavailable += Number(!work.known);
            }
            return { assignmentId: column.id, status, required, completed, current: work.current, lifecycle: work.lifecycle, overdue: work.overdue };
        });
        if (summary.unavailable) summary.required = summary.completed = summary.overdue = null;
        return { ...student, cells, summary };
    });
    return { ...report, rows };
}
