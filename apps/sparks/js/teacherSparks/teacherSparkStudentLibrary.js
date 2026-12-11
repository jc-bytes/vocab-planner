import { createElement } from '../main.js';
import { schoolContext } from '../services/schoolContext.js';
import { calculateVocabularyPlacement } from '../services/schoolCalendar.js';
import { filterLibraryItems, renderLibraryControls, renderLibraryEmpty } from '../teacherLibraryControls.js';
import { bindFloatingActionMenu } from '../ui/floatingActionMenu.js';
import { renderSparkViewToggle } from '../student/studentClassSparkLibrary.js';
import { createLibraryRow, createLibraryRowList } from '../learningLibraryView.js';
import { libraryTopicOptions, materialTopicRecord, matchesLibraryTopic } from '../teacherLibraryTopicModel.js';
import { renderLibraryTopicCovers, renderLibraryTopicNavigation, showLibraryTopicCovers } from '../teacherLibraryTopicView.js';

export async function renderTeacherSparkBrowser(owner, list) {
    void import('../../css/teacher-student-library.css');
    const request = owner.sparkBrowserGeneration = (owner.sparkBrowserGeneration || 0) + 1;
    const lifecycle = owner.weeklySparkLifecycleGeneration;
    const current = () => request === owner.sparkBrowserGeneration && lifecycle === owner.weeklySparkLifecycleGeneration && list.isConnected;
    list.classList.add('teacher-student-library');
    const state = owner.sparkSearchState ||= { status: 'all', query: '', grade: '', trimester: '' };
    const workspace = list.closest('#teacher-spark-library-panel') || list;
    if (!list.querySelector('.teacher-spark-browser-body')) {
        const body = createElement('div', 'teacher-spark-browser-body');
        if (workspace !== list) list.replaceChildren(body);
        else {
            const crumb = createElement('div', 'teacher-library-location teacher-spark-breadcrumb');
            const toolbar = createElement('div', 'teacher-library-control-row');
            toolbar.append(createElement('div', 'teacher-spark-search'), createElement('div', 'vocab-view-toggle segmented-control'));
            list.replaceChildren(crumb, toolbar, createElement('p', 'teacher-library-result-count'), body);
        }
    }
    const topics = owner.libraryTopicState || { records: [], available: false };
    const topicOptions = libraryTopicOptions(topics.records, 'spark', owner.weeklySparkItems.map(spark => spark.id));
    renderLibraryControls(workspace.querySelector('#teacher-spark-filters, .teacher-spark-search, .teacher-library-filters'), {
        state, statuses: [['all', 'All materials'], ['scheduled', 'Saved materials'], ['draft', 'Drafts'], ['archived', 'Archived']],
        topics: topicOptions, topicsAvailable: topics.available,
        onChange: () => { void renderTeacherSparkBrowser(owner, list); }
    });
    const root = list.querySelector('.teacher-spark-browser-body');
    const toggle = workspace.querySelector('.segmented-control');
    renderSparkViewToggle(owner.sparkBrowserMode || 'cards', mode => {
        owner.sparkBrowserMode = mode; void renderTeacherSparkBrowser(owner, list);
    }, false, toggle);
    const source = owner.weeklySparkItems.map(spark => {
        const placement = calculateVocabularyPlacement(spark.scheduledDate, owner.getSchoolCalendar?.());
        return { id: spark.id, title: spark.title, spark, trimester: placement?.trimester || 'other' };
    });
    const items = filterLibraryItems(source, state, {
        getTitle: item => item.title || '', getStatus: item => item.spark.status,
        getGrades: item => item.spark.targetGrades || ['6', '7', '8', '9'], getTrimester: item => item.trimester
    }).filter(item => !topics.available || matchesLibraryTopic(materialTopicRecord(topics.records, 'spark', item.id), state.topic))
        .sort((first, second) => first.title.localeCompare(second.title) || first.id.localeCompare(second.id));
    workspace.querySelector('.teacher-library-result-count').textContent = `${items.length} ${items.length === 1 ? 'material' : 'materials'}`;
    const navigate = route => {
        if (route.sparkId) {
            const spark = owner.findSparkById(route.sparkId);
            if (current() && spark) owner.openSparkModal(spark);
        }
    };
    const crumb = workspace.querySelector('#teacher-spark-breadcrumb, .teacher-spark-breadcrumb');
    const navigateTopic = topic => {
        if (!current()) return;
        state.topic = topic;
        if (!topic) state.query = '';
        void renderTeacherSparkBrowser(owner, list);
        const focus = topic ? crumb?.querySelector('.teacher-library-topic-back') : root.querySelector('.teacher-library-topic-cover');
        focus?.focus({ preventScroll: true });
    };
    renderLibraryTopicNavigation(crumb, { state: topics.available ? state : {}, onBack: () => navigateTopic('') });
    const topicCovers = showLibraryTopicCovers(state, topics.available, topicOptions);
    workspace.classList.toggle('teacher-library-topics-mode', topicCovers);
    root.replaceChildren();
    if (!items.length) { renderLibraryEmpty(root, 'No Spark materials match these filters.'); return; }
    if (topicCovers) {
        renderLibraryTopicCovers(root, { items, getRecord: item => materialTopicRecord(topics.records, 'spark', item.id), onSelect: navigateTopic });
        return;
    }
    const rows = owner.sparkBrowserMode === 'rows';
    const grid = rows ? createLibraryRowList(['Spark', 'Topics', 'Type', 'Questions', 'Status'])
        : createElement('div', 'vocab-grid trimester-vocab-grid student-spark-library-grid');
    for (const item of items) {
            const record = materialTopicRecord(topics.records, 'spark', item.id);
            const label = record?.topics?.join(' · ') || 'Unsorted';
            const gradeCounts = Object.values(item.spark.gradeQuestions || {}).map(value => Array.isArray(value) ? value.length : value ? 1 : 0);
            const questionCount = item.spark.questions?.length || (item.spark.question ? 1 : Math.max(0, ...gradeCounts));
            const card = rows ? createLibraryRow({ primary: item.title, cells: [label, owner.getSparkTypeLabel(item.spark.sparkType),
                String(questionCount), owner.formatSparkStatusLabel(item.spark.status)], icon: 'arrow-right' })
                : createElement('button', 'card option-card student-vocab-card student-spark-card student-spark-library-choice');
            card.type = 'button';
            if (!rows) {
                const copy = createElement('div', 'student-vocab-copy');
                copy.append(createElement('h3', '', item.title));
                card.append(copy, createElement('small', '', owner.formatSparkStatusLabel(item.spark.status)));
            }
            card.addEventListener('click', () => navigate({ sparkId: item.id }));
            const wrapper = createElement('article', `teacher-material-item${owner.sparkBrowserMode === 'rows' ? ' teacher-material-row' : ''}`);
            const actions = createElement('div', 'teacher-material-actions');
            const button = (label, action) => {
                const node = createElement('button', 'btn secondary-btn', label); node.type = 'button';
                node.dataset.sparkAction = action; node.dataset.sparkId = item.id; actions.append(node);
            };
            button('Student preview', 'preview');
            button('Edit', 'edit');
            if (topics.available) {
                const edit = createElement('button', 'btn secondary-btn', 'Topics'); edit.type = 'button';
                edit.addEventListener('click', async () => {
                    const { editLibraryTopics } = await import('../teacherLibraryTopics.js');
                    if (current()) editLibraryTopics({ state: topics, kind: 'spark', materialId: item.id,
                        title: item.title, isCurrent: current, onSaved: () => { void renderTeacherSparkBrowser(owner, list); } });
                });
                actions.append(edit);
            }
            if (owner.publishMaterial && schoolContext.hasRole('teacher') && !owner.isAuthenticationDisabled()) button('Assign', 'assign');
            const menu = createElement('div');
            const trigger = createElement('button', 'btn secondary-btn');
            trigger.setAttribute('aria-label', `More actions for ${item.title}`);
            button('Duplicate', 'duplicate');
            if (item.spark.status !== 'archived') { button('Archive', 'archive'); }
            menu.append(...actions.children);
            menu.setAttribute('aria-label', `Actions for ${item.title}`);
            menu.querySelectorAll('button').forEach(node => node.setAttribute('role', 'menuitem'));
            actions.append(trigger, menu); bindFloatingActionMenu({ trigger, menu });
            wrapper.append(card, actions); grid.append(wrapper);
    }
    root.append(grid);
    if (current()) {
        root.querySelector(':scope > .student-spark-breadcrumb')?.remove();
        owner.refreshIcons(workspace);
    }
}
