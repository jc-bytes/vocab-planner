import { filterLibraryItems, renderLibraryControls, renderLibraryEmpty } from '../teacherLibraryControls.js';
import { $ } from '../main.js';
import { libraryTopicOptions, materialTopicRecord, matchesLibraryTopic } from '../teacherLibraryTopicModel.js';
import { renderLibraryTopicCovers, renderLibraryTopicNavigation, showLibraryTopicCovers } from '../teacherLibraryTopicView.js';
import {
    createVocabularyBreadcrumbButton,
    createVocabularyChoiceCard,
    renderTeacherVocabularyHierarchy,
    renderVocabularyBreadcrumb,
    renderVocabularyGradePicker,
    renderVocabularyMonthPicker,
    renderVocabularySubjectPicker,
    renderVocabularyTrimesterPicker
} from './teacherVocabularyHierarchy.js';

function createLibraryBrowserOptions(owner, container) {
    const current = owner.createTeacherVocabularyOperationGuard();
    return {
        container,
        breadcrumbHost: $('#teacher-vocab-breadcrumb') || container,
        items: owner.libraryItems || [],
        drilldown: owner.libraryDrilldown,
        getViewMode: drilldown => owner.getTeacherVocabularyViewMode(drilldown),
        resetDrilldown: () => owner.resetLibraryDrilldown(),
        filterItems: drilldown => owner.getTeacherVocabularyItemsForDrilldown(drilldown),
        onNavigate: drilldown => {
            if (!current()) return;
            owner.libraryDrilldown = drilldown;
            owner.updateVocabularyRoute();
            owner.renderLibraryBrowser();
            owner.refreshIcons();
        },
        renderRows: (target, items) => owner.renderTeacherVocabularyRows(target, items),
        renderAssignments: (target, items) => {
            if (owner.getTeacherVocabularyViewMode() === 'rows') {
                owner.renderTeacherVocabularyRows(target, items);
                return;
            }
            const grid = document.createElement('div');
            grid.className = 'vocab-grid trimester-vocab-grid teacher-assignment-grid';
            items
                .slice().sort((itemA, itemB) => owner.compareTeacherVocabularyRowOrder(itemA, itemB))
                .forEach(({ vocab, type }) => owner.createLibraryCard(grid, vocab, type));
            target.appendChild(grid);
        }
    };
}

