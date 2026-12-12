import { $, createElement } from './main.js';
import {
    buildVocabularyWord,
    getVocabularyDataIssues,
    validateVocabularyWord
} from './teacherVocabularyWordModel.js';

function wordEditorDraft() {
    return JSON.stringify([
        ...['word-input', 'pos-input', 'def-input', 'example-input', 'difficulty-input', 'synonyms-input', 'antonyms-input'].map(id => /** @type {HTMLInputElement} */ (document.getElementById(id)).value),
        $('#word-hunt-input').checked
    ]);
}

class TeacherVocabularyWordEditorMethods {
    /** @this {any} */
    renderWords() {
        if (this.wordEditorSession && !this.isWordEditorCurrent()) this.closeModal({restoreFocus:false, render:false});
        const container = $('#words-container');
        container.innerHTML = '';
        const wordHuntRequired = this.isWordHuntRequired();
        const customWordHunt = this.isWordHuntCustomSelection();
        const showWordHuntSelection = !wordHuntRequired || customWordHunt;
        const wordHuntCount = this.getWordHuntWordCount();
        const filter = String($('#vocab-word-filter')?.value || '').trim().toLowerCase();
        const words = this.vocabSet.words
            .map((word, index) => ({ word, index }))
            .filter(({ word }) => {
                if (!filter) return true;
                return [
                    word.word,
                    word.definition,
                    word.part_of_speech
                ].some(value => String(value || '').toLowerCase().includes(filter));
            });

        if (wordHuntRequired && this.vocabSet.words.length > 0) {
            const summary = createElement('div', 'word-hunt-selection-summary');
            summary.innerHTML = customWordHunt ? `
                <div>
                    <strong>Word Hunt: ${wordHuntCount} of ${this.vocabSet.words.length} words</strong>
                    <span>Custom selection</span>
                </div>
                <button class="btn secondary-btn word-hunt-use-all-btn" type="button">Use All Words</button>
            ` : `
                <div>
                    <strong>Word Hunt: all ${this.vocabSet.words.length} words</strong>
                    <span>Required activity</span>
                </div>
                <button class="btn secondary-btn word-hunt-customize-btn" type="button">Customize</button>
            `;
            summary.querySelector('.word-hunt-customize-btn')?.addEventListener('click', () => {
                this.setWordHuntCustomSelection(true);
            });
            summary.querySelector('.word-hunt-use-all-btn')?.addEventListener('click', () => {
                this.setWordHuntCustomSelection(false);
            });
            container.appendChild(summary);
        }

        words.forEach(({ word, index }) => {
            const card = createElement('div', 'word-card');
            const isWordHunt = this.isWordHuntWord(word);
            const partOfSpeech = word.part_of_speech ? `<span class="pos-tag">${word.part_of_speech}</span>` : '';
            card.classList.toggle('word-hunt-selected', isWordHunt);
            card.classList.toggle('is-editing', this.wordEditorSession?.word === word);
            card.classList.toggle('word-hunt-controls-hidden', !showWordHuntSelection);
            card.innerHTML = `
                <div class="word-header">
                    <h3>${word.word}</h3>
                    ${partOfSpeech}
                </div>
                <p class="word-definition">${word.definition}</p>
                ${showWordHuntSelection ? `
                    <label class="word-hunt-card-toggle" title="Include this word in Word Hunt" aria-label="Include ${word.word} in Word Hunt">
                        <input type="checkbox" class="word-hunt-toggle" data-index="${index}" ${isWordHunt ? 'checked' : ''}>
                        <span>Word Hunt</span>
                    </label>
                ` : ''}
                <div class="actions">
                    <button class="btn text-btn edit-btn" data-index="${index}" aria-label="Edit ${word.word}"><i data-lucide="pencil"></i></button>
                    <button class="btn text-btn delete-btn" data-index="${index}" aria-label="Delete ${word.word}"><i data-lucide="trash-2"></i></button>
                </div>
            `;

            card.querySelector('.edit-btn').addEventListener('click', () => this.openWordModal(index));
            card.querySelector('.delete-btn').addEventListener('click', () => this.deleteWord(index));
            card.querySelector('.word-hunt-toggle')?.addEventListener('change', (event) => {
                if (wordHuntRequired) this.setWordHuntCustomSelection(true, { render: false });
                this.vocabSet.words[index].wordHunt = event.target.checked;
                this.renderWords();
                this.triggerAutoSave();
            });

            container.appendChild(card);
        });

        if (!this.vocabSet.words.length || !words.length) {
            const empty = createElement('div', 'vocab-words-empty');
            empty.innerHTML = !this.vocabSet.words.length ? `
                <i data-lucide="book-open"></i>
                <strong>No words yet</strong>
                <span>Add the first word to start building this vocabulary set.</span>
            ` : `
                <i data-lucide="search"></i>
                <strong>No matching words</strong>
                <span>Clear the search to see the full vocabulary list.</span>
            `;
            container.appendChild(empty);
        }

        this.updateVocabularyEditorSummary();
        this.renderVocabularyDataReadiness();
        this.refreshIcons();
    }

