import { mountPreviewDocument } from './teacherPreviewDocument.js';
import { showStudentClassSparks } from './studentClassSparks.js';
import { evaluateSparkAnswers, getSparkQuestionsForGrade, hasSparkGradeQuestionSets } from '../sparkCheckModel.js';
import { getDefaultSchoolCalendar } from '../services/schoolCalendar.js';
import { refreshIcons } from '../main.js';

export async function mountTeacherSparkPreview(spark, grade) {
    await mountPreviewDocument(['student-sparks-view']);
    const id = spark.id || 'preview-spark';
    const grades = ['6', '7', '8', '9'];
    let selectedGrade = grades.includes(String(grade)) ? String(grade) : grades[0];
    const assignment = { id, kind: 'spark', title: spark.title, content: structuredClone(spark),
        release_at: new Date(Date.now() - 1000).toISOString(), withdrawn: false };
    const selectQuestions = () => {
        const questions = getSparkQuestionsForGrade(spark, selectedGrade);
        assignment.content = { ...structuredClone(spark), questions, question: questions[0]?.prompt || '' };
        if (hasSparkGradeQuestionSets(spark) && !questions.length) assignment.content.checkMode = 'reading_only';
    };
    selectQuestions();
    let saved, route = { view: 'sparks', sparkId: id };
    const selection = { selectedId: 'preview-class', classes: [{ id: 'preview-class', archived: false }] };
    const repository = {
        listAssignments: async () => [assignment], readAssignment: async () => assignment,
        listResponses: async () => saved ? [saved] : [],
        async saveResponse(_id, response, revision) {
            saved = { response, revision: revision + 1 }; return saved;
        },
        async checkSpark(_id, answers, revision) {
            const questions = assignment.content.questions;
            const automatic = questions.filter(question => question.type === 'multiple_choice');
            const result = evaluateSparkAnswers(automatic, answers);
            saved = { answers, revision: revision + 1, evaluation: {
                correct: result.correct, automaticTotal: automatic.length,
                needsTeacherReview: questions.some(question => question.type !== 'multiple_choice')
            } };
            return saved;
        }
    };
    const sm = {
        isTeacherUnitPreview: true, currentUser: { uid: 'teacher-preview' }, studentProfile: { grade: selectedGrade }, currentVocab: null,
        activities: { schoolCalendar: getDefaultSchoolCalendar(), vocabularyData: {
            classSelection: selection, async loadClassSelection() {}, renderSubjectPicker(selector) { document.querySelector(selector)?.replaceChildren(); }
        } },
        cleanupActivity() {}, parseRoute: () => route,
        switchView(id) { document.querySelectorAll('.view').forEach(view => {
            view.classList.toggle('hidden', view.id !== id); view.classList.toggle('active', view.id === id);
        }); },
        setRoute(next) { route = next; },
        async navigateTo(next) { route = next; await render(); }
    };
    const routing = { sm, gamesGeneration: 0, sparkRepository: repository };
    const render = async () => { await showStudentClassSparks(routing, route); refreshIcons(); };
    if (window.parent === window) {
        const toolbar = document.createElement('header');
        toolbar.className = 'teacher-spark-preview-toolbar';
        const close = document.createElement('button');
        close.type = 'button';
        close.className = 'btn secondary-btn';
        close.textContent = 'Close preview';
        close.addEventListener('click', () => window.close());
        const label = document.createElement('label');
        label.textContent = 'Preview grade';
        const select = document.createElement('select');
        select.setAttribute('aria-label', 'Preview grade');
        grades.forEach(value => {
            const option = document.createElement('option');
            option.value = value;
            option.textContent = `Grade ${value}`;
            select.append(option);
        });
        select.value = selectedGrade;
        select.addEventListener('change', async () => {
            routing.sparkReadController?.abort();
            selectedGrade = select.value;
            sm.studentProfile.grade = selectedGrade;
            selectQuestions();
            saved = undefined;
            route = { view: 'sparks', sparkId: id };
            await render();
        });
        label.append(select);
        toolbar.append(close, label);
        document.querySelector('main').prepend(toolbar);
    }
    window.addEventListener('pagehide', () => routing.sparkReadController?.abort(), { once: true });
    await render();
}
