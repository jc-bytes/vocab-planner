import assert from 'node:assert/strict';
import test from 'node:test';
import { installQuizMakerCoreMethods } from '../js/quizMakerCoreMethods.js';
import { installQuizMakerQuestionMethods } from '../js/quizMakerQuestionMethods.js';
import { installQuizMakerWordExportMethods } from '../js/quizMakerWordExportMethods.js';

class QuizSectionUpdateHarness {}
installQuizMakerCoreMethods(QuizSectionUpdateHarness);
installQuizMakerQuestionMethods(QuizSectionUpdateHarness);
installQuizMakerWordExportMethods(QuizSectionUpdateHarness);

globalThis.document = { querySelectorAll: () => [], querySelector: () => null };
globalThis.window = { setTimeout: () => 1, clearTimeout() {} };

function makeQuiz() {
    const quiz = Object.assign(new QuizSectionUpdateHarness(), {
        vocabSet: { words: ['Length', 'Width', 'Height', 'Dimension', 'Model'].map(word => ({ word, definition: `Definition of ${word}` })) },
        quizSections: [{ id: 'mc', type: 'mc', count: 2, points: 1 }, { id: 'tf', type: 'tf', count: 3, points: 2 }],
        questions: [], syncSectionsFromInputs() {}, renderEditor() {},
    });
    quiz.generateQuizFromSections();
    return quiz;
}

test('question regeneration changes only its target and prefers an unused source word', () => {
    const quiz = makeQuiz();
    const before = structuredClone(quiz.questions);
    const target = before[0];
    quiz.regenerateQuizQuestion(target.id);
    assert.equal(quiz.questions[0].id, target.id);
    assert.equal(quiz.questions[0].sectionId, target.sectionId);
    assert.equal(quiz.questions[0].points, target.points);
    assert.notDeepEqual(quiz.questions[0].sourceWords, target.sourceWords);
    assert.deepEqual(quiz.questions.slice(1), before.slice(1));
    assert.equal(new Set(quiz.questions.filter(question => question.type === 'mc').flatMap(question => question.sourceWords)).size, 2);
});

test('question regeneration at full capacity preserves the source budget and other questions', () => {
    const quiz = makeQuiz();
    quiz.quizSections[0].count = 5;
    quiz.scheduleAutoGenerate('mc', 'count');
    quiz.flushSectionUpdates();
    const before = structuredClone(quiz.questions);
    quiz.regenerateQuizQuestion(before[0].id);
    assert.deepEqual(quiz.questions[0].sourceWords, before[0].sourceWords);
    assert.deepEqual(quiz.questions.slice(1), before.slice(1));
    assert.equal(quiz.questions.length, before.length);
});

test('question regeneration flushes pending points and ignores removed targets', () => {
    const quiz = makeQuiz();
    const target = quiz.questions[0].id;
    quiz.quizSections[0].points = 4;
    quiz.scheduleAutoGenerate('mc', 'points');
    quiz.regenerateQuizQuestion(target);
    assert.equal(quiz.questions[0].points, 4);
    const before = structuredClone(quiz.questions);
    quiz.regenerateQuizQuestion('removed');
    assert.deepEqual(quiz.questions, before);
    quiz.disposed = true;
    quiz.regenerateQuizQuestion(target);
    assert.deepEqual(quiz.questions, before);
});

test('matching and puzzle regeneration replace only the selected bundled exercise', () => {
    for (const type of ['matching', 'crossword', 'wordsearch']) {
        const quiz = makeQuiz();
        quiz.quizSections.push({ id: type, type, count: 3, points: 2 });
        quiz.scheduleAutoGenerate(type, 'count');
        quiz.flushSectionUpdates();
        const before = structuredClone(quiz.questions);
        const target = before.at(-1);
        quiz.regenerateQuizQuestion(target.id);
        assert.deepEqual(quiz.questions.slice(0, -1), before.slice(0, -1));
        assert.equal(quiz.questions.at(-1).id, target.id);
        assert.equal(quiz.questions.at(-1).sectionId, type);
        assert.equal(quiz.questions.at(-1).points, target.points);
        assert.equal(quiz.questions.at(-1).sourceWords.length, quiz.quizSections.at(-1).count);
    }
});

