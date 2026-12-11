import { readingReviewStatus } from './teacherStudentFeedbackModel.js';
import { studentActivityWork } from './teacherActivityWorkModel.js';
// Shared review/export model. Missing work stays missing rather than becoming a zero.
export function assignmentResultRows(kind, records, roster, feedback = [], completions) {
    const people = new Map(roster.map(s => [s.studentId, s]));
    const rows = records.map(record => {
        const studentId = record.studentId || record.student_id;
        const review = feedback.find(f => f.student_id === studentId && f.activity_type === (kind === 'spark' ? '' : record.activity));
        const reviewedStatus = kind === 'spark' ? readingReviewStatus(record, review) : null;
        return {
            feedback: review || null,
            responseRevision: record.revision ?? null,
            studentId,
            name: record.name || people.get(studentId)?.name || 'Former class member',
            activity: kind === 'spark' ? 'Spark' : record.activity,
            status: kind === 'spark' ? review && review.review_status !== 'unreviewed' ? reviewedStatus : 'Submitted'
                : (Array.isArray(completions) ? completions.some(item => item.user_id === studentId && item.activity_type === record.activity) : record.complete) ? 'Complete' : 'In progress',
            score: kind === 'spark' ? (record.evaluation?.automaticTotal > 0 ? record.evaluation.correct ?? '' : '') : record.score ?? '',
            accuracy: kind === 'spark' ? '' : record.accuracy ?? '',
            evidence: kind === 'spark' ? null : record.details?.evidence ?? null,
            response: kind === 'spark' ? record.response || '' : '',
            automaticTotal: kind === 'spark' && record.evaluation?.automaticTotal > 0 ? record.evaluation.automaticTotal : '',
            needsTeacherReview: kind === 'spark' ? reviewedStatus === 'Needs review' : false,
            updatedAt: record.updatedAt || record.submitted_at || ''
        };
    });
    const submitted = new Set(rows.map(r => r.studentId));
    for (const student of roster) if (!submitted.has(student.studentId)) {
        rows.push({ studentId: student.studentId, name: student.name, activity: '', status: 'No work submitted',
            feedback: feedback.find(f => f.student_id === student.studentId && f.activity_type === '') || null, responseRevision: null,
            score: '', accuracy: '', response: '', automaticTotal: '', updatedAt: '' });
    }
    return rows;
}
export function vocabularyStudentRows(rows, settings, completions) {
    const known = Array.isArray(settings?.requiredActivities) && Array.isArray(completions);
    const required = new Set(known ? settings.requiredActivities : []);
    const completed = new Map();
    for (const item of completions || []) {
        if (!required.has(item.activity_type)) continue;
        if (!completed.has(item.user_id)) completed.set(item.user_id, new Set());
        completed.get(item.user_id).add(item.activity_type);
    }
    const groups = new Map();
    for (const row of rows) {
        if (!groups.has(row.studentId)) groups.set(row.studentId, {studentId: row.studentId, name: row.name, activities: []});
        if (row.activity) groups.get(row.studentId).activities.push(row);
    }
    return [...groups.values()].map(student => {
        const accuracies = student.activities.filter(row => required.has(row.activity) && row.accuracy !== '' && row.accuracy !== null
            && Number.isFinite(Number(row.accuracy))).map(row => Number(row.accuracy));
        const completedCount = completed.get(student.studentId)?.size || 0;
        const activities = studentActivityWork({ settings, rows: student.activities,
            completions: known ? [...(completed.get(student.studentId) || [])] : null });
        const requiredTasks = known ? activities.filter(task => task.required).map(({activity, status, progress}) => ({activity, status, progress})) : null;
        const inProgress = requiredTasks?.filter(task => task.status === 'in-progress').length || 0;
        const notStarted = requiredTasks?.filter(task => task.status === 'not-started').length || 0;
        const overallProgress = requiredTasks?.length && requiredTasks.every(task => task.progress !== null)
            ? requiredTasks.reduce((sum, task) => sum + task.progress, 0) / requiredTasks.length : null;
        const status = !known ? 'Progress unavailable' : !required.size ? 'No required work'
            : completedCount === required.size ? 'Complete' : inProgress || completedCount ? 'In progress' : 'Not started';
        return {...student, status, requiredTasks, overallProgress, inProgress, notStarted, required: known ? required.size : null, completed: completedCount,
            averageAccuracy: accuracies.length ? accuracies.reduce((sum, value) => sum + value, 0) / accuracies.length : null};
    });
}

export function csvCell(value) {
    const text = String(value ?? '');
    // Neutralize formula prefixes, including when preceded by whitespace.
    return `"${(/^[\s]*[=+@\-]|^[\t\r\n]/.test(text) ? "'" + text : text).replaceAll('"', '""')}"`;
}
export function assignmentResultsCsv({ rows, studentIds, kind, includeDates = true, className, assignmentTitle }) {
    const selected = new Set(studentIds);
    const columns = ['Class', 'Assignment', 'Student ID', 'Student', 'Status', ...(kind === 'spark'
        ? ['Response', 'Automatic correct', 'Automatic total', 'Written review needed']
        : ['Activity', 'Score', 'Accuracy']), ...(includeDates ? ['Updated at'] : [])];
    const data = rows.filter(row => selected.has(row.studentId)).map(row => [className, assignmentTitle, row.studentId, row.name, row.status,
        ...(kind === 'spark' ? [row.response, row.score, row.automaticTotal, row.status === 'No work submitted' ? '' : row.needsTeacherReview ? 'Yes' : 'No'] : [row.activity, row.score, row.accuracy]),
        ...(includeDates ? [row.updatedAt] : [])]);
    return '\uFEFF' + [columns, ...data].map(row => row.map(csvCell).join(',')).join('\r\n');
}
export function assignmentStatus(assignment, now = Date.now()) {
    if (assignment.withdrawn) return 'Withdrawn';
    if (new Date(assignment.release_at).getTime() > now) return 'Scheduled';
    if (assignment.close_at && new Date(assignment.close_at).getTime() <= now) return 'Closed';
    return 'Available';
}
