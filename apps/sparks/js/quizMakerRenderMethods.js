import { $, createElement, escapeHtml } from './main.js';
import { renderQuizQuestionCard } from './quizMakerQuestionCardRenderer.js';
import Sortable from 'sortablejs';
import { preserveQuizScrollPosition } from './quizMakerScrollPosition.js';

class QuizMakerRenderMethods {
    /** @type {any} */ disposed;
    /** @type {any} */ meta;
    /** @type {any} */ questions;
    /** @type {any} */ sparkChoicesLoaded;
    /** @type {any} */ renderSectionComposer;
    /** @type {any} */ notifyStateChange;
    /** @type {any} */ regenerateQuizQuestion;
    /** @type {any} */ renderSparkChoices;
    /** @type {any} */ previewResizeObserver;

    resizeQuizPreview() {
        const container = $('#quiz-questions-list');
        if (!container?.parentElement) return;
        const parentWidth = container.parentElement.clientWidth || container.parentElement.offsetWidth;
        const documentWidth = 816;
        const scale = Math.min(1, Math.max(.1, (parentWidth - 48) / documentWidth));
        container.style.setProperty('--preview-scale', scale);
        container.style.setProperty('--preview-width', `${documentWidth * scale}px`);
    }

    observeQuizPreview() {
        if (typeof ResizeObserver !== 'function') return;
        const canvas = $('#quiz-questions-list')?.parentElement;
        if (!canvas) return;
        this.previewResizeObserver?.disconnect();
        this.previewResizeObserver = new ResizeObserver(() => {
            if (!this.disposed) this.resizeQuizPreview();
        });
        this.previewResizeObserver.observe(canvas);
    }

    renderEditor() {
        this.renderDocument({ editable: true });
        this.renderSectionComposer();
        this.notifyStateChange();
    }

