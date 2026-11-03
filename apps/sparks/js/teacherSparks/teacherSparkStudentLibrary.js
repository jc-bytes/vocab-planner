import { formatShortDate } from './sparkSchedule.js';
import { createElement } from '../main.js';
import { schoolContext } from '../services/schoolContext.js';
import { calculateVocabularyPlacement } from '../services/schoolCalendar.js';
import { getAutomaticClassSparkLocation } from '../student/studentClassSparkModel.js';
import { renderClassSparkLibrary, renderSparkViewToggle } from '../student/studentClassSparkLibrary.js';

export async function renderTeacherSparkBrowser(owner, list) {
    void import('../../css/teacher-student-library.css');
    const request = owner.sparkBrowserGeneration = (owner.sparkBrowserGeneration || 0) + 1;
    const lifecycle = owner.weeklySparkLifecycleGeneration;
    const current = () => request === owner.sparkBrowserGeneration && lifecycle === owner.weeklySparkLifecycleGeneration && list.isConnected;
    list.classList.add('teacher-student-library');
    list.replaceChildren();
    const toolbar = createElement('div', 'teacher-library-browser-toolbar');
    const filter = createElement('select', 'teacher-spark-library-filter');
    filter.setAttribute('aria-label', 'Spark materials');
    for (const [value, label] of [['active', 'Active materials'], ['draft', 'Drafts'], ['archived', 'Archived']]) {
        const option = createElement('option', '', label); option.value = value; filter.append(option);
    }
    filter.value = owner.sparkBrowserFilter || 'active';
    filter.addEventListener('change', () => {
        owner.sparkBrowserFilter = filter.value; owner.sparkBrowserRoute = null;
        void renderTeacherSparkBrowser(owner, list);
    });
    const grade = createElement('select'); grade.setAttribute('aria-label', 'Spark grade');
    for (const [value, label] of [['all', 'All grades'], ...['6', '7', '8', '9'].map(value => [value, `Grade ${value}`])]) {
        const option = createElement('option', '', label); option.value = value; grade.append(option);
    }
    grade.value = owner.sparkBrowserGrade || 'all';
    grade.addEventListener('change', () => {
        owner.sparkBrowserGrade = grade.value; owner.sparkBrowserRoute = null;
        void renderTeacherSparkBrowser(owner, list);
    });
    const toggle = createElement('div', 'vocab-view-toggle segmented-control');
    toolbar.append(filter, grade, toggle);
    const root = createElement('div', 'teacher-spark-browser-body');
    list.append(toolbar, root);
    renderSparkViewToggle(owner.sparkBrowserMode || 'cards', mode => {
        owner.sparkBrowserMode = mode; void renderTeacherSparkBrowser(owner, list);
    }, false, toggle);
    const calendar = owner.getSchoolCalendar?.();
    const items = owner.weeklySparkItems.filter(spark => filter.value === 'active' ? spark.status !== 'archived' : spark.status === filter.value)
        .filter(spark => grade.value === 'all' || spark.targetGrades?.includes(grade.value))
        .map(spark => {
            const placement = calculateVocabularyPlacement(spark.scheduledDate, calendar);
            return { id: spark.id, title: spark.title, date: spark.scheduledDate || '2000-01-01',
                trimester: placement?.trimester || 'other', month: placement?.month || 'other', spark };
        }).sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
    if (!owner.sparkBrowserRoute && items.length) owner.sparkBrowserRoute = getAutomaticClassSparkLocation(items, calendar) || { all: true };
    const navigate = route => {
        if (route.sparkId) {
            const spark = owner.findSparkById(route.sparkId);
            void import('../teacherStudentPreview.js').then(({ previewTeacherSpark }) => {
                if (current()) previewTeacherSpark(spark, { isCurrent: current });
            });
        } else { owner.sparkBrowserRoute = route; void renderTeacherSparkBrowser(owner, list); }
    };
    const repository = {
        readAssignment: async id => ({ content: owner.findSparkById(id) }),
        listResponses: async () => []
    };
    await renderClassSparkLibrary(root, {
        items, route: owner.sparkBrowserRoute || { all: true }, navigate, repository, current,
        viewMode: owner.sparkBrowserMode || 'cards',
        getDateLabel: item => item.spark.scheduledDate ? formatShortDate(item.spark.scheduledDate) : 'No date',
        getStatus: item => owner.formatSparkStatusLabel(item.spark.status),
        emptyMessage: 'No Spark materials in this view.',
        decorateCard(card, item) {
            const wrapper = createElement('article', `teacher-material-item${owner.sparkBrowserMode === 'rows' ? ' teacher-material-row' : ''}`);
            const actions = createElement('div', 'teacher-material-actions');
            const button = (label, action) => {
                const node = createElement('button', 'btn secondary-btn', label); node.type = 'button';
                node.dataset.sparkAction = action; node.dataset.sparkId = item.id; actions.append(node);
            };
            button('Student preview', 'preview');
            button('Edit', 'edit');
            if (owner.publishMaterial && schoolContext.hasRole('teacher') && !owner.isAuthenticationDisabled()) button('Assign', 'assign');
            button('Duplicate', 'duplicate');
            if (item.spark.status !== 'archived') button('Archive', 'archive');
            const metadata = createElement('small', 'teacher-material-context', `${item.spark.targetGrades?.map(value => `Grade ${value}`).join(' · ') || 'All grades'} · ${item.spark.subjectSlug || 'Technology'}`);
            wrapper.append(card, metadata, actions); return wrapper;
        }
    });
    if (current()) owner.refreshIcons(list);
}
