import assert from 'node:assert/strict';
import test from 'node:test';
import { ACTIVE_QUIZ_DRAFT_KEY, readOwnedQuizDrafts, saveOwnedQuizDraft } from '../js/teacherQuizDraftStore.js';

function fixture() {
    const records = new Map();
    return { records, storage: { getItem: key => records.get(key) || null, setItem: (key, value) => records.set(key, value) } };
}

const draft = (quizId, vocabKey = 'technology:one') => ({
    version: 1, quizId, vocabKey, updatedAt: 1,
    vocabSet: { id: vocabKey.split(':')[1], name: 'Vocabulary', words: [{ word: 'cell', definition: 'A table location' }] },
    state: { meta: { title: quizId }, questions: [], quizSections: [] }
});

test('quiz drafts keep multiple quizzes and vocabularies isolated by teacher and school', () => {
    const { storage } = fixture();
    const owner = key => `${key}:teacher-one:school-one`;
    saveOwnedQuizDraft(storage, owner, draft('first'));
    saveOwnedQuizDraft(storage, owner, draft('second'));
    saveOwnedQuizDraft(storage, owner, draft('other-vocab', 'technology:two'));
    saveOwnedQuizDraft(storage, owner, { ...draft('first'), updatedAt: 2, state: { questions: [{ prompt: 'Updated' }] } });
    const saved = readOwnedQuizDrafts(storage, owner);
    assert.equal(saved.length, 3);
    assert.equal(saved.filter(record => record.vocabKey === 'technology:one').length, 2);
    assert.equal(saved.find(record => record.quizId === 'first').state.questions[0].prompt, 'Updated');
    assert.deepEqual(readOwnedQuizDrafts(storage, key => `${key}:teacher-two:school-one`), []);
    assert.deepEqual(readOwnedQuizDrafts(storage, key => `${key}:teacher-one:school-two`), []);
});

test('legacy account-owned quiz drafts survive the first new quiz without changing their snapshot', () => {
    const { storage, records } = fixture();
    const owner = key => `${key}:owner`;
    const legacy = draft(undefined);
    records.set(owner(ACTIVE_QUIZ_DRAFT_KEY), JSON.stringify(legacy));
    const initial = readOwnedQuizDrafts(storage, owner);
    assert.equal(initial.length, 1);
    assert.match(initial[0].quizId, /^legacy-/);
    saveOwnedQuizDraft(storage, owner, draft('new'));
    const saved = readOwnedQuizDrafts(storage, owner);
    assert.equal(saved.length, 2);
    assert.deepEqual(saved.find(record => record.quizId.startsWith('legacy-')).vocabSet, legacy.vocabSet);
    assert.equal(readOwnedQuizDrafts(storage, owner).length, 2);
});
