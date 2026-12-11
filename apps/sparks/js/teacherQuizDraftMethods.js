import { $, escapeHtml } from './main.js';
import { readOwnedQuizDrafts, saveOwnedQuizDraft, makeQuizVersion } from './teacherQuizDraftStore.js';
import { createUniqueId } from './randomUtils.js';

export const teacherQuizDraftMethods = {
    async showVocabularyQuizzes() {
        if (this.destroyed || !this.ensureAuthenticated(false)) return;
        const requestedVocabulary = this.getQuizBuilderVocabKey();
        await this.quizCloudStore?.load();
        if (this.destroyed || this.isQuizOwnerCurrent && !this.isQuizOwnerCurrent() || requestedVocabulary !== this.getQuizBuilderVocabKey()) return;
        const container = $('#vocab-quizzes-list');
        if (!container) return;
        const vocabulary = this.getActiveVocabulary();
        const vocabKey = this.getQuizBuilderVocabKey(vocabulary);
        const drafts = readOwnedQuizDrafts(this.storage, this.getOwnedStorageKey)
            .filter(draft => draft.vocabKey === vocabKey);
        container.innerHTML = drafts.length ? drafts.map(draft => `
            <div class="vocab-quiz-row">
                <div class="vocab-quiz-info"><strong>${escapeHtml(draft.state.meta?.title || draft.vocabSet.name || 'Quiz')}</strong>
                <span>${escapeHtml(draft.versionName || 'Version A')} · ${draft.state.questions?.length || 0} questions</span></div>
                <div class="vocab-quiz-actions">
                    <button type="button" class="btn secondary-btn" data-version-vocab-quiz="${escapeHtml(draft.quizId)}">Create version</button>
                    <button type="button" class="btn secondary-btn" data-open-vocab-quiz="${escapeHtml(draft.quizId)}">Edit quiz</button>
                </div>
            </div>`).join('') : '<p class="vocab-quizzes-empty">No quizzes yet.</p>';
        container.querySelectorAll('[data-open-vocab-quiz]').forEach(button => {
            button.addEventListener('click', () => this.openQuizMaker({ returnTo: 'editor', quizId: button.dataset.openVocabQuiz }));
        });
        container.querySelectorAll('[data-version-vocab-quiz]').forEach(button => {
            button.addEventListener('click', () => this.createQuizVersion(button.dataset.versionVocabQuiz));
        });
    },

    async createQuizVersion(quizId) {
        if (this.destroyed) return;
        if (this.isQuizOwnerCurrent && !this.isQuizOwnerCurrent()) return;
        if (quizId === this.quizDraftId && this.quizMaker) {
            this.quizMaker.flushSectionUpdates();
            this.quizMaker.notifyStateChange();
        }
        const records = readOwnedQuizDrafts(this.storage, this.getOwnedStorageKey);
        const original = records.find(record => record.quizId === quizId);
        if (!original) return;
        const copy = makeQuizVersion(original, records, createUniqueId('quiz-'));
        try {
            saveOwnedQuizDraft(this.storage, this.getOwnedStorageKey, { ...copy, pendingSync: true });
            this.quizCloudStore?.queue(copy);
        } catch {
            this.feedback.error('Could not save this version. Browser storage may be full.');
            return;
        }
        return this.openQuizMaker({ quizId: copy.quizId, returnTo: 'editor' });
    },

    updateQuizSaveStatus(status, quizId) {
        if (this.destroyed || quizId && quizId !== this.quizDraftId) return;
        const messages = { saving: 'Saving to account…', saved: 'Saved to account',
            local: 'Saved in this browser. Account save unavailable.',
            conflict: 'Changed on another device. Create a version to keep this copy.',
            error: 'Not saved. Browser storage may be full.' };
        const label = $('#quiz-save-status');
        if (label) label.textContent = messages[status] || '';
        const retry = $('#quiz-retry-save-btn');
        if (retry) retry.hidden = status !== 'local';
    }
};