export const teacherVocabularyBrowserViewMethods = {
    renderLibraryBrowser(container = $('#library-list')) {
        if (!container || !this.createTeacherVocabularyOperationGuard()()) return;
        this.beginRender();
        this.renderGeneration++;
        const current = this.createTeacherVocabularyOperationGuard();
        void import('../../css/teacher-student-library.css').catch(error => {
            if (current()) console.warn('Could not load vocabulary styles', error);
        });
        container.classList.add('teacher-student-library');
        this.renderTeacherVocabularyViewControls();
        container.classList.remove('vocab-grid');
        container.classList.add('teacher-library-browser');
        container.innerHTML = '';
        const state = this.librarySearchState ||= { status: 'current', query: '', grade: '', trimester: '' };
        const topics = this.libraryTopicState || { records: [], available: false };
        const topicOptions = libraryTopicOptions(topics.records, 'vocabulary', this.libraryItems.filter(item => item.type === 'cloud').map(item => item.vocab.id));
        renderLibraryControls($('#teacher-library-filters'), { state,
            topics: topicOptions,
            topicsAvailable: topics.available, onChange: () => {
            if (container.isConnected && this.isBrowserCurrent()) this.renderLibraryBrowser();
        } });
        const items = filterLibraryItems(this.getTeacherVocabularyItemsForDrilldown(this.libraryDrilldown || {}), state, {
            getGrades: item => this.getVocabGrades(item.vocab),
            getTrimester: item => this.getTeacherTrimesterKey(item.vocab)
        }).filter(item => !topics.available || matchesLibraryTopic(item.type === 'cloud' ? materialTopicRecord(topics.records, 'vocabulary', item.vocab.id) : null, state.topic));
        const count = $('#teacher-library-result-count');
        if (count) count.textContent = `${items.length} ${items.length === 1 ? 'material' : 'materials'}`;
        container.classList.toggle('teacher-library-folders-rows', this.getTeacherVocabularyViewMode() === 'rows');
        const options = createLibraryBrowserOptions(this, container);
        options.items = items;
        options.filterItems = drilldown => this.getTeacherVocabularyItemsForDrilldown(drilldown).filter(item => items.includes(item));
        const breadcrumb = $('#teacher-vocab-breadcrumb');
        if (breadcrumb) breadcrumb.hidden = !this.libraryDrilldown?.subject;
        renderVocabularyBreadcrumb(this, options);
        const navigateTopic = topic => {
            if (!current()) return;
            state.topic = topic;
            if (!topic) state.query = '';
            this.renderLibraryBrowser(container);
            const focus = topic ? $('#teacher-vocab-breadcrumb .teacher-library-topic-back')
                : container.querySelector('.teacher-library-topic-cover');
            focus?.focus({ preventScroll: true });
        };
        const topicCovers = !this.libraryDrilldown?.subject && showLibraryTopicCovers(state, topics.available, topicOptions);
        container.closest('#teacher-dashboard-view')?.classList.toggle('teacher-library-topics-mode', topicCovers);
        if (!this.libraryDrilldown?.subject) renderLibraryTopicNavigation(breadcrumb, { state: topics.available ? state : {}, onBack: () => navigateTopic('') });
        if (!items.length) {
            renderLibraryEmpty(container, 'No materials match these filters. Clear filters or create a new vocabulary set.');
        } else if (topicCovers) {
            renderLibraryTopicCovers(container, { items,
                getRecord: item => item.type === 'cloud' ? materialTopicRecord(topics.records, 'vocabulary', item.vocab.id) : null,
                onSelect: navigateTopic });
        } else {
            options.renderAssignments(container, items);
        }
    },

    renderLibraryBreadcrumb(container, subject = null, grade = null, trimester = null, month = null) {
        renderVocabularyBreadcrumb(this, {
            ...createLibraryBrowserOptions(this, container),
            drilldown: { subject, grade, trimester, month }
        });
    },

    createLibraryBreadcrumbButton(label, onClick) {
        return createVocabularyBreadcrumbButton(label, onClick);
    },

    renderSubjectPicker(container, subjectGroups) {
        renderVocabularySubjectPicker(this, createLibraryBrowserOptions(this, container), subjectGroups);
    },

    renderGradePicker(container, selectedSubject, gradeGroups) {
        renderVocabularyGradePicker(this, createLibraryBrowserOptions(this, container), selectedSubject, gradeGroups);
    },

    renderTrimesterPicker(container, selectedSubject, selectedGrade, trimesterGroups) {
        renderVocabularyTrimesterPicker(
            this,
            createLibraryBrowserOptions(this, container),
            selectedSubject,
            selectedGrade,
            trimesterGroups
        );
    },

    renderMonthPicker(container, selectedSubject, selectedGrade, selectedTrimester, monthGroups) {
        renderVocabularyMonthPicker(
            this,
            createLibraryBrowserOptions(this, container),
            selectedSubject,
            selectedGrade,
            selectedTrimester,
            monthGroups
        );
    },

    renderAssignmentPicker(container, selectedSubject, selectedGrade, selectedTrimester, selectedMonth, vocabItems) {
        const options = createLibraryBrowserOptions(this, container);
        renderVocabularyBreadcrumb(this, {
            ...options,
            drilldown: {
                subject: selectedSubject,
                grade: selectedGrade,
                trimester: selectedTrimester,
                month: selectedMonth
            }
        });
        options.renderAssignments(container, vocabItems);
    },

    createLibraryChoiceCard(options) {
        return createVocabularyChoiceCard(options);
    }
};
