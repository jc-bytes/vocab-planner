export const ACTIVITY_DEFINITIONS = Object.freeze([
    Object.freeze({ id: 'illustration', settingKey: 'illustration', metricIds: Object.freeze(['illustration']), label: 'Word Hunt' }),
    Object.freeze({ id: 'matching', settingKey: 'matching', metricIds: Object.freeze(['matching']), label: 'Matching' }),
    Object.freeze({ id: 'flashcards', settingKey: 'flashcards', metricIds: Object.freeze(['flashcards']), label: 'Flashcards' }),
    Object.freeze({ id: 'quiz', settingKey: 'quiz', metricIds: Object.freeze(['quiz']), label: 'Quiz' }),
    Object.freeze({ id: 'synonym-antonym', settingKey: 'synonymAntonym', metricIds: Object.freeze(['synonym-antonym', 'synonymAntonym']), label: 'Synonym & Antonym' }),
    Object.freeze({ id: 'word-search', settingKey: 'wordSearch', metricIds: Object.freeze(['word-search', 'wordSearch']), label: 'Word Search' }),
    Object.freeze({ id: 'crossword', settingKey: 'crossword', metricIds: Object.freeze(['crossword']), label: 'Crossword' }),
    Object.freeze({ id: 'hangman', settingKey: 'hangman', metricIds: Object.freeze(['hangman']), label: 'Hangman' }),
    Object.freeze({ id: 'scramble', settingKey: 'scramble', metricIds: Object.freeze(['scramble']), label: 'Word Scramble' }),
    Object.freeze({ id: 'wordle', settingKey: 'wordle', metricIds: Object.freeze(['wordle']), label: 'Vocabulary Wordle' }),
    Object.freeze({ id: 'speed-match', settingKey: 'speedMatch', metricIds: Object.freeze(['speed-match', 'speedMatch']), label: 'Speed Match' }),
    Object.freeze({ id: 'fill-in-blank', settingKey: 'fillInBlank', metricIds: Object.freeze(['fill-in-blank', 'fillInBlank']), label: 'Fill in Blank' })
]);

export const ACTIVITY_LABELS = Object.freeze(Object.fromEntries(
    ACTIVITY_DEFINITIONS.flatMap(({ metricIds, label }) => metricIds.map(metricId => [metricId, label]))
));

export function getActivityLabel(activityType, fallback = 'Activity') {
    return ACTIVITY_LABELS[activityType] || String(activityType || fallback);
}
