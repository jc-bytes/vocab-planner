import { cleanQuizTitle } from './quizMakerTitle.js';
import { validateQuizMakerState } from './quizMakerStateValidation.js';
import { clampQuizSections } from './quizMakerCapacity.js';
import { updateQuizSection } from './quizMakerSectionUpdates.js';

class QuizMakerCoreMethods {
    init(options = {}) {
        this.assignQuestionSections();
        const previous = new Map(this.quizSections.map(section => [section.id, JSON.stringify(section)]));
        const limited = clampQuizSections(this.vocabSet, this.quizSections);
        if (options.shouldGenerate === false && limited) {
            this.quizSections.filter(section => previous.get(section.id) !== JSON.stringify(section))
                .forEach(section => updateQuizSection(this, section.id, new Set(['regenerate'])));
        }
        this.renderEditor();
        this.attachGlobalListeners();
        if (options.shouldGenerate !== false) {
            this.generateQuizFromSections();
        }
        this.suppressStateSave = false;
        this.notifyStateChange();
        this.observeQuizPreview?.();
    }

    restoreState(state) {
        state = validateQuizMakerState(state);
        if (!state) return false;

        try {
            if (state.meta && typeof state.meta === 'object') {
                this.meta = {
                    ...this.meta,
                    ...JSON.parse(JSON.stringify(state.meta)),
                    rubric: Array.isArray(state.meta.rubric)
                        ? JSON.parse(JSON.stringify(state.meta.rubric))
                        : this.meta.rubric
                };
                this.meta.title = cleanQuizTitle(this.meta.title);
            }

            if (Array.isArray(state.quizSections)) {
                this.quizSections = JSON.parse(JSON.stringify(state.quizSections));
            }

            if (Array.isArray(state.questions)) {
                this.questions = JSON.parse(JSON.stringify(state.questions));
            }

            const maxSectionId = this.quizSections.reduce((max, section) => {
                const match = String(section.id || '').match(/section-(\d+)/);
                return match ? Math.max(max, parseInt(match[1], 10) || 0) : max;
            }, 0);
            this.sectionIdCounter = Math.max(parseInt(state.sectionIdCounter, 10) || 0, maxSectionId, this.sectionIdCounter);

            return Array.isArray(state.quizSections) || Array.isArray(state.questions);
        } catch (error) {
            console.warn('Could not restore quiz draft state:', error);
            return false;
        }
    }

    serializeState() {
        return JSON.parse(JSON.stringify({
            version: 1,
            meta: this.meta,
            quizSections: this.quizSections,
            questions: this.questions,
            sectionIdCounter: this.sectionIdCounter
        }));
    }

    notifyStateChange() {
        if (this.disposed || this.suppressStateSave || !this.onStateChange) return;
        this.syncSectionsFromInputs();
        this.onStateChange(this.serializeState());
    }

    createQuizSection(type, overrides = {}) {
        const defaults = this.sectionTypes?.[type]?.defaults || {};
        this.sectionIdCounter += 1;
        return {
            id: `section-${this.sectionIdCounter}`,
            type,
            ...defaults,
            ...overrides
        };
    }

    syncSectionsFromInputs(editedId) {
        const rows = Array.from(document.querySelectorAll('.quiz-section-card'));
        rows.forEach(row => {
            const section = this.quizSections.find(item => item.id === row.dataset.sectionId);
            if (!section) return;
            section.count = parseInt(row.querySelector('[data-field="count"]')?.value) || 0;
            section.points = parseInt(row.querySelector('[data-field="points"]')?.value) || 0;
            section.choices = parseInt(row.querySelector('[data-field="choices"]')?.value) || section.choices;
            section.correct = parseInt(row.querySelector('[data-field="correct"]')?.value) || section.correct;
        });
        clampQuizSections(this.vocabSet, this.quizSections, editedId);
    }

