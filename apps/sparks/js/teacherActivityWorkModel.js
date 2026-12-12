export function verifiedActivityComplete(progress) {
    return progress?.verified === true && (progress.is_complete === true || Number(progress.score) >= 100);
}

export function activityWorkProgress(row, status) {
    if (status === 'complete') return 100;
    if (status === 'not-started') return 0;
    const evidence = row?.evidence;
    const answered = ['quiz', 'synonym-antonym', 'synonymAntonym'].includes(row?.activity);
    const count = evidence?.[answered ? 'answeredCount' : 'correctCount'];
    const total = evidence?.totalCount;
    if (Number.isFinite(count) && count >= 0 && Number.isFinite(total) && total > 0 && count <= total) {
        return Math.round(count / total * 100);
    }
    const progressScores = ['flashcards', 'matching', 'fill-in-blank', 'fillInBlank', 'hangman', 'wordle', 'scramble', 'crossword', 'word-search', 'wordSearch', 'speed-match', 'speedMatch', 'illustration'];
    if (progressScores.includes(row?.activity) && row.score !== '' && row.score !== null
        && Number.isFinite(Number(row.score)) && Number(row.score) >= 0 && Number(row.score) <= 100) return Math.round(Number(row.score));
    return null;
}

/** @param {{ settings?: any, rows?: any[], completions?: any[] | null, replacementCredits?: any[] }} options */
export function studentActivityWork({ settings, rows = [], completions = null, replacementCredits = [] }) {
    const known = Array.isArray(settings?.requiredActivities);
    const required = new Set(known ? settings.requiredActivities : []);
    const recorded = new Map();
    for (const row of rows) {
        if (!row.activity) continue;
        const previous = recorded.get(row.activity);
        if (!previous || String(row.updatedAt || '') > String(previous.updatedAt || '')) recorded.set(row.activity, row);
    }
    const completed = new Set((completions || []).map(item => typeof item === 'string' ? item : item.activity_type));
    const optional = Array.isArray(settings?.additionalActivities) ? settings.additionalActivities : [];
    return [...new Set([...required, ...optional, ...recorded.keys()])].map(activity => {
        const row = recorded.get(activity);
        const verified = Array.isArray(completions) ? completed.has(activity) : null;
        const status = verified ? 'complete' : row ? 'in-progress' : 'not-started';
        const credit = replacementCredits.find(item => item.activityType === activity) || null;
        return { activity, required: required.has(activity), row, status, verified, credit,
            satisfied: Boolean(verified || credit), progress: activityWorkProgress(row, status) };
    });
}