    renderDocument({ editable = false } = {}) {
        const container = $('#quiz-questions-list');
        if (!container) return;
        const restoreScrollPosition = preserveQuizScrollPosition(container);
        this.destroyQuestionSortables();
        container.innerHTML = '';

        this.resizeQuizPreview();

        // Helper to create a new page
        const createPage = (pageIndex) => {
            const page = createElement('div', 'document-page');
            page.id = `page-${pageIndex}`;
            page.style.fontFamily = this.meta.fontFamily;
            page.classList.toggle('no-page-border', !this.meta.showBorder);
            if (pageIndex > 0) page.style.pageBreakBefore = 'always';
            container.appendChild(page);
            return page;
        };

        let currentPageIndex = 0;
        let currentPage = createPage(currentPageIndex);

        const appendToPage = (...elements) => {
            const occupied = currentPage.children.length > 0;
            currentPage.append(...elements);
            const pageBounds = currentPage.getBoundingClientRect();
            const pageStyle = window.getComputedStyle(currentPage);
            const scale = pageBounds.width / currentPage.offsetWidth;
            const bottomInset = parseFloat(pageStyle.paddingBottom) + parseFloat(pageStyle.borderBottomWidth);
            const contentBottom = pageBounds.top + (1056 - bottomInset) * scale;
            const last = elements.at(-1);
            if (occupied && last.getBoundingClientRect().bottom > contentBottom + 0.5) {
                elements.forEach(element => element.remove());
                currentPageIndex++;
                currentPage = createPage(currentPageIndex);
                currentPage.append(...elements);
            }
        };

        // 1. Header
        const header = createElement('div', 'band');
        header.innerHTML = `
            <div class="logo">
                <img src="logo.jpeg" alt="Logo">
            </div>
            <div>
                <h3>${escapeHtml(this.meta.schoolName)}</h3>
                <h3>${escapeHtml(this.meta.title)}</h3>
                <div class="meta">
                    Teacher: <span id="teacher-name-field">${escapeHtml(this.meta.teacherName || 'Porfirio Rios')}</span>
                    • Grade: ${escapeHtml(this.meta.grade || '')}
                </div>
            </div>
            <div class="grade-note"></div>
        `;
        appendToPage(header);

        // Add listener for teacher name edit
        const teacherNameField = header.querySelector('#teacher-name-field');
        if (teacherNameField) {
            teacherNameField.addEventListener('blur', (e) => {
                this.meta.teacherName = e.target.textContent;
                const teacherInput = $('#quiz-teacher-input');
                if (teacherInput) teacherInput.value = this.meta.teacherName;
                this.notifyStateChange();
            });
        }

        // 2. Instructions
        if (this.meta.instructions) {
            const instr = createElement('div', 'doc-instructions');
            instr.innerHTML = `<h4>Instructions:</h4><p>${escapeHtml(this.meta.instructions)}</p>`;
            appendToPage(instr);
        }

        // 3. Student Info
        const infoRow = createElement('div', 'doc-info-row');
        infoRow.innerHTML = `
            <div class="doc-info-pill"><span class="doc-info-label">Name:</span></div>
            <div class="doc-info-pill"><span class="doc-info-label">Date:</span></div>
            <div class="doc-info-pill"><span class="doc-info-label">Grade:</span></div>
        `;
        appendToPage(infoRow);

        // 4. Rubric
        if (this.meta.rubric && this.meta.rubric.length > 0) {
            const rubricContainer = createElement('div', 'doc-rubric-grid');
            let rubricHTML = '';
            this.meta.rubric.forEach(r => {
                rubricHTML += `
                    <div class="doc-rubric-item">
                        <div class="rubric-title">${escapeHtml(r.title)}</div>
                        <div class="rubric-desc">${escapeHtml(r.desc)} <span class="rubric-pts">${escapeHtml(r.points)} pts</span></div>
                    </div>
                `;
            });
            const rubricTotal = this.meta.rubric.reduce((a, b) => a + b.points, 0);
            rubricHTML += `
                <div class="doc-rubric-total">
                    Total points. ${rubricTotal} pts.
                </div>
            `;
            rubricContainer.innerHTML = rubricHTML;
            appendToPage(rubricContainer);
        }

        // 5. Questions - Group by type and add section headers
        const questionsByType = this.groupQuestionsByType();
        let partNumber = 1;

        questionsByType.forEach(section => {
            // Add section header
            const sectionHeader = createElement('div', 'section-header');
            sectionHeader.style.cssText = `margin: 1.5rem 0 0.75rem 0; page-break-inside: avoid; break-inside: avoid; page-break-after: avoid;`;
            const sectionPoints = section.questions.reduce((total, question) => total + (parseInt(question.points) || 0), 0);
            const sectionPointsLabel = sectionPoints === 1 ? '1 pt' : `${sectionPoints} pts`;
            sectionHeader.innerHTML = `
                <h3 style="margin: 0 0 0.5rem 0; font-size: 12pt; font-weight: bold;">Part ${partNumber}: ${escapeHtml(section.title)}. ${escapeHtml(sectionPointsLabel)}</h3>
                <p style="margin: 0; font-size: 12pt; font-style: italic;">${escapeHtml(section.instructions)}</p>
            `;
            partNumber++;
            if (section.reading) {
                const passage = createElement('div', 'quiz-spark-passage');
                passage.textContent = section.reading;
                appendToPage(sectionHeader, passage);
            }

            // Add questions in this section
            section.questions.forEach((q, sectionIndex) => {
                const globalIndex = this.questions.indexOf(q);
                const qCard = this.renderQuestionCard(q, sectionIndex + 1, {
                    questionNumber: globalIndex + 1,
                    canMoveUp: globalIndex > 0,
                    canMoveDown: globalIndex < this.questions.length - 1
                }); // Use 1-based section numbering
                qCard.classList.add('doc-q-card');
                if (!editable) qCard.querySelector('.quiz-question-reorder')?.remove();
                qCard.dataset.globalIndex = globalIndex;
                qCard.dataset.index = globalIndex;
                qCard.querySelector('.quiz-question-move-up')?.addEventListener('click', () => {
                    this.moveQuestion(globalIndex, -1, 'up');
                });
                qCard.querySelector('.quiz-question-move-down')?.addEventListener('click', () => {
                    this.moveQuestion(globalIndex, 1, 'down');
                });
                qCard.querySelector('.quiz-question-regenerate')?.addEventListener('click', () => {
                    this.regenerateQuizQuestion(q.id);
                });
                qCard.querySelector('.quiz-question-remove')?.addEventListener('click', () => {
                    this.questions = this.questions.filter(question => question.id !== q.id);
                    this.renderEditor();
                    if (this.sparkChoicesLoaded) this.renderSparkChoices();
                });
                qCard.style.pageBreakInside = 'avoid';
                qCard.style.breakInside = 'avoid';
                if (sectionIndex === 0 && !section.reading) appendToPage(sectionHeader, qCard);
                else appendToPage(qCard);
            });
        });

        if (editable) this.setupQuestionSortables(container);
        this.updateTotalPoints();
        restoreScrollPosition();
    }

    groupQuestionsByType() {
        const sections = [];
        const typeMap = {
            'mc': { title: 'Multiple Choice', instructions: 'Choose the best answer for each question.' },
            'sata': { title: 'Select All That Apply', instructions: 'Select every correct answer. More than one answer may be correct.' },
            'tf': { title: 'True or False', instructions: 'Indicate whether the statement is true or false by writing T for True or F for False.' },
            'matching_section': { title: 'Matching', instructions: 'Match each term with its correct definition.' },
            'short': { title: 'Short Answer', instructions: 'Answer each question in complete sentences.' },
            'synonym': { title: 'Synonyms & Antonyms', instructions: 'Choose the synonym or antonym that best fits.' },
            'wordsearch': { title: 'Word Search', instructions: 'Find all the vocabulary words in the grid.' },
            'crossword': { title: 'Crossword Puzzle', instructions: 'Complete the crossword using the clues provided.' }
        };

        // Group consecutive questions of the same type
        let currentType = null;
        let currentSection = null;

        this.questions.forEach(q => {
            const qType = q.sourceType === 'spark' ? q.sectionId : q.type;
            if (qType !== currentType) {
                if (currentSection) {
                    sections.push(currentSection);
                }
                currentType = qType;
                currentSection = {
                    type: q.sourceType === 'spark' ? 'spark' : qType,
                    title: q.sourceType === 'spark' ? `${q.sparkSource.title} · Grade ${q.sparkSource.grade}` : typeMap[qType]?.title || 'Questions',
                    instructions: q.sourceType === 'spark' ? 'Answer the following questions about this Spark.' : typeMap[qType]?.instructions || 'Answer the following questions.',
                    reading: q.sparkReading || '',
                    questions: [q]
                };
            } else {
                currentSection.questions.push(q);
                if (!currentSection.reading && q.sparkReading) currentSection.reading = q.sparkReading;
            }
        });

        if (currentSection) {
            sections.push(currentSection);
        }

        return sections;
    }