    moveQuizSection(sectionId, delta) {
        if (this.disposed) return;
        this.flushSectionUpdates();
        this.syncSectionsFromInputs();
        const index = this.quizSections.findIndex(section => section.id === sectionId);
        const target = index + delta;
        if (index < 0 || target < 0 || target >= this.quizSections.length) return;
        this.assignQuestionSections();
        [this.quizSections[index], this.quizSections[target]] = [this.quizSections[target], this.quizSections[index]];
        const positions = new Map(this.quizSections.map((section, position) => [section.id, position]));
        this.questions.sort((first, second) => (positions.get(first.sectionId) ?? positions.size) - (positions.get(second.sectionId) ?? positions.size));
        this.renderEditor();
        const selector = delta < 0 ? '.quiz-section-up' : '.quiz-section-down';
        const row = Array.from(document.querySelectorAll('.quiz-section-card')).find(card => card.dataset.sectionId === sectionId);
        (row?.querySelector(`${selector}:not(:disabled)`) || row?.querySelector('button:not(:disabled)'))?.focus({ preventScroll: true });
    }

    assignQuestionSections() {
        this.quizSections.forEach(section => {
            const type = section.type === 'matching' ? 'matching_section' : section.type;
            const expectedCount = ['matching', 'wordsearch', 'crossword'].includes(section.type)
                ? (Number(section.count) > 0 ? 1 : 0) : Number(section.count);
            const ownedCount = this.questions.filter(question => question.sectionId === section.id).length;
            this.questions.filter(question => !question.sectionId && question.type === type)
                .slice(0, Math.max(0, expectedCount - ownedCount))
                .forEach(question => { question.sectionId = section.id; });
        });
    }