test('increasing a section adds questions without changing existing questions or other sections', () => {
    const quiz = makeQuiz();
    const before = structuredClone(quiz.questions);
    quiz.quizSections[0].count = 4;
    quiz.scheduleAutoGenerate('mc', 'count');
    quiz.flushSectionUpdates();
    assert.deepEqual(quiz.questions.filter(question => question.sectionId === 'tf'), before.filter(question => question.sectionId === 'tf'));
    assert.deepEqual(quiz.questions.filter(question => question.sectionId === 'mc').slice(0, 2), before.filter(question => question.sectionId === 'mc'));
    assert.equal(new Set(quiz.questions.filter(question => question.sectionId === 'mc').map(question => question.prompt)).size, 4);
});

test('points changes preserve question identities, content, answers and order', () => {
    const quiz = makeQuiz();
    const before = structuredClone(quiz.questions);
    quiz.quizSections[0].points = 0;
    quiz.scheduleAutoGenerate('mc', 'points');
    quiz.flushSectionUpdates();
    assert.deepEqual(quiz.questions, before.map(question => question.sectionId === 'mc' ? { ...question, points: 0 } : question));
});

test('decreasing a section removes only its excess questions', () => {
    const quiz = makeQuiz();
    const before = structuredClone(quiz.questions);
    quiz.quizSections[0].count = 1;
    quiz.scheduleAutoGenerate('mc', 'count');
    quiz.flushSectionUpdates();
    assert.deepEqual(quiz.questions, [before[0], ...before.filter(question => question.sectionId === 'tf')]);
});

test('rapid changes to different sections are both applied without a global regeneration', () => {
    const quiz = makeQuiz();
    const before = structuredClone(quiz.questions);
    quiz.generateQuizFromSections = () => { throw new Error('Must not regenerate the whole quiz'); };
    quiz.quizSections[0].count = 3;
    quiz.quizSections[1].points = 7;
    quiz.scheduleAutoGenerate('mc', 'count');
    quiz.scheduleAutoGenerate('tf', 'points');
    quiz.flushSectionUpdates();
    assert.deepEqual(quiz.questions.filter(question => question.sectionId === 'tf'), before.filter(question => question.sectionId === 'tf').map(question => ({ ...question, points: 7 })));
    assert.equal(quiz.questions.filter(question => question.sectionId === 'mc').length, 3);
    assert.equal(quiz.autoGenerateTimer, null);
});

test('matching size changes rebuild only matching, while matching points preserve its pairs', () => {
    const quiz = makeQuiz();
    const before = structuredClone(quiz.questions);
    quiz.quizSections.push({ id: 'matching', type: 'matching', count: 3, points: 2 });
    quiz.scheduleAutoGenerate('matching', 'count');
    quiz.flushSectionUpdates();
    const matching = structuredClone(quiz.questions.find(question => question.sectionId === 'matching'));
    assert.equal(matching.pairs.length, 3);
    assert.deepEqual(quiz.questions.filter(question => question.sectionId !== 'matching'), before);
    quiz.quizSections[2].points = 4;
    quiz.scheduleAutoGenerate('matching', 'points');
    quiz.flushSectionUpdates();
    assert.deepEqual(quiz.questions.find(question => question.sectionId === 'matching'), { ...matching, points: 12 });
    quiz.quizSections[2].count = 4;
    quiz.scheduleAutoGenerate('matching', 'count');
    quiz.flushSectionUpdates();
    assert.equal(quiz.questions.find(question => question.sectionId === 'matching').pairs.length, 4);
    assert.deepEqual(quiz.questions.filter(question => question.sectionId !== 'matching'), before);
});

test('select-all answer settings only regenerate their own section', () => {
    const quiz = makeQuiz();
    const before = structuredClone(quiz.questions);
    quiz.quizSections.push({ id: 'sata', type: 'sata', count: 2, points: 2, choices: 3, correct: 2 });
    quiz.scheduleAutoGenerate('sata', 'choices');
    quiz.flushSectionUpdates();
    quiz.quizSections[2].choices = 4;
    quiz.scheduleAutoGenerate('sata', 'choices');
    quiz.flushSectionUpdates();
    assert.ok(quiz.questions.filter(question => question.sectionId === 'sata').every(question => question.options.length === 4));
    assert.deepEqual(quiz.questions.filter(question => question.sectionId !== 'sata'), before);
});

