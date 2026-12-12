import { showLibraryLoading, renderLibraryEmpty } from './teacherLibraryControls.js';
import { $ } from './main.js';
import { getVocabSubjectSlug } from './services/vocabularyApi.js';
import { validateQuizBuilderDraft } from './quizMakerStateValidation.js';
import { createUniqueId } from './randomUtils.js';
import { readOwnedQuizDrafts, saveOwnedQuizDraft } from './teacherQuizDraftStore.js';

const QUIZ_BUILDER_DRAFT_KEY = 'teacher_quiz_builder_active_draft';

function installMethods(Target, MethodsClass) {
    for (const name of Object.getOwnPropertyNames(MethodsClass.prototype)) {
        if (name === 'constructor') continue;
        Object.defineProperty(Target.prototype, name, Object.getOwnPropertyDescriptor(MethodsClass.prototype, name));
    }
}

class TeacherQuizCoreMethods {
    /** @this {any} */
    getQuizBuilderVocabKey(vocab = this.getActiveVocabulary()) {
        const subjectSlug = getVocabSubjectSlug(vocab);
        const unitId = vocab?.id || vocab?.path || vocab?.name || 'untitled';
        return `${subjectSlug}:${unitId}`;
    }

    /** @this {any} */
    readQuizBuilderDraft() {
        try {
            const value = JSON.parse(this.storage.getItem(this.getOwnedStorageKey(QUIZ_BUILDER_DRAFT_KEY)) || 'null');
            const draft = validateQuizBuilderDraft(value);
            if (value && !draft) console.warn('Quiz Builder draft does not match the expected format.');
            return draft;
        } catch {
            return null;
        }
    }

    /** @this {any} */
    saveQuizBuilderDraft(state, vocabulary = this.quizVocabularySnapshot || this.getActiveVocabulary(), quizId = this.quizDraftId) {
        if (this.destroyed || !state || !Array.isArray(vocabulary?.words) || vocabulary.words.length === 0) return;
        if (this.isQuizOwnerCurrent && !this.isQuizOwnerCurrent()) return;
        try {
            const previous = readOwnedQuizDrafts(this.storage, this.getOwnedStorageKey).find(record => record.quizId === quizId);
            const draft = {
                ...previous,
                version: 1,
                quizId: quizId || createUniqueId('quiz-'),
                updatedAt: Date.now(),
                returnTo: this.quizReturnView || 'editor',
                vocabKey: this.getQuizBuilderVocabKey(vocabulary),
                vocabSet: vocabulary,
                state,
                pendingSync: true
            };
            saveOwnedQuizDraft(this.storage, this.getOwnedStorageKey, draft);
            this.quizCloudStore?.queue(draft);
        } catch (error) {
            console.warn('Could not save quiz builder draft:', error);
            this.updateQuizSaveStatus?.('error', quizId);
        }
    }

    /** @this {any} */
    restoreQuizDraftVocabIfNeeded(options = {}) {
        const draft = this.readQuizBuilderDraft();
        const currentVocabulary = this.getActiveVocabulary();
        const hasCurrentWords = Array.isArray(currentVocabulary?.words) && currentVocabulary.words.length > 0;
        if (options.restoreDraft && !hasCurrentWords && draft?.vocabSet?.words?.length) {
            const restoredVocabulary = JSON.parse(JSON.stringify(draft.vocabSet));
            restoredVocabulary.subjectSlug = getVocabSubjectSlug(restoredVocabulary);
            this.commitActiveVocabulary(restoredVocabulary);
        }
        return draft;
    }

    /** @this {any} */
    closeQuizMakerToHub() {
        if (this.destroyed) return;
        if (this.quizMaker?.serializeState) this.saveQuizBuilderDraft(this.quizMaker.serializeState());
        this.quizEditorOpen = false;
        this.showQuizzesView();
    }

