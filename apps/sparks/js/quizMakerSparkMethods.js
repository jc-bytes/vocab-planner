import { $, escapeHtml } from './main.js';
import { getSparkQuestionsForGrade, SPARK_QUESTION_TYPES } from './sparkCheckModel.js';
import { createUniqueId } from './randomUtils.js';

export function getQuizSparkChoices(sparks, grade, subject) {
    return sparks.filter(spark => (!subject || spark.subjectSlug === subject)
        && (spark.targetGrades || ['6', '7', '8', '9']).includes(grade))
        .flatMap(spark => getSparkQuestionsForGrade(spark, grade).filter(question =>
            question.type !== SPARK_QUESTION_TYPES.MULTIPLE_CHOICE || question.options.length >= 2)
            .map(question => ({ spark, question, grade, key: JSON.stringify([spark.id, grade, question.id]) })));
}

export function makeQuizSparkQuestion(choice, points, includeReading) {
    const { spark, question, grade } = choice;
    const multipleChoice = question.type === SPARK_QUESTION_TYPES.MULTIPLE_CHOICE;
    return { id: createUniqueId('quiz-question-'), type: multipleChoice ? 'mc' : 'short',
        sourceType: 'spark', sourceWords: [], sectionId: `spark:${spark.id}:${grade}`, points,
        sparkSource: { id: spark.id, grade, questionId: question.id, title: spark.title, key: choice.key },
        sparkReading: includeReading ? [spark.sparkText, spark.whyItMatters].filter(Boolean).join('\n\n') : '',
        prompt: question.prompt, ...(multipleChoice ? { options: [...question.options], answer: question.options[question.correctOption] } : {}) };
}

class QuizMakerSparkMethods {
    /** @this {any} */
    attachSparkControls() {
        const grade = $('#quiz-spark-grade');
        if (!grade) return;
        grade.value = String(this.vocabSet.grades?.[0] || this.meta.grade || '6').match(/[6-9]/)?.[0] || '6';
        grade.onchange = () => this.renderSparkChoices();
        $('#quiz-spark-add').onclick = () => this.addSelectedSparkQuestions();
        $('#quiz-spark-retry').onclick = () => { this.sparkChoicesLoaded = false; void this.loadSparkChoices(); };
    }

    /** @this {any} */
    async loadSparkChoices() {
        if (this.disposed || this.sparkChoicesLoading) return;
        if (this.sparkChoicesLoaded) { this.renderSparkChoices(); return; }
        this.sparkChoicesLoading = true;
        $('#quiz-spark-status').textContent = 'Loading Sparks…';
        $('#quiz-spark-retry').hidden = true;
        try {
            const sparks = await this.loadSparks?.();
            if (this.disposed) return;
            this.quizSparks = sparks || [];
            this.sparkChoicesLoaded = true;
            this.renderSparkChoices();
        } catch {
            if (this.disposed) return;
            $('#quiz-spark-status').textContent = 'Could not load Sparks. Your quiz is unchanged.';
            $('#quiz-spark-retry').hidden = false;
        } finally {
            this.sparkChoicesLoading = false;
        }
    }

    /** @this {any} */
    renderSparkChoices() {
        const list = $('#quiz-spark-list');
        if (!list || this.disposed) return;
        const grade = $('#quiz-spark-grade').value;
        const used = new Set(this.questions.filter(question => question.sourceType === 'spark').map(question => question.sparkSource?.key));
        this.quizSparkChoices = getQuizSparkChoices(this.quizSparks || [], grade, this.vocabSet.subjectSlug);
        let previousSpark;
        list.innerHTML = this.quizSparkChoices.map((choice, index) => {
            const heading = previousSpark !== choice.spark.id ? `<h4>${escapeHtml(choice.spark.title)}</h4>` : '';
            previousSpark = choice.spark.id;
            return `${heading}<label class="quiz-spark-choice"><input type="checkbox" data-spark-choice="${index}" ${used.has(choice.key) ? 'disabled' : ''}>
                <span>${escapeHtml(choice.question.prompt)}${used.has(choice.key) ? ' · Already added' : ''}</span></label>`;
        }).join('');
        $('#quiz-spark-status').textContent = this.quizSparkChoices.length ? 'Select the questions to add. Existing quiz questions stay unchanged.' : `No questions available for Grade ${grade} in this subject.`;
        const update = () => { $('#quiz-spark-add').disabled = !list.querySelector('input:checked'); };
        list.onchange = update;
        update();
    }

    /** @this {any} */
    addSelectedSparkQuestions() {
        if (this.disposed) return;
        this.flushSectionUpdates();
        const selected = [...document.querySelectorAll('#quiz-spark-list input:checked:not(:disabled)')]
            .map(input => this.quizSparkChoices[Number(/** @type {HTMLElement} */ (input).dataset.sparkChoice)]).filter(Boolean);
        const used = new Set(this.questions.map(question => question.sparkSource?.key));
        const includeReading = $('#quiz-spark-reading').checked;
        const points = Math.max(0, Number($('#quiz-spark-points').value) || 0);
        this.questions.push(...selected.filter(choice => !used.has(choice.key))
            .map(choice => makeQuizSparkQuestion(choice, points, includeReading)));
        this.renderEditor();
        this.renderSparkChoices();
        $('#quiz-spark-status').textContent = `${selected.length} question${selected.length === 1 ? '' : 's'} added to this quiz.`;
    }
}

export function installQuizMakerSparkMethods(Target) {
    for (const name of Object.getOwnPropertyNames(QuizMakerSparkMethods.prototype)) {
        if (name !== 'constructor') Object.defineProperty(Target.prototype, name, Object.getOwnPropertyDescriptor(QuizMakerSparkMethods.prototype, name));
    }
}
