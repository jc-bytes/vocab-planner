import assert from 'node:assert/strict';
import test from 'node:test';
import { installQuizMakerQuestionMethods } from '../js/quizMakerQuestionMethods.js';
import { installQuizMakerCoreMethods } from '../js/quizMakerCoreMethods.js';
import { clampQuizSections, getQuizSectionCapacity, getQuizWords } from '../js/quizMakerCapacity.js';

class QuizCapacityHarness {}
installQuizMakerQuestionMethods(QuizCapacityHarness);
installQuizMakerCoreMethods(QuizCapacityHarness);

const words = ['Length', 'Width', 'Height', 'Dimension', 'Model'].map(word => ({ word, definition: `Definition of ${word}` }));
const makeQuiz = (source = words) => Object.assign(new QuizCapacityHarness(), { vocabSet: { words: source }, questions: [] });

test('five vocabulary words cannot generate 35 repeated multiple-choice questions', () => {
    const questions = makeQuiz().generateQuestions('mc', 35);
    assert.equal(questions.length, 5);
    assert.equal(new Set(questions.map(question => question.prompt)).size, 5);
});

test('synonym questions require actual synonyms or antonyms', () => {
    assert.deepEqual(makeQuiz().generateQuestions('synonym', 5), []);
});

test('duplicate sections share their question budget and cannot repeat the same source word', () => {
    const quiz = makeQuiz();
    const sections = [{ id: 'one', type: 'mc', count: 3 }, { id: 'two', type: 'mc', count: 35 }];
    assert.equal(clampQuizSections(quiz.vocabSet, sections), true);
    assert.deepEqual(sections.map(section => section.count), [3, 2]);
    assert.equal(getQuizSectionCapacity(quiz.vocabSet, sections[0], sections), 3);
    sections.forEach(section => quiz.addQuestions(section.type, section.count, 1, section));
    assert.equal(quiz.questions.length, 5);
    assert.equal(new Set(quiz.questions.map(question => question.prompt)).size, 5);
    quiz.addQuestions('mc', 35);
    assert.equal(quiz.questions.length, 5);
});

test('changing a section preserves the allocation of other sections', () => {
    const sections = [{ id: 'one', type: 'short', count: 35 }, { id: 'two', type: 'short', count: 2 }];
    clampQuizSections({ words }, sections, 'one');
    assert.deepEqual(sections.map(section => section.count), [3, 2]);
});

test('each question type has its own budget and duplicate or incomplete vocabulary adds no capacity', () => {
    const source = [...words, { word: ' length ', definition: 'Duplicate' }, { word: 'Empty', definition: '' }];
    assert.equal(getQuizWords({ words: source }, 'mc').length, 5);
    const sections = [{ id: 'mc', type: 'mc', count: 99 }, { id: 'tf', type: 'tf', count: 99 }, { id: 'short', type: 'short', count: 99 }];
    clampQuizSections({ words: source }, sections);
    assert.deepEqual(sections.map(section => section.count), [5, 5, 5]);
    for (const type of ['mc', 'tf', 'short']) {
        const questions = makeQuiz(source).generateQuestions(type, 99);
        assert.equal(questions.length, 5);
        assert.equal(new Set(questions.map(question => question.prompt)).size, 5);
    }
});

test('select-all choices fit the vocabulary and correct combinations do not repeat', () => {
    const quiz = makeQuiz(words.slice(0, 3));
    const sections = [{ id: 'sata', type: 'sata', count: 99, choices: 8, correct: 5 }];
    clampQuizSections(quiz.vocabSet, sections);
    assert.deepEqual(sections[0], { id: 'sata', type: 'sata', count: 3, choices: 3, correct: 2 });
    const questions = quiz.generateQuestions('sata', 99, 1, sections[0]);
    assert.equal(questions.length, 3);
    assert.ok(questions.every(question => question.options.length === 3 && question.answer.length === 2));
    assert.equal(new Set(questions.map(question => [...question.answer].sort().join('|'))).size, 3);
    assert.deepEqual(makeQuiz(words.slice(0, 2)).generateQuestions('sata', 1), []);
});

test('synonym questions ask about the word and use its recorded relation as the answer', () => {
    const quiz = makeQuiz([{ word: 'Large', definition: 'Of great size', synonyms: ['Big'], antonyms: 'Small' }, ...words]);
    const questions = quiz.generateQuestions('synonym', 99);
    assert.equal(questions.length, 1);
    assert.match(questions[0].prompt, /of "Large"/);
    assert.ok(['Big', 'Small'].includes(questions[0].answer));
    assert.ok(questions[0].options.includes(questions[0].answer));
    assert.ok(!questions[0].options.includes(questions[0].answer === 'Big' ? 'Small' : 'Big'));
});

test('empty and single-word sets do not invent distractors or false statements', () => {
    for (const type of ['mc', 'tf', 'short', 'synonym', 'matching', 'sata', 'wordsearch', 'crossword']) {
        assert.deepEqual(makeQuiz([]).generateQuestions(type, 35), []);
    }
    assert.deepEqual(makeQuiz(words.slice(0, 1)).generateQuestions('mc', 35), []);
    const questions = makeQuiz(words.slice(0, 1)).generateQuestions('tf', 35);
    assert.equal(questions.length, 1);
    assert.equal(questions[0].answer, 'True');
});

test('puzzle limits respect the existing grids and exclude words that cannot fit', () => {
    const source = Array.from({ length: 20 }, (_, index) => ({ word: `Term${String.fromCharCode(65 + index)}`, definition: `Definition ${index}` }));
    source.push({ word: 'A word with spaces', definition: 'Not a grid word' }, { word: 'Abcdefghijklmnop', definition: 'Too long' });
    assert.equal(getQuizSectionCapacity({ words: source }, { type: 'wordsearch' }), 15);
    assert.equal(getQuizSectionCapacity({ words: source }, { type: 'crossword' }), 8);
    assert.equal(makeQuiz().generateQuestions('matching', 35)[0].pairs.length, 5);
});

test('restoring an over-limit draft regenerates a bounded quiz instead of keeping duplicates', () => {
    const quiz = makeQuiz();
    quiz.quizSections = [{ id: 'one', type: 'mc', count: 35, points: 1 }];
    quiz.questions = Array.from({ length: 35 }, () => ({ type: 'mc', prompt: 'Repeated' }));
    quiz.renderEditor = () => {};
    quiz.attachGlobalListeners = () => {};
    quiz.notifyStateChange = () => {};
    quiz.syncSectionsFromInputs = () => clampQuizSections(quiz.vocabSet, quiz.quizSections);
    globalThis.window = { clearTimeout() {} };
    quiz.init({ shouldGenerate: false });
    assert.equal(quiz.quizSections[0].count, 5);
    assert.equal(quiz.questions.length, 5);
    assert.equal(new Set(quiz.questions.map(question => question.prompt)).size, 5);
});