    /** @this {any} */
    getEnabledVocabularyActivityIds(vocab = this.vocabSet) {
        const flow = this.getActivityFlowConfig(vocab);
        return [...flow.required, ...flow.additional];
    }

    /** @this {any} */
    renderVocabularyDataReadiness() {
        const container = $('#vocab-data-readiness');
        if (!container) return;

        const issues = getVocabularyDataIssues({
            words: this.vocabSet?.words,
            enabledActivityIds: this.getEnabledVocabularyActivityIds()
        });
        this.closeVocabularyIssues();
        $('#vocab-issues')?.classList.toggle('hidden', !issues.length);
        const count = $('#vocab-issues-count');
        if (count) count.textContent = issues.length ? `${issues.length} ${issues.length === 1 ? 'issue' : 'issues'}` : '';
        container.replaceChildren(...issues.map(issue => {
            const row = createElement('article', 'vocab-data-issue');
            row.dataset.issue = issue.id;
            const heading = createElement('h4');
            heading.textContent = issue.message;
            const detail = createElement('p');
            detail.textContent = issue.detail;
            const action = createElement('button', 'btn text-btn');
            action.type = 'button';
            action.textContent = issue.wordIndex < 0 ? 'Add word' : 'Edit words';
            action.setAttribute('aria-label', `${action.textContent}: ${issue.message}`);
            action.addEventListener('click', () => {
                this.closeVocabularyIssues();
                $('#vocab-editor-tab-words')?.click();
                $('#vocab-word-filter').value = '';
                this.openWordModal(issue.wordIndex);
                if (this.wordEditorSession?.word === this.vocabSet.words[issue.wordIndex]) document.getElementById(issue.fieldId)?.focus();
            });
            row.append(heading, detail, action);
            return row;
        }));
    }

    /** @this {any} */
    closeVocabularyIssues({ restoreFocus = false } = {}) {
        $('#vocab-issues-panel')?.classList.add('hidden');
        $('#vocab-issues-button')?.setAttribute('aria-expanded', 'false');
        if (restoreFocus) $('#vocab-issues-button')?.focus();
    }

    /** @this {any} */
    isWordHuntRequired(vocab = this.vocabSet) {
        return this.getActivityFlowConfig(vocab).required.includes('illustration');
    }

    /** @this {any} */
    isWordHuntCustomSelection(vocab = this.vocabSet) {
        return vocab?.activitySettings?.wordHuntSelectionMode === 'custom';
    }

    /** @this {any} */
    getWordHuntWordCount(vocab = this.vocabSet) {
        const words = Array.isArray(vocab?.words) ? vocab.words : [];
        if (this.isWordHuntRequired(vocab) && !this.isWordHuntCustomSelection(vocab)) {
            return words.length;
        }
        return words.filter(word => this.isWordHuntWord(word)).length;
    }

    /** @this {any} */
    setWordHuntCustomSelection(enabled, options = {}) {
        if (!this.vocabSet.activitySettings) this.vocabSet.activitySettings = {};

        if (enabled) {
            this.vocabSet.activitySettings.wordHuntSelectionMode = 'custom';
            this.vocabSet.words.forEach(word => {
                if (word.wordHunt === undefined && word.word_hunt === undefined) {
                    word.wordHunt = true;
                }
            });
        } else {
            delete this.vocabSet.activitySettings.wordHuntSelectionMode;
            this.vocabSet.words.forEach(word => {
                word.wordHunt = true;
                delete word.word_hunt;
            });
        }

        if (options.render !== false) this.renderWords();
        this.triggerAutoSave();
        this.updateVocabularyEditorSummary();
    }

    /** @this {any} */
    prepareWordHuntWordsForSave(vocab = this.vocabSet) {
        if (!Array.isArray(vocab?.words)) return vocab;
        if (this.isWordHuntRequired(vocab) && !this.isWordHuntCustomSelection(vocab)) {
            vocab.words.forEach(word => {
                word.wordHunt = true;
                delete word.word_hunt;
            });
        }
        return vocab;
    }

    /** @this {any} */
    isWordHuntWord(word = {}) {
        if (this.isWordHuntRequired() && !this.isWordHuntCustomSelection()) {
            return true;
        }
        return word.wordHunt === true || word.wordHunt === 'true' || word.word_hunt === true;
    }

