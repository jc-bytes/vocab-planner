import assert from 'node:assert/strict';
import test from 'node:test';
import { Packer } from 'docx';
import JSZip from 'jszip';
import { installQuizMakerCoreMethods } from '../js/quizMakerCoreMethods.js';
import { installQuizMakerQuestionMethods } from '../js/quizMakerQuestionMethods.js';
import { buildQuizWordDocument } from '../js/quizMakerWordExportMethods.js';

globalThis.window = { addEventListener() {} };
globalThis.document = { readyState: 'loading', addEventListener() {}, getElementById: () => ({}), querySelectorAll: () => [], querySelector: () => null,
    createElement: () => ({ style: {} }) };
const { getQuizSparkChoices, makeQuizSparkQuestion } = await import('../js/quizMakerSparkMethods.js');
const { installQuizMakerRenderMethods } = await import('../js/quizMakerRenderMethods.js');

const spark = { id: 'spark-one', title: 'Measuring a model', subjectSlug: 'technology', targetGrades: ['6', '7'],
    sparkText: 'A model represents an object.', whyItMatters: 'Dimensions help us check its size.',
    gradeQuestions: { '6': [{ id: 'six', type: 'multiple_choice', prompt: 'What represents an object?', options: ['Model', 'Folder'], correctOption: 0 }],
        '7': [{ id: 'seven', type: 'short_text', prompt: 'Explain how scale changes dimensions.' }] } };

class QuizHarness {}
installQuizMakerCoreMethods(QuizHarness);
installQuizMakerQuestionMethods(QuizHarness);
installQuizMakerRenderMethods(QuizHarness);

test('Spark picker filters subject, targeted grade and grade-specific question sets', () => {
    const sparks = [spark, { ...spark, id: 'other-subject', subjectSlug: 'science' }, { ...spark, id: 'other-grade', targetGrades: ['9'] }];
    assert.equal(getQuizSparkChoices(sparks, '6', 'technology').length, 1);
    assert.equal(getQuizSparkChoices(sparks, '7', 'technology')[0].question.id, 'seven');
    assert.deepEqual(getQuizSparkChoices(sparks, '8', 'technology'), []);
    assert.deepEqual(getQuizSparkChoices([{ ...spark, gradeQuestions: { '6': spark.gradeQuestions['6'] }, questions: spark.gradeQuestions['6'] }], '7', 'technology'), []);
});

test('reading-only Sparks and unusable multiple-choice questions are not importable', () => {
    assert.deepEqual(getQuizSparkChoices([{ ...spark, checkMode: 'reading_only' }], '6', 'technology'), []);
    const invalid = { ...spark, gradeQuestions: { '6': [{ ...spark.gradeQuestions['6'][0], options: ['Only one'] }] } };
    assert.deepEqual(getQuizSparkChoices([invalid], '6', 'technology'), []);
});

test('imports are independent question and reading snapshots with correct answers and provenance', () => {
    const source = structuredClone(spark);
    const choice = getQuizSparkChoices([source], '6', 'technology')[0];
    const question = makeQuizSparkQuestion(choice, 3, true);
    assert.equal(question.type, 'mc');
    assert.equal(question.answer, 'Model');
    assert.equal(question.points, 3);
    assert.equal(question.sourceType, 'spark');
    assert.equal(question.sparkSource.grade, '6');
    assert.equal(question.sparkReading, `${spark.sparkText}\n\n${spark.whyItMatters}`);
    source.sparkText = 'Changed later';
    source.gradeQuestions['6'][0].options[0] = 'Changed later';
    assert.equal(question.options[0], 'Model');
    assert.ok(question.sparkReading.includes(spark.sparkText));
    assert.equal(makeQuizSparkQuestion(choice, 0, false).sparkReading, '');
});

test('Spark imports do not consume vocabulary capacity and survive section or whole-quiz regeneration', () => {
    globalThis.window = { clearTimeout() {}, setTimeout: () => 1 };
    globalThis.document = { querySelectorAll: () => [], querySelector: () => null };
    const imported = makeQuizSparkQuestion(getQuizSparkChoices([spark], '6', 'technology')[0], 2, true);
    const quiz = Object.assign(new QuizHarness(), { questions: [imported], quizSections: [{ id: 'mc', type: 'mc', count: 2, points: 1 }],
        vocabSet: { words: [{ word: 'Model', definition: 'Representation' }, { word: 'Length', definition: 'End to end' }] },
        syncSectionsFromInputs() {}, renderEditor() {} });
    quiz.generateQuizFromSections();
    assert.equal(quiz.questions.length, 3);
    assert.deepEqual(quiz.questions.find(question => question.sourceType === 'spark'), imported);
    quiz.regenerateQuizSection('mc');
    assert.deepEqual(quiz.questions.find(question => question.sourceType === 'spark'), imported);
    quiz.regenerateQuizQuestion(imported.id);
    assert.deepEqual(quiz.questions.find(question => question.sourceType === 'spark'), imported);
});

test('Word export includes a mixed Spark section and its reading once without teacher controls', async () => {
    const multiple = makeQuizSparkQuestion(getQuizSparkChoices([spark], '6', 'technology')[0], 2, true);
    const written = makeQuizSparkQuestion(getQuizSparkChoices([spark], '7', 'technology')[0], 3, true);
    written.sectionId = multiple.sectionId;
    written.sparkSource.grade = '6';
    const quiz = Object.assign(new QuizHarness(), { questions: [multiple, written], meta: {
        title: 'Spark quiz', schoolName: 'Fixture school', fontFamily: 'Arial', rubric: [] } });
    const sections = quiz.groupQuestionsByType();
    assert.equal(sections.length, 1);
    assert.equal(sections[0].reading, `${spark.sparkText}\n\n${spark.whyItMatters}`);
    const zip = await JSZip.loadAsync(await Packer.toBuffer(buildQuizWordDocument(quiz)));
    const xml = await zip.file('word/document.xml').async('string');
    assert.equal(xml.split(spark.sparkText).length - 1, 1);
    assert.ok(xml.includes(multiple.prompt));
    assert.ok(xml.includes(written.prompt));
    assert.ok(!xml.includes('Regenerate'));
});
