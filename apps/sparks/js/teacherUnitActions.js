import { schoolContext } from './services/schoolContext.js';
import { openTeacherUnitPreviewTab } from './teacherUnitPreviewTab.js';

export function createTeacherUnitActions(owner, vocab, type) {
    const current = owner.createTeacherVocabularyOperationGuard?.() || (() => true);
    const actions = {
        previewLabel: 'Student preview (new tab)',
        onPreview: () => { if (current()) void openTeacherUnitPreviewTab(owner, vocab, type, current); },
        onEdit: () => { if (current()) owner.openTeacherVocabularyItem(vocab, type); }
    };
    if (type === 'cloud' && owner.libraryTopicState?.available) actions.onTopics = async () => {
        const { editLibraryTopics } = await import('./teacherLibraryTopics.js');
        if (current()) editLibraryTopics({ state: owner.libraryTopicState, kind: 'vocabulary', materialId: vocab.id,
            title: vocab.name, isCurrent: current, onSaved: () => owner.renderLibraryBrowser() });
    };
    if (type === 'cloud' && owner.hasLocalCopy?.(vocab.id)) {
        actions.contextLabel = 'Local copy available';
        actions.onReviewLocalCopy = () => {
            if (!current() || !confirm('Open the local copy for review? The cloud version may have changed. Editing or saving this copy can update the cloud version.')) return;
            if (current()) owner.openTeacherVocabularyItem({ id: vocab.id }, 'local-copy');
        };
    }
    if (type === 'cloud' && schoolContext.hasRole('teacher')) actions.onAssign = () => {
        if (current()) owner.openAssignmentPublisher({ materialId: vocab.id, kind: 'vocabulary' });
    };
    actions.deleteLabel = type === 'cloud' ? 'Archive' : 'Delete';
    if (type === 'local' || type === 'cloud') actions.onDelete = async () => {
        if (!current() || !confirm(type === 'cloud' ? `Archive vocabulary "${vocab.name}"? Published assignments and student work remain saved. Use Published assignments to withdraw work from selected classes.` : `Delete draft vocabulary "${vocab.name}"? This cannot be undone.`) || !current()) return;
        if (type === 'local') { owner.removeLocalVocab(vocab.id); if (current()) owner.loadLibrary(); }
        else if (await owner.deleteCloudVocab(vocab.id) && current()) owner.loadLibrary();
    };
    return actions;
}
