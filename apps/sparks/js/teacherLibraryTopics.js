import { normalizeLibraryTopics, materialTopicRecord } from './teacherLibraryTopicModel.js';
import { saveLibraryTopics } from './services/libraryTopicsRepository.js';
import { createAssignmentDialog, inputField, node } from './teacherAssignmentUi.js';
import { schoolSessionKey } from './services/schoolScope.js';
import { supabaseService } from './supabaseService.js';
import '../css/teacher-assignments.css';

export function editLibraryTopics({ state, kind, materialId, title, isCurrent, onSaved }) {
    const owner = schoolSessionKey(supabaseService.currentUser?.uid || supabaseService.currentUser?.id);
    const current = () => isCurrent() && owner === schoolSessionKey(supabaseService.currentUser?.uid || supabaseService.currentUser?.id);
    if (!state?.available || !current()) return;
    const record = materialTopicRecord(state.records, kind, materialId);
    const view = createAssignmentDialog(`Topics · ${title}`);
    const form = node('form');
    const input = inputField(form, 'Topics, separated by commas', 'topics');
    input.value = normalizeLibraryTopics(record?.topics).join(', ');
    input.maxLength = 744;
    const status = node('p'); status.setAttribute('role', 'status');
    const submit = node('button', 'Save topics', 'btn primary-btn'); submit.type = 'submit';
    form.append(status, submit); view.body.append(form); input.focus();
    form.addEventListener('submit', async event => {
        event.preventDefault();
        if (!current() || submit.disabled) return;
        const topics = normalizeLibraryTopics(input.value.split(','));
        if (topics.length > 12 || topics.some(topic => topic.length > 60)) {
            status.textContent = 'Use up to 12 topics, each no longer than 60 characters.'; return;
        }
        submit.disabled = true; status.textContent = 'Saving topics…';
        try {
            const saved = await saveLibraryTopics({ kind, materialId, topics, revision: record?.revision || 0 }, { isCurrent: current });
            if (!current() || !view.dialog.isConnected) return;
            state.records = state.records.filter(item => item !== record);
            state.records.push(saved);
            view.close(); onSaved();
        } catch (error) {
            if (current() && view.dialog.isConnected) status.textContent = error.message || 'Could not save topics. Try again.';
        } finally { submit.disabled = false; }
    });
}
