import { validProgressRange, progressActivities } from '../teacherClassProgressModel.js';

export function readClassProgressReportFilters(params) {
    const filters = {
        classId: params.get('class') || '',
        from: params.get('from') || '',
        to: params.get('to') || '',
        activity: params.get('activity'),
        vocabularyId: params.get('unit')
    };
    const uniqueParams = ['class', 'from', 'to', 'activity', 'unit'].every(key => params.getAll(key).length <= 1);
    return uniqueParams && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(filters.classId)
        && validProgressRange(filters)
        && (filters.activity === null || progressActivities.some(([id]) => id === filters.activity))
        && (filters.vocabularyId === null || filters.vocabularyId.trim())
        && !(filters.activity === 'reading-check' && filters.vocabularyId)
        ? filters : null;
}

export function classProgressReportHash(filters) {
    if (!filters) return '#/progress-report';
    const params = new URLSearchParams({ class: filters.classId, from: filters.from, to: filters.to });
    if (filters.activity) params.set('activity', filters.activity);
    if (filters.vocabularyId) params.set('unit', filters.vocabularyId);
    return '#/progress-report?' + params;
}
