import { schoolContext } from '../services/schoolContext.js';
import { openTeacherSparkPreviewTab } from '../teacherUnitPreviewTab.js';
export function bindTeacherSparksListeners(context) {
    const disposers = [];
    const listen = (element, type, handler) => {
        if (!element) return;
        element.addEventListener(type, handler);
        disposers.push(() => element.removeEventListener(type, handler));
    };

    context.queryAll('#spark-modal .close-modal').forEach(button => {
        listen(button, 'click', () => context.showSparksView());
    });
    listen(context.query('#add-spark-btn'), 'click', () => context.openSparkModal());
    listen(context.query('#spark-title-input'), 'input', event => {
        const heading = context.query('#spark-modal-title');
        if (heading) heading.textContent = event.target.value.trim() || 'New Spark';
    });
    listen(context.query('#save-spark-draft-btn'), 'click', () => context.saveSparkFromForm());
    listen(context.query('#preview-spark-tab-btn'), 'click', () => {
        try {
            const spark = context.readSparkForm('draft');
            const lifecycle = context.weeklySparkLifecycleGeneration;
            const generation = context.weeklySparkEditorGeneration;
            void openTeacherSparkPreviewTab(spark, { grade: context.sparkQuestionGrade, isCurrent: () => lifecycle === context.weeklySparkLifecycleGeneration && generation === context.weeklySparkEditorGeneration });
        } catch (error) {
            context.setSparkModalStatus(error.message || 'Could not open student preview.', 'error');
        }
    });
    listen(context.query('#add-spark-question-btn'), 'click', () => context.addSparkQuestion());
    listen(context.query('#spark-check-mode-input'), 'change', () => context.updateSparkCheckModeUi());
    listen(context.query('.spark-editor-tabs'), 'click', event => {
        const tab = event.target.closest('[data-spark-editor-tab]');
        if (tab) context.selectSparkEditorTab(tab.dataset.sparkEditorTab);
    });
    context.queryAll('[data-spark-question-grade]').forEach(input => {
        listen(input, 'change', () => context.selectSparkQuestionGrade(input.checked ? input.dataset.sparkQuestionGrade : context.sparkQuestionGrade));
    });
    listen(context.query('#spark-question-grade-tabs'), 'click', event => {
        const tab = event.target.closest('[data-spark-edit-grade]');
        if (tab) context.selectSparkQuestionGrade(tab.dataset.sparkEditGrade);
    });
    ['.spark-editor-tabs', '#spark-question-grade-tabs'].forEach(selector => {
        listen(context.query(selector), 'keydown', event => {
            if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
            const tabs = Array.from(event.currentTarget.querySelectorAll('[role="tab"]'));
            const index = tabs.indexOf(event.target);
            if (index < 0) return;
            event.preventDefault();
            const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1
                : (index + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
            const target = tabs[next];
            if (target.dataset.sparkEditorTab) context.selectSparkEditorTab(target.dataset.sparkEditorTab);
            else context.selectSparkQuestionGrade(target.dataset.sparkEditGrade);
            event.currentTarget.querySelectorAll('[role="tab"]')[next]?.focus();
        });
    });
    listen(context.query('#spark-question-builder'), 'click', (event) => {
        const button = event.target.closest('[data-remove-spark-question]');
        if (!button) return;
        context.removeSparkQuestion(Number(button.dataset.removeSparkQuestion));
    });
    listen(context.query('#spark-question-builder'), 'change', (event) => {
        const select = event.target.closest('[data-spark-question-type]');
        if (!select) return;
        const editor = select.closest('.spark-question-editor');
        const editors = context.queryAll('#spark-question-builder .spark-question-editor');
        context.changeSparkQuestionType(editors.indexOf(editor), select.value);
    });
    listen(context.query('#spark-form'), 'submit', (event) => {
        event.preventDefault();
        context.saveSparkFromForm(context.query('#spark-status-input')?.value || 'draft');
    });

    listen(context.query('#spark-library-list'), 'click', (event) => {
        const viewButton = event.target.closest('[data-spark-view]');
        if (viewButton) {
            context.selectSparkView(viewButton.dataset.sparkView);
            return;
        }

        const typeButton = event.target.closest('[data-spark-type-filter]');
        if (typeButton) {
            context.selectSparkTypeFilter(typeButton.dataset.sparkTypeFilter);
            return;
        }

        const monthButton = event.target.closest('[data-spark-month-shift]');
        if (monthButton) {
            context.shiftSparkMonth(Number(monthButton.dataset.sparkMonthShift) || 0);
            return;
        }

        const button = event.target.closest('[data-spark-action]');
        if (!button) return;
        const id = button.dataset.sparkId;
        const action = button.dataset.sparkAction;
        const spark = context.findSparkById(id);
        if (!spark) return;

        if (action === 'preview') {
            const lifecycle = context.weeklySparkLifecycleGeneration;
            void openTeacherSparkPreviewTab(spark, { isCurrent: () => lifecycle === context.weeklySparkLifecycleGeneration });
        } else if (action === 'edit') {
            context.openSparkModal(spark);
        } else if (action === 'assign' && schoolContext.hasRole('teacher') && context.publishMaterial && !context.isAuthenticationDisabled()) {
            Promise.resolve(context.publishMaterial({ kind: 'spark', materialId: spark.id })).catch(error => {
                context.feedback.error(error?.message || 'Could not open assignment publishing.');
            });
        } else if (action === 'duplicate') {
            context.openSparkModal(spark, { duplicate: true });
        } else if (action === 'archive') {
            context.archiveSpark(id);
        }
    });

    listen(context.query('#spark-library-list'), 'change', (event) => {
        const select = event.target.closest('[data-spark-month-select]');
        if (!select) return;
        context.selectSparkMonth(select.value);
    });

    return () => disposers.splice(0).forEach(dispose => dispose());
}
