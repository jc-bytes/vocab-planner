import { $, createElement, refreshIcons } from './main.js';
import { openTeacherUnitPreviewTab } from './teacherUnitPreviewTab.js';
import { clampQuizSections, getQuizSectionCapacity, getQuizWords } from './quizMakerCapacity.js';
import { preserveQuizScrollPosition } from './quizMakerScrollPosition.js';

class QuizMakerComposerMethods {
    /** @this {any} */
    renderSectionComposer() {
        const list = $('#quiz-section-list');
        if (!list) return;
        const restoreScrollPosition = preserveQuizScrollPosition(list);
        clampQuizSections(this.vocabSet, this.quizSections);

        const addSectionBtn = $('#add-quiz-section-btn');
        if (addSectionBtn) {
            addSectionBtn.onclick = () => {
                this.flushSectionUpdates();
                const select = $('#quiz-section-type-select');
                const type = select?.value || 'mc';
                this.syncSectionsFromInputs();
                const section = this.createQuizSection(type);
                const capacity = getQuizSectionCapacity(this.vocabSet, section, this.quizSections);
                if (capacity === 0) return;
                section.count = Math.min(section.count, capacity);
                this.quizSections.push(section);
                this.renderSectionComposer();
                this.scheduleAutoGenerate(section.id);
            };
        }

        const generateBtn = $('#generate-questions-btn');
        if (generateBtn) {
            generateBtn.onclick = () => this.generateQuizFromSections();
        }

        list.innerHTML = this.quizSections.map((section, index) => {
            const config = this.sectionTypes[section.type];
            const extraControls = section.type === 'sata' ? `
                <label>
                    <span>Choices</span>
                    <input type="number" min="3" max="8" value="${section.choices || 5}" data-field="choices" aria-label="Section ${index + 1}: Choices">
                </label>
                <label>
                    <span>Correct</span>
                    <input type="number" min="2" max="5" value="${section.correct || 2}" data-field="correct" aria-label="Section ${index + 1}: Correct choices">
                </label>
            ` : '';

            return `
                <article class="quiz-section-card" data-section-id="${section.id}" aria-label="Section ${index + 1}: ${config.title}">
                    <div class="quiz-section-card-header">
                        <div class="quiz-section-heading">
                            <span class="quiz-section-number" aria-hidden="true">${index + 1}.</span>
                            <strong>${config.title}</strong>
                        </div>
                        <div class="quiz-section-actions">
                            <button type="button" class="btn text-btn quiz-section-regenerate" title="Regenerate this section" aria-label="Regenerate section ${index + 1}: ${config.title}"><i data-lucide="refresh-cw" aria-hidden="true"></i></button>
                            <button type="button" class="btn text-btn quiz-section-up" title="Move section up" aria-label="Move section up" ${index === 0 ? 'disabled' : ''}><i data-lucide="arrow-up" aria-hidden="true"></i></button>
                            <button type="button" class="btn text-btn quiz-section-down" title="Move section down" aria-label="Move section down" ${index === this.quizSections.length - 1 ? 'disabled' : ''}><i data-lucide="arrow-down" aria-hidden="true"></i></button>
                            <button type="button" class="btn text-btn quiz-section-remove" title="Remove section" aria-label="Remove section"><i data-lucide="trash-2" aria-hidden="true"></i></button>
                        </div>
                    </div>
                    <div class="quiz-section-fields">
                        <label>
                            <span class="quiz-count-label">${config.countLabel}<span class="quiz-count-limit" id="quiz-capacity-${section.id}"></span></span>
                            <input type="number" min="0" value="${section.count}" data-field="count" aria-label="Section ${index + 1}: ${config.countLabel}" aria-describedby="quiz-capacity-${section.id}">
                        </label>
                        <label>
                            <span>${config.pointsLabel}</span>
                            <input type="number" min="0" value="${section.points}" data-field="points" aria-label="Section ${index + 1}: ${config.pointsLabel}">
                        </label>
                        ${extraControls}
                    </div>
                    ${section.type === 'synonym' && getQuizWords(this.vocabSet, 'synonym').length === 0 ? '<p class="quiz-section-unavailable">Add synonyms or antonyms to the vocabulary to use this section.</p>' : ''}
                </article>
            `;
        }).join('');

        refreshIcons(list);
        this.updateSectionCapacityControls();

        list.querySelectorAll('input').forEach(input => {
            input.addEventListener('input', () => {
                this.syncSectionsFromInputs(input.closest('.quiz-section-card')?.dataset.sectionId);
                this.updateSectionCapacityControls();
                this.scheduleAutoGenerate(input.closest('.quiz-section-card')?.dataset.sectionId, input.dataset.field);
            });
        });

        list.querySelectorAll('.quiz-section-up').forEach(btn => {
            btn.addEventListener('click', () => {
                const id = btn.closest('.quiz-section-card')?.dataset.sectionId;
                this.moveQuizSection(id, -1);
            });
        });

        list.querySelectorAll('.quiz-section-regenerate').forEach(btn => {
            btn.addEventListener('click', () => {
                this.regenerateQuizSection(btn.closest('.quiz-section-card')?.dataset.sectionId);
            });
        });

        list.querySelectorAll('.quiz-section-down').forEach(btn => {
            btn.addEventListener('click', () => {
                const id = btn.closest('.quiz-section-card')?.dataset.sectionId;
                this.moveQuizSection(id, 1);
            });
        });

        list.querySelectorAll('.quiz-section-remove').forEach(btn => {
            btn.addEventListener('click', () => {
                this.flushSectionUpdates();
                this.syncSectionsFromInputs();
                const id = btn.closest('.quiz-section-card')?.dataset.sectionId;
                this.quizSections = this.quizSections.filter(section => section.id !== id);
                this.questions = this.questions.filter(question => question.sectionId !== id);
                this.renderEditor();
            });
        });
        restoreScrollPosition();
    }