    /** @this {any} */
    async openQuizMaker(options = {}) {
        if (this.destroyed || !this.ensureAuthenticated(false)) return false;
        if (this.isQuizOwnerCurrent && !this.isQuizOwnerCurrent()) return false;
        const entryGeneration = ++this.quizBuilderOpenGeneration;
        const requestedVocabulary = this.getQuizBuilderVocabKey();
        if (this.quizCloudStore && !this.quizCloudStore.loaded) await this.quizCloudStore.load();
        if (this.destroyed || this.isQuizOwnerCurrent && !this.isQuizOwnerCurrent()
            || entryGeneration !== this.quizBuilderOpenGeneration || requestedVocabulary !== this.getQuizBuilderVocabKey()) return false;
        const activeDraft = this.restoreQuizDraftVocabIfNeeded(options);
        const vocabulary = this.getActiveVocabulary();
        const vocabKey = this.getQuizBuilderVocabKey(vocabulary);
        const drafts = readOwnedQuizDrafts(this.storage, this.getOwnedStorageKey);
        const draft = options.forceNew ? null : options.quizId
            ? drafts.find(record => record.quizId === options.quizId && record.vocabKey === vocabKey)
            : drafts.find(record => record.vocabKey === vocabKey) || (activeDraft?.vocabKey === vocabKey ? activeDraft : null);
        if (options.quizId && !draft) {
            this.feedback.warning('This quiz draft is not available in this browser.');
            this.showVocabularyEditor();
            return false;
        }
        if (!Array.isArray(vocabulary?.words) || vocabulary.words.length === 0) {
            this.feedback.warning('Add at least one word before creating a quiz.');
            this.showVocabularyEditor();
            return false;
        }

        this.quizReturnView = options.returnTo || 'editor';
        this.quizEditorOpen = true;

        if (this.quizMaker && this.quizMakerVocabKey === vocabKey && !options.forceNew && (!options.quizId || options.quizId === this.quizMakerDraftId)) {
            this.quizBuilderOpenGeneration += 1;
            this.quizDraftId = this.quizMakerDraftId;
            this.quizVocabularySnapshot = this.quizMakerVocabulary;
            this.showQuizEditor({ quizId: this.quizDraftId });
            if (this.quizMaker.serializeState) this.saveQuizBuilderDraft(this.quizMaker.serializeState());
            return true;
        }

        this.quizDraftId = draft?.quizId || createUniqueId('quiz-');
        this.quizVocabularySnapshot = JSON.parse(JSON.stringify(draft?.vocabSet || vocabulary));
        this.showQuizEditor({ quizId: this.quizDraftId });
        const draftState = draft?.vocabKey === vocabKey ? draft.state : null;
        const openGeneration = ++this.quizBuilderOpenGeneration;
        const lifecycleGeneration = this.lifecycleGeneration;
        let QuizMaker;
        try {
            ({ QuizMaker } = await this.loadQuizMaker());
        } catch (error) {
            if (this.destroyed
                || lifecycleGeneration !== this.lifecycleGeneration
                || openGeneration !== this.quizBuilderOpenGeneration) return false;
            console.error('Failed to load Quiz Maker:', error);
            this.quizEditorOpen = false;
            this.feedback.error('Could not load the quiz builder. Please try again.');
            await this.showQuizzesView({ replaceRoute: true });
            return false;
        }
        if (this.destroyed
            || lifecycleGeneration !== this.lifecycleGeneration
            || openGeneration !== this.quizBuilderOpenGeneration
            || !this.quizEditorOpen
            || vocabKey !== this.getQuizBuilderVocabKey(this.getActiveVocabulary())) return false;

        let nextQuizMaker;
        try {
            // Both makers use the same editor elements. Retire the previous
            // handlers and preview before the replacement claims those elements.
            const previousQuizMaker = this.quizMaker;
            this.quizMaker = null;
            this.quizMakerVocabKey = null;
            this.quizMakerDraftId = null;
            previousQuizMaker?.destroy?.();
            if (this.destroyed
                || lifecycleGeneration !== this.lifecycleGeneration
                || openGeneration !== this.quizBuilderOpenGeneration
                || !this.quizEditorOpen
                || vocabKey !== this.getQuizBuilderVocabKey(this.getActiveVocabulary())) return false;

            const quizVocabulary = this.quizVocabularySnapshot;
            const quizId = this.quizDraftId;
            nextQuizMaker = new QuizMaker(quizVocabulary, () => {
                if (this.destroyed || lifecycleGeneration !== this.lifecycleGeneration || this.quizDraftId !== quizId) return;
                if (this.quizMaker?.serializeState) this.saveQuizBuilderDraft(this.quizMaker.serializeState(), quizVocabulary, quizId);
                if (this.quizReturnView === 'editor') {
                    this.quizEditorOpen = false;
                    this.showVocabularyEditor();
                } else {
                    this.closeQuizMakerToHub();
                }
            }, {
                state: draftState,
                loadSparks: this.loadSparks,
                onStateChange: state => {
                    if (this.destroyed || lifecycleGeneration !== this.lifecycleGeneration || this.quizDraftId !== quizId) return;
                    this.saveQuizBuilderDraft(state, quizVocabulary, quizId);
                }
            });
        } catch (error) {
            if (this.destroyed
                || lifecycleGeneration !== this.lifecycleGeneration
                || openGeneration !== this.quizBuilderOpenGeneration
                || !this.quizEditorOpen
                || vocabKey !== this.getQuizBuilderVocabKey(this.getActiveVocabulary())) return false;
            console.error('Failed to start Quiz Maker:', error);
            this.quizEditorOpen = false;
            this.feedback.error('Could not start the quiz builder. Please try again.');
            await this.showQuizzesView({ replaceRoute: true });
            return false;
        }
        if (this.destroyed
            || lifecycleGeneration !== this.lifecycleGeneration
            || openGeneration !== this.quizBuilderOpenGeneration
            || !this.quizEditorOpen
            || vocabKey !== this.getQuizBuilderVocabKey(this.getActiveVocabulary())) {
            nextQuizMaker?.destroy?.();
            return false;
        }
        this.quizMakerVocabKey = vocabKey;
        this.quizMakerDraftId = this.quizDraftId;
        this.quizMakerVocabulary = this.quizVocabularySnapshot;
        this.quizMaker = nextQuizMaker;
        const versionButton = $('#quiz-create-version-btn');
        if (versionButton) versionButton.onclick = () => this.createQuizVersion(this.quizDraftId);
        const retryButton = $('#quiz-retry-save-btn');
        if (retryButton) retryButton.onclick = () => void this.quizCloudStore?.retry();
        return true;
    }