    escapeHtml(value = '') {
        return String(value)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    generateQuizFromSections() {
        if (this.disposed) return;
        window.clearTimeout(this.autoGenerateTimer);
        this.autoGenerateTimer = null;
        this.pendingSectionUpdates?.clear();
        this.syncSectionsFromInputs();
        this.questions = (this.questions || []).filter(question => question.sourceType === 'spark');
        this.quizSections.forEach(section => {
            const count = parseInt(section.count) || 0;
            if (count > 0) {
                const start = this.questions.length;
                this.addQuestions(section.type, count, Math.max(0, parseInt(section.points) || 0), section);
                if (section.type === 'wordsearch' || section.type === 'crossword') {
                    section.count = this.questions.slice(start).reduce((sum, question) => sum + question.sourceWords.length, 0);
                }
            }
        });
        this.renderEditor();
    }

    regenerateQuizSection(sectionId) {
        if (this.disposed) return;
        this.syncSectionsFromInputs();
        const section = this.quizSections.find(item => item.id === sectionId);
        if (!section || Number(section.count) <= 0) return;
        this.scheduleAutoGenerate(sectionId, 'regenerate');
        this.flushSectionUpdates();
        const row = Array.from(document.querySelectorAll('.quiz-section-card')).find(item => item.dataset.sectionId === sectionId);
        row?.querySelector('.quiz-section-regenerate')?.focus({ preventScroll: true });
    }

    regenerateQuizQuestion(questionId) {
        if (this.disposed) return;
        this.flushSectionUpdates();
        const index = this.questions.findIndex(question => question.id === questionId);
        if (index < 0) return;
        const original = this.questions[index];
        if (original.sourceType === 'spark') return;
        const section = this.quizSections.find(item => item.id === original.sectionId);
        if (!section) return;
        const bundled = ['matching', 'wordsearch', 'crossword'].includes(section.type);
        const count = bundled ? (original.sourceWords?.length || original.pairs?.length || section.count) : 1;
        const points = section.type === 'matching' ? original.points / count : original.points;
        const previous = this.questions;
        let replacement;
        try {
            this.questions = previous.filter(question => question !== original);
            [replacement] = this.generateQuestions(section.type, count, points, {
                ...section, previousSourceWords: original.sourceWords
            });
        } finally {
            this.questions = previous;
        }
        if (!replacement) return;
        this.questions[index] = { ...replacement, id: original.id, sectionId: original.sectionId };
        if (section.type === 'wordsearch' || section.type === 'crossword') {
            section.count = this.questions.filter(question => question.sectionId === section.id)
                .reduce((sum, question) => sum + question.sourceWords.length, 0);
        }
        this.renderEditor();
        document.querySelector(`.doc-q-card[data-index="${index}"] .quiz-question-regenerate`)?.focus({ preventScroll: true });
    }

    scheduleAutoGenerate(sectionId, field = 'count') {
        if (this.disposed) return;
        this.pendingSectionUpdates ??= new Map();
        if (sectionId) {
            if (!this.pendingSectionUpdates.has(sectionId)) this.pendingSectionUpdates.set(sectionId, new Set());
            this.pendingSectionUpdates.get(sectionId).add(field);
        }
        window.clearTimeout(this.autoGenerateTimer);
        this.autoGenerateTimer = window.setTimeout(() => this.flushSectionUpdates(), 350);
    }

    flushSectionUpdates() {
        if (this.disposed) return;
        window.clearTimeout(this.autoGenerateTimer);
        this.autoGenerateTimer = null;
        const pending = [...(this.pendingSectionUpdates || [])];
        this.pendingSectionUpdates?.clear();
        if (!pending.length) return;
        const focused = document.activeElement;
        const sectionId = focused?.closest?.('.quiz-section-card')?.dataset.sectionId;
        const field = focused?.dataset.field;
        this.assignQuestionSections();
        const delta = id => {
            const section = this.quizSections.find(item => item.id === id);
            const owned = this.questions.filter(question => question.sectionId === id);
            const current = owned.reduce((sum, question) => sum + (question.pairs?.length || question.sourceWords?.length || 1), 0);
            return (Number(section?.count) || 0) - current;
        };
        pending.sort(([first], [second]) => delta(first) - delta(second));
        pending.forEach(([id, fields]) => updateQuizSection(this, id, fields));
        this.renderEditor();
        if (sectionId && field) {
            const row = Array.from(document.querySelectorAll('.quiz-section-card')).find(item => item.dataset.sectionId === sectionId);
            row?.querySelector(`[data-field="${field}"]`)?.focus({ preventScroll: true });
        }
    }

    destroy() {
        if (this.disposed) return;
        this.disposed = true;
        this.lifecycleGeneration = (this.lifecycleGeneration || 0) + 1;

        this.destroyQuestionSortables?.();
        this.previewResizeObserver?.disconnect();
        this.previewResizeObserver = null;

        window.clearTimeout(this.autoGenerateTimer);
        this.autoGenerateTimer = null;
        this.pendingSectionUpdates?.clear();

        const handlerProperties = new Map([
            ['quiz-maker-back-btn', ['onclick']],
            ['quiz-maker-close-btn', ['onclick']],
            ['quiz-maker-word-btn', ['onclick']],
            ['quiz-maker-preview-btn', ['onclick']],
            ['quiz-create-version-btn', ['onclick']],
            ['quiz-retry-save-btn', ['onclick']],
            ['quiz-spark-grade', ['onchange']],
            ['quiz-spark-list', ['onchange']],
            ['quiz-spark-add', ['onclick']],
            ['quiz-spark-retry', ['onclick']],
            ['add-quiz-section-btn', ['onclick']],
            ['generate-questions-btn', ['onclick']],
            ['quiz-section-type-select', ['onchange']],
            ['quiz-title-input', ['oninput']],
            ['quiz-instructions-input', ['oninput']],
            ['quiz-school-input', ['oninput']],
            ['quiz-teacher-input', ['oninput']],
            ['quiz-grade-input', ['oninput']],
            ['quiz-border-toggle', ['onchange']],
            ['quiz-font-select', ['onchange']],
            ['edit-rubric-btn', ['onclick']]
        ]);
        handlerProperties.forEach((properties, id) => {
            const element = document.getElementById(id);
            properties.forEach(property => {
                if (element) element[property] = null;
            });
        });
        document.querySelectorAll('.quiz-tool-tab').forEach(tab => { tab.onclick = null; });

        this.rubricOverlays?.forEach(overlay => overlay.remove());
        this.rubricOverlays?.clear();
        this.downloadRevokeTimers?.forEach(timer => window.clearTimeout(timer));
        this.downloadRevokeTimers?.clear();
        this.downloadUrls?.forEach(url => URL.revokeObjectURL(url));
        this.downloadUrls?.clear();

        document.getElementById('quiz-section-list')?.replaceChildren();
        document.getElementById('quiz-questions-list')?.replaceChildren();
        this.onStateChange = null;
        this.onClose = null;
    }
}

export function installQuizMakerCoreMethods(QuizMaker) {
    for (const name of Object.getOwnPropertyNames(QuizMakerCoreMethods.prototype)) {
        if (name === 'constructor') continue;
        Object.defineProperty(
            QuizMaker.prototype,
            name,
            Object.getOwnPropertyDescriptor(QuizMakerCoreMethods.prototype, name)
        );
    }
}
