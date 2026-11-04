import { teacherFeatureIds as ids } from './teacher-feature-fixture.mjs';

export const boardAssignmentId = index => `66666666-6666-4666-8666-${String(index + 1).padStart(12, '0')}`;
export const boardFixtureStudents = Array.from({ length: 26 }, (_, index) => ({
    studentId: index === 0 ? ids.student : `77777777-7777-4777-8777-${String(index).padStart(12, '0')}`,
    name: index === 0 ? 'Fixture Student' : `Student ${String(index).padStart(2, '0')}`, grade: '6', section: 'A', enrolled: true
}));
export const boardFixtureColumns = Array.from({ length: 6 }, (_, index) => ({
    id: boardAssignmentId(index), classId: ids.class, className: '6A', schoolYear: 2026,
    title: `Safety & networks ${index + 1}${index === 0 ? ' <img src=x onerror=alert(1)>' : ''}`,
    kind: index === 2 ? 'spark' : 'vocabulary', releaseAt: `2026-01-${String(12 - index).padStart(2, '0')}T12:00:00Z`, dueAt: '2026-01-20T12:00:00Z',
    content: index === 2 ? { checkMode: 'required' } : { activitySettings: { requiredActivities: ['matching', 'quiz'] } }
}));
export function boardFixtureFacts(studentId, assignmentId) {
    return { studentId, assignmentId, progress: studentId === ids.student ? [
        { activity_type: 'matching', verified: true, is_complete: true },
        { activity_type: 'quiz', verified: true, score: 100, is_complete: false }
    ] : [], feedback: [] };
}
