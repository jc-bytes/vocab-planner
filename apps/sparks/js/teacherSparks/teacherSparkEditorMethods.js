import { escapeHtml } from '../main.js';
import { DEFAULT_SUBJECT_SLUG } from '../services/vocabularyApi.js';
import {
    normalizeSparkCheckMode,
    normalizeSparkQuestions,
    getSparkQuestionsForGrade,
    hasSparkGradeQuestionSets,
    SPARK_CHECK_MODES,
    SPARK_QUESTION_TYPES
} from '../sparkCheckModel.js';
import { SPARK_GRADE_LEVELS } from '../sparkModel.js';
import { setInlineStatus } from '../ui/inlineStatus.js';
import { createUniqueId } from '../randomUtils.js';

export const teacherSparkEditorMethods = {
selectSparkEditorTab(tab) {
        if (!['details', 'questions'].includes(tab)) return;
        this.queryAll('[data-spark-editor-tab]').forEach(button => {
            const selected = button.dataset.sparkEditorTab === tab;
            button.setAttribute('aria-selected', String(selected));
            button.tabIndex = selected ? 0 : -1;
        });
        ['details', 'questions'].forEach(name => {
            const panel = this.query(`#spark-${name}-panel`);
            if (panel) panel.hidden = name !== tab;
        });
        const body = this.query('.spark-editor-body');
        if (body) body.scrollTop = 0;
    },

stashSparkGradeDraft() {
        if (this.sparkQuestionGrade) {
            this.sparkGradeDrafts[this.sparkQuestionGrade] = this.readSparkQuestionDraftsFromForm();
        }
    },

selectSparkQuestionGrade(grade) {
        this.stashSparkGradeDraft();
        const selected = this.queryAll('[data-spark-question-grade]')
            .filter(input => input.checked).map(input => input.dataset.sparkQuestionGrade);
        this.sparkQuestionGrade = selected.includes(grade) ? grade : selected[0] || null;
        const tabs = this.query('#spark-question-grade-tabs');
        if (tabs) tabs.innerHTML = selected.map(value => `<button type="button" role="tab" id="spark-grade-tab-${value}" aria-controls="spark-question-builder-group" aria-selected="${value === this.sparkQuestionGrade}" tabindex="${value === this.sparkQuestionGrade ? 0 : -1}" data-spark-edit-grade="${value}">Grade ${value}</button>`).join('');
        const heading = this.query('#spark-current-grade-heading');
        if (heading) heading.textContent = this.sparkQuestionGrade ? `Grade ${this.sparkQuestionGrade} questions` : 'Select a grade above';
        const group = this.query('#spark-question-builder-group');
        if (group) {
            group.setAttribute('role', this.sparkQuestionGrade ? 'tabpanel' : 'group');
            group.setAttribute('aria-labelledby', this.sparkQuestionGrade ? `spark-grade-tab-${this.sparkQuestionGrade}` : 'spark-current-grade-heading');
        }
        this.renderSparkQuestionEditors(this.sparkGradeDrafts[this.sparkQuestionGrade] || []);
        this.updateSparkCheckModeUi();
    },
/** @param {{ materialId?: string }} [options] */
async showSparkEditor({ materialId } = {}) {
        if (!this.ensureAuthenticated(false)) return;
        const generation = ++this.weeklySparkEditorGeneration;
        const lifecycle = this.weeklySparkLifecycleGeneration;
        const owner = this.getCurrentUser()?.uid || this.getCurrentUser()?.id;
        if (!materialId) { this.openSparkModal(); return; }
        try {
            const items = await this.getWeeklySparks();
            if (generation !== this.weeklySparkEditorGeneration || lifecycle !== this.weeklySparkLifecycleGeneration
                || owner !== (this.getCurrentUser()?.uid || this.getCurrentUser()?.id)) return;
            const spark = items.find(item => item.id === materialId);
            if (!spark) throw new Error('This material is unavailable.');
            this.openSparkModal(spark);
        } catch (error) {
            if (generation === this.weeklySparkEditorGeneration && lifecycle === this.weeklySparkLifecycleGeneration) {
                this.feedback.error(error.message || 'Could not open this material.');
            }
        }
    },

/** @param {string} [type] */
createSparkQuestionDraft(type = SPARK_QUESTION_TYPES.SHORT_TEXT) {
        return {
            id: createUniqueId('q-'),
            type,
            prompt: '',
            options: type === SPARK_QUESTION_TYPES.MULTIPLE_CHOICE ? ['', '', '', ''] : [],
            correctOption: 0
        };
    },

readSparkQuestionDraftsFromForm() {
        return this.queryAll('#spark-question-builder .spark-question-editor').map((editor, index) => {
            const type = editor.querySelector('[data-spark-question-type]')?.value === SPARK_QUESTION_TYPES.MULTIPLE_CHOICE
                ? SPARK_QUESTION_TYPES.MULTIPLE_CHOICE
                : SPARK_QUESTION_TYPES.SHORT_TEXT;
            const correct = editor.querySelector('[data-spark-correct-option]:checked');
            return {
                id: editor.dataset.questionId || `q${index + 1}`,
                type,
                prompt: editor.querySelector('[data-spark-question-prompt]')?.value || '',
                options: type === SPARK_QUESTION_TYPES.MULTIPLE_CHOICE
                    ? Array.from(editor.querySelectorAll('[data-spark-question-option]')).map(input => input.value)
                    : [],
                correctOption: Number(correct?.value || 0)
            };
        });
    },

renderSparkQuestionEditors(questions = []) {
        const builder = this.query('#spark-question-builder');
        if (!builder) return;
        const drafts = Array.isArray(questions) ? questions : [];
        if (drafts.length === 0) {
            builder.innerHTML = '<p class="spark-question-builder-empty">No questions yet. Add one or choose Reading only.</p>';
        } else {
            builder.innerHTML = drafts.map((question, index) => {
                const type = question.type === SPARK_QUESTION_TYPES.MULTIPLE_CHOICE
                    ? SPARK_QUESTION_TYPES.MULTIPLE_CHOICE
                    : SPARK_QUESTION_TYPES.SHORT_TEXT;
                const options = Array.from({ length: 4 }, (_, optionIndex) => String(question.options?.[optionIndex] || ''));
                const correctOption = Number.isInteger(Number(question.correctOption)) ? Number(question.correctOption) : 0;
                return `
                    <section class="spark-question-editor" data-question-id="${escapeHtml(question.id || `q${index + 1}`)}">
                        <div class="spark-question-editor-heading">
                            <strong>Question ${index + 1}</strong>
                            <button class="btn text-btn btn-compact" type="button" data-remove-spark-question="${index}" aria-label="Remove question ${index + 1}">
                                <i data-lucide="trash-2"></i> Remove
                            </button>
                        </div>
                        <div class="form-row">
                            <div class="form-group">
                                <label>Question type</label>
                                <select data-spark-question-type aria-label="Question ${index + 1} type">
                                    <option value="short_text"${type === SPARK_QUESTION_TYPES.SHORT_TEXT ? ' selected' : ''}>Short response</option>
                                    <option value="multiple_choice"${type === SPARK_QUESTION_TYPES.MULTIPLE_CHOICE ? ' selected' : ''}>Multiple choice</option>
                                </select>
                            </div>
                            <div class="form-group">
                                <label>Prompt</label>
                                <textarea rows="2" maxlength="240" data-spark-question-prompt aria-label="Question ${index + 1} prompt" required>${escapeHtml(question.prompt || '')}</textarea>
                            </div>
                        </div>
                        ${type === SPARK_QUESTION_TYPES.MULTIPLE_CHOICE ? `
                            <div class="spark-question-options" role="group" aria-label="Answers for question ${index + 1}">
                                ${options.map((option, optionIndex) => `
                                    <div class="spark-question-option">
                                        <input type="text" maxlength="120" placeholder="Option ${optionIndex + 1}" aria-label="Question ${index + 1} option ${optionIndex + 1}" value="${escapeHtml(option)}" data-spark-question-option required>
                                        <label class="spark-correct-option" title="Correct answer"><input type="radio" name="spark-correct-${index}" value="${optionIndex}" data-spark-correct-option${correctOption === optionIndex ? ' checked' : ''} aria-label="Mark option ${optionIndex + 1} correct"></label>
                                    </div>
                                `).join('')}
                            </div>
                        ` : ''}
                    </section>
                `;
            }).join('');
        }
        const addButton = this.query('#add-spark-question-btn');
        if (addButton) addButton.disabled = Boolean(this.sparkGradeDrafts && !this.sparkQuestionGrade);
        this.refreshIcons(builder);
    },

updateSparkCheckModeUi() {
        const mode = normalizeSparkCheckMode(this.query('#spark-check-mode-input')?.value);
        const group = this.query('#spark-question-builder-group');
        if (group) group.hidden = mode === SPARK_CHECK_MODES.READING_ONLY;
        const add = this.query('#add-spark-question-btn');
        if (add && this.sparkGradeDrafts) add.disabled = !this.sparkQuestionGrade;
    },

addSparkQuestion() {
        if (this.sparkGradeDrafts && !this.sparkQuestionGrade) return;
        const questions = this.readSparkQuestionDraftsFromForm();
        questions.push(this.createSparkQuestionDraft());
        this.renderSparkQuestionEditors(questions);
    },

removeSparkQuestion(index) {
        const questions = this.readSparkQuestionDraftsFromForm();
        questions.splice(index, 1);
        this.renderSparkQuestionEditors(questions);
    },

changeSparkQuestionType(index, type) {
        const questions = this.readSparkQuestionDraftsFromForm();
        const question = questions[index];
        if (!question) return;
        question.type = type === SPARK_QUESTION_TYPES.MULTIPLE_CHOICE
            ? SPARK_QUESTION_TYPES.MULTIPLE_CHOICE
            : SPARK_QUESTION_TYPES.SHORT_TEXT;
        if (question.type === SPARK_QUESTION_TYPES.MULTIPLE_CHOICE && question.options.length === 0) {
            question.options = ['', '', '', ''];
        }
        this.renderSparkQuestionEditors(questions);
    },

openSparkModal(spark = null, options = {}) {
        this.weeklySparkEditorGeneration += 1;
        const source = this.normalizeSpark(spark || this.createDefaultSpark());
        const duplicate = options.duplicate === true;
        this.sparkModalMode = source.id && !duplicate ? 'edit' : 'create';
        this.editingSparkId = this.sparkModalMode === 'edit' ? source.id : null;

        const title = this.query('#spark-modal-title');
        if (title) title.textContent = duplicate ? `Copy of ${source.title || 'Spark'}` : source.title || 'New Spark';

        const values = {
            '#spark-id': this.editingSparkId || '',
            '#spark-type': source.sparkType,
            '#spark-title-input': duplicate ? `Copy of ${source.title || 'Spark'}` : source.title,
            '#spark-text-input': source.sparkText,
            '#spark-why-input': source.whyItMatters,
            '#spark-check-mode-input': source.checkMode,
            '#spark-source-title-input': source.sourceTitle,
            '#spark-source-url-input': source.sourceUrl,
            '#spark-scheduled-date-input': duplicate ? '' : source.scheduledDate,
            '#spark-status-input': duplicate ? 'draft' : source.status
        };

        Object.entries(values).forEach(([selector, value]) => {
            const field = this.query(selector);
            if (field) field.value = value || '';
        });

        SPARK_GRADE_LEVELS.forEach(grade => {
            const field = this.query(`#spark-target-grade-${grade}-input`);
            if (field) field.checked = source.targetGrades.includes(grade);
        });

        this.sparkGradeDrafts = {};
        this.sparkQuestionGrade = null;
        const gradeSets = hasSparkGradeQuestionSets(source);
        SPARK_GRADE_LEVELS.forEach(grade => {
            const questions = getSparkQuestionsForGrade({ ...source, checkMode: SPARK_CHECK_MODES.OPTIONAL }, grade);
            this.sparkGradeDrafts[grade] = structuredClone(questions);
            const checkbox = this.query(`[data-spark-question-grade="${grade}"]`);
            if (checkbox) checkbox.checked = gradeSets ? Array.isArray(source.gradeQuestions[grade])
                : Boolean(spark && questions.length && (source.targetGrades.includes(grade) || source.gradeQuestions[grade]));
        });
        this.selectSparkQuestionGrade(null);
        this.selectSparkEditorTab('details');

        this.setSparkModalStatus('');
        this.showEditorView({ materialId: this.editingSparkId || undefined });
        const body = this.query('.spark-editor-body');
        if (body) body.scrollTop = 0;
        this.query('#spark-title-input')?.focus();
        this.learningSettings?.destroy();this.learningSettings=null;this.query('#spark-learning-settings')?.remove();
        const parent=this.query('#spark-form')?.parentElement;
        if(parent && this.editingSparkId && source.questions.some(q=>q.type===SPARK_QUESTION_TYPES.MULTIPLE_CHOICE)){
            const root=parent.ownerDocument.createElement('section');root.id='spark-learning-settings';parent.append(root);
            const generation=this.weeklySparkEditorGeneration,lifecycle=this.weeklySparkLifecycleGeneration,owner=this.getCurrentUser()?.uid || this.getCurrentUser()?.id;
            const current=()=>generation===this.weeklySparkEditorGeneration && lifecycle===this.weeklySparkLifecycleGeneration && owner===(this.getCurrentUser()?.uid || this.getCurrentUser()?.id) && root.isConnected;
            void import('../teacherLearningResultsSettings.js').then(({mountLearningResultsSettings})=>{if(!current())return;this.learningSettings=mountLearningResultsSettings({root,source:{kind:'spark',id:source.id},grades:source.targetGrades.map(Number),activities:['reading-check'],getOwner:()=>this.getCurrentUser()?.uid || this.getCurrentUser()?.id,isCurrent:current});});
        }

    },

readSparkTargetGradesFromForm() {
        return SPARK_GRADE_LEVELS.filter(grade => this.query(`#spark-target-grade-${grade}-input`)?.checked);
    },

readSparkGradeQuestionsFromForm() {
        this.stashSparkGradeDraft();
        const readingOnly = this.query('#spark-check-mode-input')?.value === SPARK_CHECK_MODES.READING_ONLY;
        const sets = {};
        this.queryAll('[data-spark-question-grade]').filter(input => input.checked).forEach(input => {
            const grade = input.dataset.sparkQuestionGrade;
            const drafts = this.sparkGradeDrafts[grade] || [];
            const questions = normalizeSparkQuestions(drafts);
            const fail = message => {
                this.selectSparkEditorTab('questions');
                this.selectSparkQuestionGrade(grade);
                throw new Error(`Grade ${grade}: ${message}`);
            };
            if (!readingOnly) {
                if (!questions.length || questions.length !== drafts.length) fail('finish each question or remove it.');
                drafts.forEach(question => {
                    if (question.type !== SPARK_QUESTION_TYPES.MULTIPLE_CHOICE) return;
                    if (question.options.filter(option => String(option || '').trim()).length < 2) fail('add at least two answer options.');
                    if (!String(question.options[question.correctOption] || '').trim()) fail('choose a filled option as the correct answer.');
                });
            }
            sets[grade] = questions;
        });
        return sets;
    },

readSparkForm(statusOverride = null) {
        const status = statusOverride || this.query('#spark-status-input')?.value || 'draft';
        const spark = this.normalizeSpark({
            id: this.query('#spark-id')?.value || this.editingSparkId || this.createSparkId(),
            sparkType: this.query('#spark-type')?.value || 'cool_fact',
            title: this.query('#spark-title-input')?.value || '',
            sparkText: this.query('#spark-text-input')?.value || '',
            whyItMatters: this.query('#spark-why-input')?.value || '',
            question: '',
            gradeQuestions: this.readSparkGradeQuestionsFromForm(),
            checkMode: this.query('#spark-check-mode-input')?.value || SPARK_CHECK_MODES.OPTIONAL,
            questions: [],
            targetGrades: this.readSparkTargetGradesFromForm(),
            sourceTitle: this.query('#spark-source-title-input')?.value || '',
            sourceUrl: this.query('#spark-source-url-input')?.value || '',
            subjectSlug: DEFAULT_SUBJECT_SLUG,
            scheduledDate: this.query('#spark-scheduled-date-input')?.value || '',
            status,
            ownerId: this.getCurrentUser()?.uid || null
        });

        if (!spark.title) throw new Error('Add a title for this Spark.');
        if (!spark.sparkText) throw new Error('Add the Spark text students will read.');
        if (
            spark.checkMode !== SPARK_CHECK_MODES.READING_ONLY
            && spark.questions.length === 0
            && !spark.question
            && Object.keys(spark.gradeQuestions).length === 0
        ) {
            this.selectSparkEditorTab('questions');
            throw new Error('Choose a grade and add a question, or choose Reading only.');
        }
        if (spark.targetGrades.length === 0) throw new Error('Choose at least one target grade.');
        if (spark.status === 'scheduled' && !spark.scheduledDate) {
            throw new Error('Choose a scheduled date before scheduling this Spark.');
        }
        if (spark.sourceUrl && !/^https?:\/\//i.test(spark.sourceUrl)) {
            throw new Error('Source URL must start with http:// or https://.');
        }

        return spark;
    },

setSparkModalStatus(text, state = 'muted') {
        const el = this.query('#spark-modal-status');
        if (!el) return;
        setInlineStatus(el, text, state);
    },
};