test('pending reductions release source words before pending increases in another section', () => {
    const quiz = makeQuiz();
    quiz.quizSections = [{ id: 'mc', type: 'mc', count: 2, points: 1 }, { id: 'more', type: 'mc', count: 3, points: 1 }];
    quiz.generateQuizFromSections();
    quiz.scheduleAutoGenerate('mc', 'count');
    quiz.quizSections[1].count = 1;
    quiz.scheduleAutoGenerate('more', 'count');
    quiz.quizSections[0].count = 4;
    quiz.scheduleAutoGenerate('mc', 'count');
    quiz.flushSectionUpdates();
    assert.equal(quiz.questions.filter(question => question.sectionId === 'mc').length, 4);
    assert.equal(quiz.questions.filter(question => question.sectionId === 'more').length, 1);
    assert.equal(new Set(quiz.questions.map(question => question.prompt)).size, 5);
});

test('older drafts can gain questions without repeating their existing answers', () => {
    const quiz = makeQuiz();
    quiz.questions.forEach(question => { delete question.sourceType; delete question.sourceWords; delete question.sectionId; });
    quiz.assignQuestionSections();
    const before = structuredClone(quiz.questions);
    quiz.quizSections[0].count = 5;
    quiz.scheduleAutoGenerate('mc', 'count');
    quiz.flushSectionUpdates();
    assert.equal(new Set(quiz.questions.filter(question => question.type === 'mc').map(question => question.prompt)).size, 5);
    assert.deepEqual(quiz.questions.filter(question => question.sectionId === 'tf'), before.filter(question => question.sectionId === 'tf'));
});

test('repairing an oversized saved section leaves other saved sections untouched', () => {
    const quiz = makeQuiz();
    const other = structuredClone(quiz.questions.filter(question => question.sectionId === 'tf'));
    quiz.quizSections[0].count = 35;
    quiz.attachGlobalListeners = () => {};
    quiz.notifyStateChange = () => {};
    quiz.init({ shouldGenerate: false });
    assert.equal(quiz.questions.filter(question => question.sectionId === 'mc').length, 5);
    assert.deepEqual(quiz.questions.filter(question => question.sectionId === 'tf'), other);
});

test('Word export applies queued edits without regenerating any question content', async () => {
    const quiz = makeQuiz();
    const before = structuredClone(quiz.questions);
    quiz.quizSections[0].points = 6;
    quiz.scheduleAutoGenerate('mc', 'points');
    quiz.meta = { title: 'Section edit export' };
    quiz.updateTotalPoints = () => {};
    quiz.loadDocxLogo = async () => null;
    let exported;
    quiz.buildWordDocumentBlob = async () => { exported = structuredClone(quiz.questions); return {}; };
    quiz.downloadBlob = () => {};
    quiz.generateQuizFromSections = () => { throw new Error('Export must not regenerate the quiz'); };
    assert.equal(await quiz.exportAsWord(), true);
    assert.deepEqual(exported, before.map(question => question.sectionId === 'mc' ? { ...question, points: 6 } : question));
    assert.equal(quiz.pendingSectionUpdates.size, 0);
});

test('regenerating one section replaces only its questions and keeps its count and points', () => {
    const quiz = makeQuiz();
    const before = structuredClone(quiz.questions);
    const settings = structuredClone(quiz.quizSections);
    quiz.regenerateQuizSection('mc');
    assert.deepEqual(quiz.questions.filter(question => question.sectionId !== 'mc'), before.filter(question => question.sectionId !== 'mc'));
    const oldIds = new Set(before.map(question => question.id));
    assert.ok(quiz.questions.filter(question => question.sectionId === 'mc').every(question => !oldIds.has(question.id)));
    assert.equal(quiz.questions.filter(question => question.sectionId === 'mc').length, 2);
    assert.deepEqual(quiz.quizSections, settings);
});

test('regenerating a section applies queued points edits elsewhere without regenerating that other section', () => {
    const quiz = makeQuiz();
    const before = structuredClone(quiz.questions);
    quiz.quizSections[1].points = 8;
    quiz.scheduleAutoGenerate('tf', 'points');
    quiz.regenerateQuizSection('mc');
    assert.deepEqual(quiz.questions.filter(question => question.sectionId === 'tf'), before.filter(question => question.sectionId === 'tf').map(question => ({ ...question, points: 8 })));
    assert.equal(quiz.pendingSectionUpdates.size, 0);
});

test('empty, unknown, and disposed sections cannot trigger regeneration', () => {
    const quiz = makeQuiz();
    const before = structuredClone(quiz.questions);
    quiz.quizSections.push({ id: 'empty', type: 'short', count: 0, points: 1 });
    quiz.regenerateQuizSection('empty');
    quiz.regenerateQuizSection('unknown');
    quiz.disposed = true;
    quiz.regenerateQuizSection('mc');
    assert.deepEqual(quiz.questions, before);
});
