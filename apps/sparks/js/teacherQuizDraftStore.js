import { validateQuizBuilderDraft } from './quizMakerStateValidation.js';

export const QUIZ_DRAFTS_KEY = 'teacher_quiz_builder_drafts';
export const ACTIVE_QUIZ_DRAFT_KEY = 'teacher_quiz_builder_active_draft';

export function readOwnedQuizDrafts(storage, getOwnedStorageKey) {
    let records = [];
    try {
        const stored = JSON.parse(storage.getItem(getOwnedStorageKey(QUIZ_DRAFTS_KEY)) || '[]');
        records = (Array.isArray(stored) ? stored : []).map(validateQuizBuilderDraft).filter(Boolean);
        const legacy = validateQuizBuilderDraft(JSON.parse(storage.getItem(getOwnedStorageKey(ACTIVE_QUIZ_DRAFT_KEY)) || 'null'));
        if (legacy && !records.some(record => record.quizId === legacy.quizId && record.vocabKey === legacy.vocabKey)) {
            records.push({ ...legacy, quizId: legacy.quizId || `legacy-${legacy.vocabKey || legacy.vocabSet.id}` });
        }
    } catch {
        return records;
    }
    return records.filter(record => typeof record.quizId === 'string' && record.quizId)
        .sort((first, second) => (second.updatedAt || 0) - (first.updatedAt || 0));
}

export function saveOwnedQuizDraft(storage, getOwnedStorageKey, draft, { active = true } = {}) {
    const records = readOwnedQuizDrafts(storage, getOwnedStorageKey).filter(record => record.quizId !== draft.quizId);
    records.unshift(draft);
    storage.setItem(getOwnedStorageKey(QUIZ_DRAFTS_KEY), JSON.stringify(records));
    if (active) storage.setItem(getOwnedStorageKey(ACTIVE_QUIZ_DRAFT_KEY), JSON.stringify(draft));
}

export function makeQuizVersion(draft, records, quizId) {
    const rootQuizId = draft.rootQuizId || draft.quizId;
    const family = records.filter(record => (record.rootQuizId || record.quizId) === rootQuizId);
    let number = family.length + 1;
    const names = new Set(family.map(record => record.versionName || 'Version A'));
    const name = value => `Version ${value <= 26 ? String.fromCharCode(64 + value) : value}`;
    while (names.has(name(number))) number++;
    const copy = JSON.parse(JSON.stringify(draft));
    delete copy.cloudRevision;
    delete copy.pendingSync;
    return { ...copy, quizId, rootQuizId, versionName: name(number), updatedAt: Date.now(),
        state: { ...copy.state, meta: { ...copy.state.meta,
            title: `${String(copy.state.meta?.title || 'Quiz').replace(/ · Version (?:[A-Z]|\d+)$/, '')} · ${name(number)}` } } };
}