    /** @this {any} */
    updateSectionCapacityControls() {
        document.querySelectorAll('.quiz-section-card').forEach(el => {
            const row = /** @type {HTMLElement} */ (el);
            const section = this.quizSections.find(item => item.id === row.dataset.sectionId);
            if (!section) return;
            const capacity = getQuizSectionCapacity(this.vocabSet, section, this.quizSections);
            /** @type {HTMLButtonElement} */ (row.querySelector('.quiz-section-regenerate')).disabled = Number(section.count) <= 0;
            const count = /** @type {HTMLInputElement} */ (row.querySelector('[data-field="count"]'));
            count.max = String(capacity);
            count.disabled = capacity === 0;
            if (count.value !== '') count.value = String(section.count);
            const note = row.querySelector('.quiz-count-limit');
            note.textContent = `Max ${capacity}`;
            if (section.type === 'sata') {
                const choices = /** @type {HTMLInputElement} */ (row.querySelector('[data-field="choices"]'));
                choices.max = String(Math.min(8, getQuizWords(this.vocabSet, 'sata').length));
                choices.disabled = capacity === 0;
                if (choices.value !== '') choices.value = String(section.choices);
                const correct = /** @type {HTMLInputElement} */ (row.querySelector('[data-field="correct"]'));
                correct.max = String(section.choices - 1);
                correct.disabled = capacity === 0;
                if (correct.value !== '') correct.value = String(section.correct);
            }
        });
        const select = $('#quiz-section-type-select');
        const add = $('#add-quiz-section-btn');
        if (!select || !add) return;
        Array.from(select.options).forEach(option => {
            const type = option.value;
            const capacity = getQuizSectionCapacity(this.vocabSet, { type }, this.quizSections);
            option.disabled = capacity === 0;
            option.textContent = `${this.sectionTypes[type].title} (${capacity})`;
        });
        if (select.selectedOptions[0]?.disabled) select.value = Array.from(select.options).find(option => !option.disabled)?.value || '';
        add.disabled = !select.value;
        select.onchange = () => { add.disabled = !select.value || select.selectedOptions[0]?.disabled; };
    }

    /** @this {any} */
    attachToolTabs() {
        const tabs = /** @type {HTMLElement[]} */ (Array.from(document.querySelectorAll('.quiz-tool-tab')));
        const panels = /** @type {HTMLElement[]} */ (Array.from(document.querySelectorAll('.quiz-tool-panel')));
        tabs.forEach(tab => {
            tab.onclick = () => {
                const target = tab.dataset.quizToolTab;
                tabs.forEach(item => item.classList.toggle('active', item === tab));
                panels.forEach(panel => {
                    panel.classList.toggle('active', panel.dataset.quizToolPanel === target);
                });
                if (target === 'sparks') void this.loadSparkChoices();
            };
        });
    }

