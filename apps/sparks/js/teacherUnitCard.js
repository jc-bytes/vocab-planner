import { schoolContext } from './services/schoolContext.js';
import { createElement } from './main.js';
import { createVocabularyCard, formatVocabularyCardTitle, formatVocabularyCardDescription } from './vocabularyCardView.js';

export function createTeacherUnitCard(owner, vocab, type) {
    const wrapper = createElement('article', 'teacher-material-item');
    const sessionCurrent = owner.createTeacherVocabularyOperationGuard?.() || (() => true);
    const preview = async () => {
        const navigation = owner.captureTeacherNavigation?.();
        const isCurrent = () => sessionCurrent() && (!navigation || owner.isTeacherNavigationCurrent(navigation));
        const { previewTeacherUnit } = await import('./teacherStudentPreview.js');
        if (isCurrent()) previewTeacherUnit(owner, vocab, type, isCurrent);
    };
    const face = createVocabularyCard.call({
        sm: { subjects: owner.getSubjects() },
        vocabularyData: { loadVocabulary: preview },
        formatVocabularyCardTitle,
        formatVocabularyCardDescription,
        formatVocabularyPurpose: () => owner.getTeacherVocabularyPurpose(vocab, type) || 'Unit',
        getVocabularyPurposeClass: () => `is-${String(vocab.purpose || 'unit').toLowerCase().replace(/[^a-z-]/g, '')}`,
        formatVocabularyScheduleLabel: () => owner.formatVocabPlacementLabel(vocab),
        getVocabularyRequiredProgress: () => ({ completed: 0, total: 0, percent: 0, ariaLabel: 'Student preview' })
    }, vocab);
    face.setAttribute('aria-label', `Student preview: ${formatVocabularyCardTitle(vocab)}`);
    face.querySelector('.student-vocab-progress-percent').textContent = '';
    const count = owner.getTeacherVocabularyWordCount(vocab);
    const summary = face.querySelector('.student-vocab-required-progress');
    summary.replaceChildren(createElement('span', '', `${count ? `${count} words · ` : ''}${({ remote: 'Repository material', local: 'Draft', cloud: 'Saved material' })[type] || 'Unit'}`));
    wrapper.append(face);
    const actions = createElement('div', 'teacher-material-actions');
    const button = (text, className, handler) => {
        const node = createElement('button', `btn secondary-btn ${className}`, text);
        node.type = 'button';
        if (handler) node.addEventListener('click', handler);
        actions.append(node);
    };
    button('Student preview', 'preview-vocab-btn', preview);
    button('Edit', 'edit-vocab-btn', () => { if (sessionCurrent()) owner.openTeacherVocabularyItem(vocab, type); });
    if (type === 'cloud' && schoolContext.hasRole('teacher')) button('Assign', 'assign-vocab-btn', () => { if (sessionCurrent()) owner.openAssignmentPublisher({ materialId: vocab.id, kind: 'vocabulary' }); });
    if (type === 'local' || type === 'cloud') button('Delete', 'delete-vocab-btn', async () => {
        if (!sessionCurrent() || !confirm(`Delete ${type === 'cloud' ? 'cloud' : 'draft'} vocabulary "${vocab.name}"? This cannot be undone.`)) return;
        if (type === 'local') { owner.removeLocalVocab(vocab.id); if (sessionCurrent()) owner.loadLibrary(); }
        else if (await owner.deleteCloudVocab(vocab.id) && sessionCurrent()) owner.loadLibrary();
    });
    wrapper.append(actions);
    return wrapper;
}