    /** @this {any} */
    openWordModal(index = -1) {
        if (!this.vocabSet?.words || (index > -1 && !this.vocabSet.words[index])) return;
        if (this.wordEditorSession && wordEditorDraft() !== this.wordEditorSession.initialDraft
            && !confirm('Discard unsaved word changes and open another word?')) return;
        this.editingWordIndex = index;
        const modal = $('#word-modal');
        const title = $('#modal-title');

        // Reset fields
        $('#word-input').value = '';
        $('#pos-input').value = '';
        $('#def-input').value = '';
        $('#example-input').value = '';
        $('#difficulty-input').value = '1';
        $('#synonyms-input').value = '';
        $('#antonyms-input').value = '';
        $('#word-hunt-input').checked = false;
        $('#word-hunt-input').disabled = this.isWordHuntRequired() && !this.isWordHuntCustomSelection();
        $('#word-hunt-input').checked = $('#word-hunt-input').disabled;
        if (index > -1) {
            const word = this.vocabSet.words[index];
            title.textContent = 'Edit word';
            $('#word-input').value = word.word;
            $('#pos-input').value = word.part_of_speech || word.partOfSpeech || '';
            $('#def-input').value = word.definition;
            $('#example-input').value = word.example || '';
            $('#difficulty-input').value = String(word.difficulty === 2 ? 2 : 1);
            $('#synonyms-input').value = Array.isArray(word.synonyms) ? word.synonyms.join(', ') : String(word.synonyms || '');
            $('#antonyms-input').value = Array.isArray(word.antonyms) ? word.antonyms.join(', ') : String(word.antonyms || '');
            $('#word-hunt-input').checked = this.isWordHuntWord(word);
        } else {
            title.textContent = 'Add word';
        }

        const workspace = $('#teacher-editor-view > .vocab-editor-workspace');
        this.wordEditorSession = { vocabulary:this.vocabSet, word:index > -1 ? this.vocabSet.words[index] : null,
            generation:this.teacherVocabularyDocumentGeneration, current:this.createTeacherVocabularyOperationGuard?.() || (() => true),
            scrollTop:this.wordEditorSession?.scrollTop ?? workspace.scrollTop, initialDraft:wordEditorDraft() };
        $('#word-editor-error').textContent = '';
        modal.classList.remove('hidden');
        workspace.scrollTop = 0;
        this.renderWords();
        modal.querySelector('.word-editor-body').scrollTop = 0;
        $('#word-input').focus({preventScroll:true});
    }

    /** @this {any} */
    isWordEditorCurrent() {
        const session = this.wordEditorSession;
        return Boolean(session && session.vocabulary === this.vocabSet && session.generation === this.teacherVocabularyDocumentGeneration
            && session.current() && (!session.word || this.vocabSet.words.includes(session.word)));
    }

    /** @this {any} */
    closeModal({restoreFocus = true, render = true} = {}) {
        const session = this.wordEditorSession;
        const index = session?.word ? this.vocabSet.words.indexOf(session.word) : -1;
        this.wordEditorSession = null;
        this.editingWordIndex = -1;
        $('#word-modal')?.classList.add('hidden');
        $('#word-editor-error').textContent = '';
        if (render) this.renderWords();
        const workspace = $('#teacher-editor-view > .vocab-editor-workspace');
        if (workspace && session) workspace.scrollTop = session.scrollTop;
        if (restoreFocus) (index > -1 ? $(`#words-container .edit-btn[data-index="${index}"]`) || $('#vocab-word-filter') : $('#add-word-btn'))?.focus({preventScroll:true});
    }

    /** @this {any} */
    saveWord() {
        if (!this.isWordEditorCurrent()) { this.closeModal({restoreFocus:false}); return false; }
        this.editingWordIndex = this.wordEditorSession.word ? this.vocabSet.words.indexOf(this.wordEditorSession.word) : -1;
        const existingWord = this.editingWordIndex > -1
            ? this.vocabSet.words[this.editingWordIndex]
            : {};
        const newWord = buildVocabularyWord({
            existingWord,
            word: $('#word-input').value,
            partOfSpeech: $('#pos-input').value,
            definition: $('#def-input').value,
            example: $('#example-input').value,
            difficulty: $('#difficulty-input').value,
            synonyms: $('#synonyms-input').value,
            antonyms: $('#antonyms-input').value,
            wordHunt: this.isWordHuntRequired() && !this.isWordHuntCustomSelection()
                ? true
                : $('#word-hunt-input').checked
        });
        const validationError = validateVocabularyWord({
            draft: newWord,
            words: this.vocabSet.words,
            editingIndex: this.editingWordIndex,
            enabledActivityIds: this.getEnabledVocabularyActivityIds()
        });

        if (validationError) {
            $('#word-editor-error').textContent = validationError;
            $('#word-editor-error').focus();
            return false;
        }

        if (this.editingWordIndex > -1) {
            this.vocabSet.words[this.editingWordIndex] = newWord;
            this.wordEditorSession.word = newWord;
        } else {
            this.vocabSet.words.push(newWord);
        }

        this.closeModal();
        this.triggerAutoSave();
        return true;
    }

    /** @this {any} */
    deleteWord(index) {
        if (confirm('Are you sure you want to delete this word?')) {
            this.vocabSet.words.splice(index, 1);
            this.renderWords();
            this.triggerAutoSave();
        }
    }

}

export function installTeacherVocabularyWordEditorMethods(TeacherManager) {
    for (const name of Object.getOwnPropertyNames(TeacherVocabularyWordEditorMethods.prototype)) {
        if (name === 'constructor') continue;
        Object.defineProperty(
            TeacherManager.prototype,
            name,
            Object.getOwnPropertyDescriptor(TeacherVocabularyWordEditorMethods.prototype, name)
        );
    }
}