    /** @this {any} */
    attachGlobalListeners() {
        const closeEditor = () => {
            this.flushSectionUpdates();
            this.notifyStateChange();
            this.onClose();
        };
        const backBtn = $('#quiz-maker-back-btn');
        if (backBtn) backBtn.onclick = closeEditor;
        const closeBtn = $('#quiz-maker-close-btn');
        if (closeBtn) closeBtn.onclick = closeEditor;
        const wordBtn = $('#quiz-maker-word-btn');
        const previewBtn = $('#quiz-maker-preview-btn');
        if (previewBtn) previewBtn.onclick = () => {
            if (this.disposed) return;
            this.flushSectionUpdates();
            this.notifyStateChange();
            void openTeacherUnitPreviewTab({}, this.serializeState(), 'printable-quiz', () => !this.disposed);
        };
        if (wordBtn) {
            wordBtn.onclick = () => this.exportAsWord();
        }

        this.renderSectionComposer();
        this.attachToolTabs();
        this.attachSparkControls?.();

        // Meta inputs
        $('#quiz-title-input').value = this.meta.title;
        const editorTitle = $('#quiz-editor-title');
        if (editorTitle) editorTitle.textContent = this.meta.title || 'Quiz';
        $('#quiz-title-input').oninput = (e) => {
            this.meta.title = e.target.value;
            if (editorTitle) editorTitle.textContent = this.meta.title || 'Quiz';
            this.renderEditor();
        };

        $('#quiz-instructions-input').value = this.meta.instructions || 'This is an individual summative activity. This sheet must be filled out in pen (black or blue). Follow the instructions given by the teacher, stay seated and focused on your activity at all times during this assignment.';
        $('#quiz-instructions-input').oninput = (e) => {
            this.meta.instructions = e.target.value;
            this.renderEditor();
        };

        // New Settings
        $('#quiz-school-input').value = this.meta.schoolName;
        $('#quiz-school-input').oninput = (e) => {
            this.meta.schoolName = e.target.value;
            this.renderEditor();
        };

        const teacherInput = $('#quiz-teacher-input');
        if (teacherInput) {
            teacherInput.value = this.meta.teacherName;
            teacherInput.oninput = (e) => {
                this.meta.teacherName = e.target.value;
                this.renderEditor();
            };
        }

        const gradeInput = $('#quiz-grade-input');
        if (gradeInput) {
            gradeInput.value = this.meta.grade;
            gradeInput.oninput = (e) => {
                this.meta.grade = e.target.value;
                this.renderEditor();
            };
        }

        $('#quiz-border-toggle').checked = this.meta.showBorder;
        $('#quiz-border-toggle').onchange = (e) => {
            this.meta.showBorder = e.target.checked;
            this.renderEditor();
        };

        $('#quiz-font-select').value = this.meta.fontFamily;
        $('#quiz-font-select').onchange = (e) => {
            this.meta.fontFamily = e.target.value;
            this.renderEditor();
        };

        $('#edit-rubric-btn').onclick = () => this.editRubric();
    }

    /** @this {any} */
    editRubric() {
        if (this.disposed) return;
        const escapeHtml = (value = '') => String(value)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');

        const modalHtml = `
            <div id="rubric-modal" class="rubric-modal-backdrop">
                <div class="rubric-modal-panel" role="dialog" aria-modal="true" aria-labelledby="rubric-modal-title">
                    <div class="rubric-modal-header">
                        <div>
                            <p class="rubric-modal-eyebrow">Rubric</p>
                            <h3 id="rubric-modal-title">Edit Rubric</h3>
                        </div>
                    </div>
                    <div id="rubric-rows" class="rubric-modal-rows">
                        ${this.meta.rubric.map(r => `
                            <div class="rubric-row-edit">
                                <div class="rubric-row-top">
                                    <label>
                                        <span>Criterion</span>
                                        <input type="text" value="${escapeHtml(r.title)}" class="r-title" placeholder="Criterion title">
                                    </label>
                                    <label class="rubric-points-field">
                                        <span>Pts</span>
                                        <input type="number" value="${parseInt(r.points) || 0}" class="r-points" placeholder="0" min="0">
                                    </label>
                                </div>
                                <label>
                                    <span>Description</span>
                                    <textarea class="r-desc" placeholder="Description" rows="2">${escapeHtml(r.desc || '')}</textarea>
                                </label>
                            </div>
                        `).join('')}
                    </div>
                    <div class="rubric-modal-footer">
                        <button id="close-rubric-btn" class="btn text-btn" type="button">Cancel</button>
                        <button id="save-rubric-btn" class="btn primary-btn" type="button">Save</button>
                    </div>
                </div>
            </div>
        `;
        const el = createElement('div');
        el.innerHTML = modalHtml;
        document.body.appendChild(el);
        this.rubricOverlays.add(el);

        const removeOverlay = () => {
            this.rubricOverlays.delete(el);
            el.remove();
        };

        el.querySelector('#close-rubric-btn').onclick = removeOverlay;
        el.querySelector('#save-rubric-btn').onclick = () => {
            if (this.disposed) {
                removeOverlay();
                return;
            }
            const rows = el.querySelectorAll('.rubric-row-edit');
            const newRubric = [];
            rows.forEach(row => {
                const title = row.querySelector('.r-title').value;
                const desc = row.querySelector('.r-desc').value;
                const points = parseInt(row.querySelector('.r-points').value) || 0;
                if (title.trim()) {
                    newRubric.push({ title, desc, points });
                }
            });
            this.meta.rubric = newRubric;
            removeOverlay();
            this.renderEditor();
        };
    }
}

export function installQuizMakerComposerMethods(QuizMaker) {
    for (const name of Object.getOwnPropertyNames(QuizMakerComposerMethods.prototype)) {
        if (name === 'constructor') continue;
        Object.defineProperty(
            QuizMaker.prototype,
            name,
            Object.getOwnPropertyDescriptor(QuizMakerComposerMethods.prototype, name)
        );
    }
}