    updateTotalPoints() {
        // Calculate total from questions
        const questionsTotal = this.questions.reduce((a, b) => a + b.points, 0);

        // Find and update the "Content" rubric item to match questions total
        const contentRubricItem = this.meta.rubric.find(r => r.title.toLowerCase().includes('content'));
        if (contentRubricItem) {
            contentRubricItem.points = questionsTotal;
        }

        // Calculate grand total from all rubric items (which now includes updated content)
        const grandTotal = this.meta.rubric.reduce((a, b) => a + b.points, 0);

        // Update the rubric total display in the document
        const rubricTotalElement = document.querySelector('.doc-rubric-total');
        if (rubricTotalElement) {
            rubricTotalElement.textContent = `Total points. ${grandTotal} pts.`;
        }

        // Update the content rubric item display if it exists
        const rubricItems = document.querySelectorAll('.doc-rubric-item');
        rubricItems.forEach(item => {
            const titleElement = item.querySelector('.rubric-title');
            if (titleElement && titleElement.textContent.toLowerCase().includes('content')) {
                const ptsElement = item.querySelector('.rubric-pts');
                if (ptsElement) {
                    ptsElement.textContent = `${questionsTotal} pts`;
                }
            }
        });
    }

    renderQuestionsList() {
        // Redundant in doc view
    }

    renderQuestionCard(q, index, reorder) {
        return renderQuizQuestionCard(q, index, reorder);
    }

    destroyQuestionSortables() {
        this.questionSortables?.forEach(sortable => sortable.destroy());
        this.questionSortables = [];
    }

    setupQuestionSortables(container) {
        if (this.disposed) return;
        const pages = Array.from(container.querySelectorAll('.document-page'));
        this.questionSortables = pages.map(page => Sortable.create(page, {
            group: 'quiz-maker-questions',
            animation: 150,
            forceFallback: true,
            fallbackTolerance: 3,
            draggable: '.doc-q-card',
            handle: '.quiz-question-drag-handle',
            ghostClass: 'quiz-question-ghost',
            chosenClass: 'quiz-question-chosen',
            dragClass: 'quiz-question-dragging',
            onEnd: () => this.commitQuestionOrderFromPreview(container)
        }));
    }

    commitQuestionOrderFromPreview(container) {
        const indexes = Array.from(container.querySelectorAll('.doc-q-card'), card => (
            Number.parseInt(card.dataset.index, 10)
        ));
        const hasCompleteOrder = indexes.length === this.questions.length
            && indexes.every(index => Number.isInteger(index) && index >= 0 && index < this.questions.length)
            && new Set(indexes).size === this.questions.length;
        if (hasCompleteOrder) {
            this.questions = indexes.map(index => this.questions[index]);
        }
        this.renderEditor();
    }

    moveQuestion(index, delta, preferredControl) {
        const targetIndex = index + delta;
        if (index < 0 || index >= this.questions.length || targetIndex < 0 || targetIndex >= this.questions.length) return;
        const [question] = this.questions.splice(index, 1);
        this.questions.splice(targetIndex, 0, question);
        this.renderEditor();

        const movedCard = document.querySelector(`#quiz-questions-list .doc-q-card[data-index="${targetIndex}"]`);
        const preferredButton = /** @type {HTMLElement | null} */ (movedCard?.querySelector(`.quiz-question-move-${preferredControl}:not(:disabled)`));
        const fallbackButton = /** @type {HTMLElement | null} */ (movedCard?.querySelector('.quiz-question-move-up:not(:disabled), .quiz-question-move-down:not(:disabled)'));
        const dragHandle = /** @type {HTMLElement | null} */ (movedCard?.querySelector('.quiz-question-drag-handle'));
        (preferredButton || fallbackButton || dragHandle)?.focus({ preventScroll: true });
    }
}

export function installQuizMakerRenderMethods(QuizMaker) {
    for (const name of Object.getOwnPropertyNames(QuizMakerRenderMethods.prototype)) {
        if (name === 'constructor') continue;
        Object.defineProperty(
            QuizMaker.prototype,
            name,
            Object.getOwnPropertyDescriptor(QuizMakerRenderMethods.prototype, name)
        );
    }
}
