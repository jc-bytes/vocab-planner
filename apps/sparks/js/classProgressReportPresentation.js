import { progressActivities } from './teacherClassProgressModel.js';

export function reportActivityLabel(activity) {
    return progressActivities.find(([id]) => id === activity)?.[1] || activity || 'All activities';
}

export function reportScopeEntries({ className, from, to, activity, vocabularyName }) {
    return [
        ['Class', className],
        ['Available dates', from === to ? from : `${from} to ${to}`],
        ['Activity', reportActivityLabel(activity)],
        ['Vocabulary unit', vocabularyName]
    ];
}

export function reportScope(report) {
    return {
        className: report.class.name,
        ...report.filters,
        vocabularyName: report.vocabularyName || (report.filters.vocabularyId ? 'Selected unit' : 'All units')
    };
}

export function reportCompletionSummary({ completed, required }) {
    return `${completed} of ${required} known required activities completed.`;
}

export function reportDateFormatter(timeZone) {
    return new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeZone });
}

export function reportRunningAccuracy({ metricLabel, accuracy }) {
    return metricLabel && accuracy != null ? `Running ${metricLabel.toLowerCase()} ${accuracy}%` : '';
}

export function reportActivityDetails(activity, date) {
    const details = [reportActivityLabel(activity.type), activity.status];
    if (activity.completedAt) {
        const dateLabel = activity.status === 'Replacement credit' ? 'Original completion' : 'Completed';
        details.push(`${dateLabel} ${date.format(new Date(activity.completedAt))}`);
    }
    else if (activity.submittedAt) details.push(`Submitted ${date.format(new Date(activity.submittedAt))}`);
    const accuracy = reportRunningAccuracy(activity);
    if (accuracy) details.push(accuracy);
    return details;
}