    /** @this {any} */
    async showQuizzesView(options = {}) {
        if (this.destroyed || !this.ensureAuthenticated(false)) return false;
        this.quizBuilderOpenGeneration += 1;
        if (options.drilldown) {
            this.quizDrilldown = {
                subject: options.drilldown.subject || null,
                grade: options.drilldown.grade || null,
                trimester: options.drilldown.trimester || null,
                month: options.drilldown.month || null
            };
        }
        this.quizEditorOpen = false;
        if (options.updateRoute !== false || options.replaceRoute) {
            this.updateQuizRoute({ replace: options.replaceRoute === true });
        }
        this.activateQuizHub();
        this.updateQuizHubSummary();
        await this.loadQuizPicker();
        return true;
    }

    /** @this {any} */
    updateQuizHubSummary() {
        const title = $('#quiz-active-vocab-name');
        const meta = $('#quiz-active-vocab-meta');
        if (title) title.textContent = 'Build a quiz';
        if (meta) meta.textContent = 'Choose a vocabulary set below to start a new quiz.';
    }

    /** @this {any} */
    async loadQuizPicker() {
        const container = $('#quiz-vocab-picker');
        if (!container) return false;
        const pickerGeneration = ++this.quizPickerLoadGeneration;
        const lifecycleGeneration = this.lifecycleGeneration;
        showLibraryLoading(container, 'Loading vocabulary sets for quiz creation...');
        try {
            const { items } = await this.getTeacherLibrary();
            if (this.destroyed
                || lifecycleGeneration !== this.lifecycleGeneration
                || pickerGeneration !== this.quizPickerLoadGeneration) return false;
            container.removeAttribute('aria-busy');
            this.quizLibraryItems = items || [];
            this.renderQuizVocabularyBrowser(container);
            this.refreshIcons();
            return true;
        } catch (error) {
            if (this.destroyed
                || lifecycleGeneration !== this.lifecycleGeneration
                || pickerGeneration !== this.quizPickerLoadGeneration) return false;
            console.error('Failed to load quiz vocabulary picker:', error);
            renderLibraryEmpty(container, 'Could not load vocabulary choices. Try again.', () => this.loadQuizPicker());
            return false;
        }
    }

    /** @this {any} */
    resetQuizDrilldown() {
        this.quizDrilldown = { subject: null, grade: null, trimester: null, month: null };
    }

    /** @this {any} */
    updateQuizRoute(options = {}) {
        this.writeQuizRoute(this.quizDrilldown, options);
    }

    /** @this {any} */
    destroyQuizFeature() {
        if (this.destroyed) return;
        this.quizCloudStore?.dispose();
        this.destroyed = true;
        this.lifecycleGeneration += 1;
        this.quizPickerLoadGeneration += 1;
        this.quizVocabularySelectionGeneration += 1;
        this.quizBuilderOpenGeneration += 1;
        this.quizMaker?.destroy?.();
        this.quizMaker = null;
        this.quizMakerVocabKey = null;
        this.quizEditorOpen = false;
        this.quizReturnView = 'editor';
        this.quizDraftId = null;
        this.quizVocabularySnapshot = null;
        this.quizMakerDraftId = null;
        this.quizMakerVocabulary = null;
        this.quizLibraryItems = [];
        this.quizSearchState = null;
        this.quizDrilldown = { subject: null, grade: null, trimester: null, month: null };
        this.quizVocabularyViewModes = {};
        $('#quiz-vocab-picker')?.replaceChildren();
        $('#vocab-quizzes-list')?.replaceChildren();
        $('#quiz-library-filters')?.replaceChildren();
        $('#quiz-vocab-breadcrumb')?.replaceChildren();
        $('#quiz-library-result-count')?.replaceChildren();
        $('#quiz-vocab-view-toggle')?.replaceChildren();
        const title = $('#quiz-active-vocab-name');
        const meta = $('#quiz-active-vocab-meta');
        if (title) title.textContent = '';
        if (meta) meta.textContent = '';
    }
}

export function installTeacherQuizCoreMethods(Target) {
    installMethods(Target, TeacherQuizCoreMethods);
}
