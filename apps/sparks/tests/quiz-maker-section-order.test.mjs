import assert from 'node:assert/strict';
import test from 'node:test';
import { installQuizMakerCoreMethods } from '../js/quizMakerCoreMethods.js';

class QuizSectionOrderHarness {}
installQuizMakerCoreMethods(QuizSectionOrderHarness);
globalThis.window = { clearTimeout() {} };

function makeQuiz(sections, questions) {
    const quiz = Object.assign(new QuizSectionOrderHarness(), {
        quizSections: structuredClone(sections), questions: structuredClone(questions), autoGenerateTimer: null,
        syncSectionsFromInputs() {}, renderEditor() { this.renderCount = (this.renderCount || 0) + 1; }
    });
    globalThis.document = { querySelectorAll: () => [] };
    return quiz;
}

test('moving quiz sections immediately reorders existing content without generating new questions', () => {
    const questions = [{ id: 'first', type: 'mc', sectionId: 'mc', options: ['A', 'B'], answer: 'B' },
        { id: 'second', type: 'tf', sectionId: 'tf', answer: 'True' }];
    const quiz = makeQuiz([{ id: 'mc', type: 'mc', count: 1 }, { id: 'tf', type: 'tf', count: 1 }], questions);
    quiz.generateQuizFromSections = () => { throw new Error('Reordering must not regenerate'); };
    quiz.moveQuizSection('mc', 1);
    assert.deepEqual(quiz.quizSections.map(section => section.id), ['tf', 'mc']);
    assert.deepEqual(quiz.questions, [questions[1], questions[0]]);
    assert.equal(quiz.renderCount, 1);
});

test('older drafts without section ownership keep their questions when sections move', () => {
    const quiz = makeQuiz([{ id: 'first', type: 'mc', count: 1 }, { id: 'second', type: 'mc', count: 1 }, { id: 'match', type: 'matching', count: 3 }],
        [{ id: 'one', type: 'mc' }, { id: 'two', type: 'mc' }, { id: 'pairs', type: 'matching_section', pairs: [{ term: 'A', def: 'B' }] }]);
    quiz.moveQuizSection('first', 1);
    assert.deepEqual(quiz.questions.map(question => question.id), ['two', 'one', 'pairs']);
    assert.deepEqual(quiz.questions.map(question => question.sectionId), ['second', 'first', 'match']);
    assert.deepEqual(quiz.questions[2].pairs, [{ term: 'A', def: 'B' }]);
});

test('out-of-bounds quiz section moves leave the draft untouched', () => {
    const quiz = makeQuiz([{ id: 'only', type: 'mc', count: 1 }], [{ id: 'one', type: 'mc' }]);
    quiz.moveQuizSection('only', -1);
    quiz.moveQuizSection('missing', 1);
    assert.deepEqual(quiz.questions, [{ id: 'one', type: 'mc' }]);
    assert.equal(quiz.renderCount, undefined);
});
