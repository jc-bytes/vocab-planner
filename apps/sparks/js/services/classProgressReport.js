import { buildStudentInsight, isCompletedProgressStatus } from '../teacherStudentInsightModel.js';

export async function classProgressReport(rpc, { classId, from, to, activity = null, vocabularyId = null, studentId = null }, options) {
    const data = await rpc('v2_class_progress_report', {
        p_class_id: classId, p_from: from, p_to: to, p_activity: activity,
        p_vocabulary_id: vocabularyId, p_student_id: studentId
    }, options);
    const report = buildReport(data, { from, to, activity, vocabularyId });
    if (!activity && !vocabularyId) {
        const units = new Map();
        for (const assignment of data.assignments) {
            if (assignment.vocabularyId) units.set(assignment.vocabularyId, assignment.vocabularyName || assignment.title);
        }
        report.vocabularyUnits = [...units].sort((a, b) => a[1].localeCompare(b[1]));
    }
    return report;
}

export async function teacherClassReportPage(rpc, { classId, from, to, activity = null, vocabularyId = null, studentIds }, options) {
    const { units, reports } = await rpc('v2_teacher_class_report_page', {
        p_class_id: classId, p_from: from, p_to: to, p_activity: activity,
        p_vocabulary_id: vocabularyId, p_student_ids: studentIds
    }, options);
    return { units, reports: reports.map(report => buildReport(report, { from, to, activity, vocabularyId })) };
}

function buildReport(data, filters) {
    const { activity } = filters;
    const { work, summary } = buildStudentInsight({ assignments: data.assignments, activity }, Date.parse(data.asOf));
    const assignments = work.flatMap(assignment => {
        const activities = assignment.activities.filter(item => item.required).map(({ type, status, progress }) => ({
            type, status,
            completedAt: isCompletedProgressStatus(status) ? progress?.completedAt ?? null : null,
            accuracy: progress?.accuracy ?? null,
            metricLabel: progress?.metricLabel ?? null
        }));
        if (assignment.readingRequired) {
            const response = assignment.response;
            const submittedAt = response?.submitted_at ?? null;
            const completedAt = assignment.readingStatus === 'Completed' && response?.evaluation?.needsTeacherReview === false
                ? submittedAt : null;
            activities.push({ type: 'reading-check', status: assignment.readingStatus, submittedAt, completedAt, accuracy: null, metricLabel: null });
        }
        if (assignment.known && !activities.length) return [];
        return [{
            id: assignment.id, title: assignment.title, vocabularyId: assignment.vocabularyId,
            releaseAt: assignment.releaseAt, requirementsKnown: assignment.known, activities
        }];
    });
    return {
        class: data.class, student: data.student, asOf: data.asOf,
        filters, vocabularyName: data.vocabularyName, summary, assignments
    };
}
