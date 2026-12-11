import { node, action, iconAction, selectField } from './teacherAssignmentUi.js';
import { getActivityLabel } from './activityMetadata.js';
import { studentActivityWork, verifiedActivityComplete } from './teacherActivityWorkModel.js';
import { attemptTiming, capturedAnswerRows } from './teacherStudentInsightModel.js';
import { createStudentFeedbackEditor } from './teacherStudentFeedbackEditor.js';
import { readingReviewStatus } from './teacherStudentFeedbackModel.js';
import { createUniqueId } from './randomUtils.js';

const percent = value => value === null || value === undefined || value === '' || !Number.isFinite(Number(value)) ? '—' : `${Math.round(Number(value))}%`;

export function createStudentWorkDetail({ assignment, student, rows, settings, completions, feedback, repository,
    schoolYear, signal, isCurrent, onSaved, onClose, onSelectActivity, activity, drafts = new Map(), editorSessions = new Map() }) {
    const host = node('section', undefined, 'student-work-detail');
    const heading = node('h3', student.name);
    heading.id = createUniqueId('student-work-'); heading.tabIndex = -1;
    host.setAttribute('aria-labelledby', heading.id);
    const controls = node('div', undefined, 'student-work-detail-controls');
    controls.append(iconAction('Close student details', 'close', onClose));
    const header = node('div', undefined, 'student-work-detail-header');
    header.append(heading, controls);
    const notice = node('p'); notice.setAttribute('role', 'status');
    const summary = node('div', undefined, 'student-work-detail-summary');
    const work = node('div', undefined, 'student-work-detail-activities');
    host.append(header, notice, summary, work);
    const editors = new Map(), urls = new Set();
    let alive = true, selection = activity, detail, loadRequest = 0;
    const active = () => alive && isCurrent();
    const currentRows = () => rows.filter(row => row.studentId === student.studentId && row.activity);
    const currentFeedback = type => feedback.find(item => item.student_id === student.studentId && item.activity_type === type);
    function editor(type = '') {
        const responseRevision = assignment.kind === 'spark' && !type ? detail?.response?.revision
            ?? rows.find(row => row.studentId === student.studentId)?.responseRevision ?? null : null;
        const key = JSON.stringify([assignment.id, student.studentId, type]);
        let session = editorSessions.get(key);
        if (session && session.responseRevision !== responseRevision) {
            if (session.host.hasUnsavedChanges()) drafts.set(key, session.host.getDraft());
            editorSessions.delete(key); session = null;
        }
        if (!session) {
            session = {responseRevision};
            session.host = createStudentFeedbackEditor({repository, assignmentId:assignment.id, studentId:student.studentId,
                kind:assignment.kind, activityType:type, responseRevision, feedback:currentFeedback(type), draft:drafts.get(key),
                compact:true, isCurrent, onSaved:record => session.notify(record)});
            editorSessions.set(key,session);
        }
        session.notify = record => {
            const updated = onSaved(record);
            if (Array.isArray(updated)) rows = updated;
            drafts.delete(key); renderSummary();
        };
        editors.set(type,session.host);
        return session.host;
    }
    const inspector = node('section', undefined, 'student-work-inspector');
    const inspectorHeading = node('h4');
    const tabs = node('div', undefined, 'student-work-tabs');
    tabs.setAttribute('role', 'tablist'); tabs.setAttribute('aria-label', 'Student evidence');
    const target = node('section', undefined, 'student-work-evidence');
    target.id = createUniqueId('student-evidence-'); target.setAttribute('role', 'tabpanel');
    inspector.append(inspectorHeading, tabs, target); work.append(inspector);
    let selectedTab = assignment.kind === 'spark' ? 'response' : 'attempts';
    let inspectionOpened = Boolean(activity);
    const canLeave = () => true;
    const beforeUnload = event => {
        if ([...editors.values()].some(item => item.hasUnsavedChanges())) { event.preventDefault(); event.returnValue = ''; }
    };
    window.addEventListener('beforeunload', beforeUnload);
    function activities() {
        return studentActivityWork({settings: detail?.content?.activitySettings || settings, rows: currentRows(),
            completions: detail ? (detail.progress || []).filter(verifiedActivityComplete).map(item => item.activity_type)
                : Array.isArray(completions) ? completions.filter(item => item.user_id === student.studentId) : null,
            replacementCredits: detail?.replacementCredits || []});
    }
    function renderSummary() {
        summary.replaceChildren();
        if (assignment.kind === 'spark') {
            summary.append(node('span', detail?.response ? readingReviewStatus(detail.response, currentFeedback('')) : rows.find(row => row.studentId === student.studentId)?.status || 'No work submitted'));
            return;
        }
        const tasks = activities().filter(task => task.required);
        const known = Array.isArray((detail?.content?.activitySettings || settings)?.requiredActivities);
        if (!known) { summary.append(node('span', 'Progress unavailable')); return; }
        if (!tasks.length) { summary.append(node('span', 'No required activities')); return; }
        const inline = node('div', undefined, 'assignment-progress-inline');
        const bar = node('div', undefined, 'assignment-task-progress'); bar.setAttribute('role', 'img');
        bar.setAttribute('aria-label', tasks.map(task => getActivityLabel(task.activity) + ': ' + percent(task.progress) + ' work done').join('; '));
        for (const task of tasks) {
            const segment = node('span'); segment.dataset.state = task.status;
            segment.style.setProperty('--task-progress', (task.progress ?? 0) + '%');
            segment.title = getActivityLabel(task.activity) + ': ' + percent(task.progress) + ' work done'; bar.append(segment);
        }
        const overall = tasks.every(task => task.progress !== null) ? tasks.reduce((sum, task) => sum + task.progress, 0) / tasks.length : null;
        const percentage = node('span', percent(overall), 'assignment-progress-percentage');
        percentage.title = 'Work done in this assignment, not accuracy or a grade';
        inline.append(bar, percentage);
        const completed = node('span', tasks.filter(task => task.verified).length + '/' + tasks.length + ' complete', 'student-work-completed');
        completed.title = 'Verified activity completions. Replacement credit is shown separately.';
        summary.append(inline, completed);
    }
    function makeTable(labels, label) {
        const table = node('table', undefined, 'student-work-table'); table.setAttribute('aria-label', label);
        const head = node('thead'), row = node('tr'), body = node('tbody');
        for (const label of labels) { const cell = node('th', label); cell.scope = 'col'; row.append(cell); }
        head.append(row); table.append(head, body);
        return {table, body};
    }
    function renderActivities() {
        work.replaceChildren(); renderSummary();
        if (assignment.kind === 'spark') { renderInspector(); return; }
        const tasks = activities();
        const legend = node('div', undefined, 'student-work-legend');
        for (const [kind,label] of [['required','Required'],['optional','Optional']]) {
            if (tasks.some(task => task.required === (kind === 'required'))) {
                const key = node('span', label); key.dataset.requirement = kind; legend.append(key);
            }
        }
        const {table,body} = makeTable(['Activity','Work done','Accuracy','Status'], 'Activities for ' + student.name);
        table.querySelectorAll('th')[2].title = 'Accuracy on attempted work. Saved results may be from a best attempt.';
        for (const task of tasks) {
            const row = node('tr'); row.dataset.activity = task.activity; row.dataset.selected = String(selection === task.activity);
            row.dataset.requirement = task.required ? 'required' : 'optional';
            const name = node('th'); name.scope = 'row';
            const open = action(getActivityLabel(task.activity), () => {
                inspectionOpened = true; selection = task.activity; renderActivities(); onSelectActivity(task.activity);
            }); open.className = 'class-table-link'; open.setAttribute('aria-controls', target.id);
            name.append(open);
            open.setAttribute('aria-label', `${getActivityLabel(task.activity)}, ${task.required ? 'required' : 'optional'}`);
            open.title = `${getActivityLabel(task.activity)} · ${task.required ? 'Required' : 'Optional'}`;
            const status = task.verified ? 'Complete' : task.credit ? 'Replacement credit' : task.row ? 'In progress' : 'Not started';
            const state = node('td', status);
            if (task.credit) state.title = 'Credit from ' + (task.credit.sourceTitle || 'other assigned work') + '. No activity work inferred.';
            if (task.progress === 100 && !task.verified && !task.credit) state.title = 'Recorded work is done. Verified completion has not been recorded.';
            row.append(name, node('td', percent(task.progress)), node('td', percent(task.row?.accuracy)), state); body.append(row);
        }
        work.append(legend, table); renderInspector();
    }
    function renderInspector() {
        work.append(inspector);
        inspector.hidden = assignment.kind !== 'spark' && !inspectionOpened;
        if (inspector.hidden) return;
        inspectorHeading.textContent = assignment.kind === 'spark' ? 'Student response' : getActivityLabel(selection);
        const available = assignment.kind === 'spark' ? [['response','Response'],['notes','Teacher notes']]
            : [['attempts','Attempts'], ...(selection === 'illustration' ? [['evidence','Word Hunt evidence']] : []), ['notes','Teacher notes']];
        if (!available.some(([key]) => key === selectedTab)) selectedTab = available[0][0];
        tabs.replaceChildren();
        for (const [key,label] of available) {
            const button = action(label, () => { selectedTab = key; renderInspector(); tabs.querySelector('[aria-selected="true"]')?.focus(); });
            button.id = target.id + '-' + key; button.setAttribute('role','tab'); button.setAttribute('aria-controls',target.id);
            button.setAttribute('aria-selected',String(key === selectedTab)); button.tabIndex = key === selectedTab ? 0 : -1;
            tabs.append(button);
        }
        tabs.onkeydown = event => {
            if (!['ArrowLeft','ArrowRight','Home','End'].includes(event.key)) return;
            event.preventDefault();
            const index = available.findIndex(([key]) => key === selectedTab);
            selectedTab = available[event.key === 'Home' ? 0 : event.key === 'End' ? available.length - 1
                : (index + (event.key === 'ArrowRight' ? 1 : available.length - 1)) % available.length][0];
            renderInspector(); tabs.querySelector('[aria-selected="true"]')?.focus();
        };
        target.setAttribute('aria-labelledby', target.id + '-' + selectedTab);
        target.replaceChildren(); target.dataset.request = String(Number(target.dataset.request || 0) + 1);
        if (selectedTab === 'notes') {
            const type = assignment.kind === 'spark' ? '' : selection || '';
            const scope = selectField(target, 'Note for', 'note-scope', [['','Assignment'],...activities().map(task => [task.activity,getActivityLabel(task.activity)])]);
            scope.setAttribute('aria-label', 'Note for');
            scope.value = type;
            const note = node('div'); note.append(editor(type)); target.append(note);
            scope.addEventListener('change', () => note.replaceChildren(editor(scope.value)));
        } else if (selectedTab === 'response') renderReading();
        else if (selectedTab === 'evidence') void loadWordHunt(target);
        else void loadAttempts(selection, target);
    }
    const attemptPages = new Map();
    async function loadAttempts(type, target, offset = 0) {
        const request = String(Number(target.dataset.request || 0) + 1); target.dataset.request = request;
        const fresh = () => active() && target.isConnected && target.dataset.request === request;
        target.textContent = 'Loading attempts…';
        try {
            const key = JSON.stringify([type,offset]);
            const page = attemptPages.get(key) || await repository.studentAttempts(student.studentId, assignment.id, type, offset, {signal});
            if (!fresh()) return;
            attemptPages.set(key,page); target.replaceChildren();
            const {table,body} = makeTable(['Started','Accuracy','Active time','Result'], 'Recorded attempts');
            const answers = node('div',undefined,'student-work-answers');
            for (const attempt of page.attempts || []) {
                const row = node('tr'), start = node('th'); start.scope = 'row';
                const open = action(attempt.startedAt ? new Date(attempt.startedAt).toLocaleString() : 'Recorded attempt', () => showAttempt(attempt));
                open.className = 'class-table-link'; start.append(open);
                row.append(start,node('td',percent(attempt.accuracy)),node('td',attemptTiming(attempt).replace(' foreground time','').replace(' limit','')),
                    node('td',attempt.finishedAt ? 'Finished' : 'Started')); body.append(row);
            }
            function showAttempt(attempt) {
                answers.replaceChildren();
                const captured = capturedAnswerRows(type, attempt, detail?.content || {});
                if (captured.length) {
                    const evidence = makeTable(['Item','Student answer','Expected','Result'], 'Captured answers');
                    for (const answer of captured) {
                        const row = node('tr'), prompt = node('th',answer.prompt); prompt.scope = 'row';
                        row.append(prompt,node('td',answer.answer ?? 'Not captured'),node('td',answer.expected ?? '—'),
                            node('td',answer.correct === null ? '—' : answer.correct ? 'Correct' : 'Incorrect')); evidence.body.append(row);
                    }
                    answers.append(evidence.table);
                } else answers.append(node('p', 'Individual answers were not captured.'));
                if (attempt.captureQuality !== 'complete') answers.append(node('small', 'Partial evidence'));
                if (attempt.wasLate) answers.append(node('small', attempt.isLate ? 'Time limit exceeded' : 'Time limit excused'));
                answers.append(iconAction('Download saved evidence', 'download', () => {
                    const url = URL.createObjectURL(new Blob([JSON.stringify(attempt,null,2)],{type:'application/json'})); urls.add(url);
                    const link = node('a'); link.href = url; link.download = 'activity-attempt.json'; link.click();
                }));
            }
            const scroll = node('div',undefined,'student-work-attempt-list'); scroll.append(table);
            const pagination = node('div',undefined,'student-work-pagination'); pagination.append(node('span',page.total + ' attempts'));
            if (offset > 0) pagination.append(iconAction('Previous attempts', 'previous', () => void loadAttempts(type, target, offset - 20)));
            if (offset + (page.attempts?.length || 0) < page.total) pagination.append(iconAction('More attempts', 'next', () => void loadAttempts(type, target, offset + 20)));
            if (!page.attempts?.length) target.append(node('p','No attempts recorded.'));
            else { target.append(scroll,pagination,answers); showAttempt(page.attempts[0]); }
        } catch { if (fresh()) target.replaceChildren(node('span','Attempts unavailable. '),action('Retry attempts', () => void loadAttempts(type, target, offset))); }
    }
    async function loadWordHunt(target) {
        const request = String(Number(target.dataset.request || 0) + 1); target.dataset.request = request;
        const fresh = () => active() && target.isConnected && target.dataset.request === request;
        target.textContent = 'Loading Word Hunt evidence…';
        try {
            const units = await repository.readWordHuntEvidence(assignment.id, student.studentId, {signal});
            if (!fresh()) return;
            target.replaceChildren();
            const words = new Map(units.flatMap(unit => Object.entries(unit.work_data?.wordHunt || {})));
            if (!words.size) target.append(node('p', 'No saved Word Hunt evidence yet.'));
            for (const [word, entry] of words) {
                const article = node('article'); article.append(node('h4', word));
                for (const text of [entry.definition, entry.exampleOne, entry.exampleTwo]) if (text) article.append(node('p', text));
                target.append(article);
                if (!entry.imagePath) continue;
                const imageStatus = node('p', 'Loading image…'); article.append(imageStatus);
                try {
                    const blob = await repository.downloadWordHuntImage(entry.imagePath, {signal, isCurrent:fresh});
                    if (!fresh()) return;
                    if (!blob) { imageStatus.textContent = 'Image unavailable.'; continue; }
                    const url = URL.createObjectURL(blob); urls.add(url);
                    const image = node('img'); image.src = url; image.alt = `${word} Word Hunt image`; imageStatus.replaceWith(image);
                } catch { if (fresh()) imageStatus.textContent = 'Image could not be loaded.'; }
            }
        } catch { if (fresh()) target.replaceChildren(node('p', 'Word Hunt evidence could not be loaded.'), action('Retry Word Hunt evidence', () => void loadWordHunt(target))); }
    }
    function renderReading() {
        const row = rows.find(item => item.studentId === student.studentId);
        const response = detail?.response;
        const questions = detail?.content?.questions;
        if (response && Array.isArray(questions)) for (const question of questions) {
            const answer = response.answers?.[question.id];
            const value = answer === null || answer === undefined || answer === '' ? 'No answer recorded'
                : question.type === 'multiple_choice' && question.options?.[Number(answer)] !== undefined ? question.options[Number(answer)] : String(answer);
            const article = node('article'); article.append(node('h5', question.prompt || question.question || question.text || question.id), node('p', value)); target.append(article);
        }
        if (response?.response || row?.response) target.append(node('p', response?.response || row.response, 'teacher-assignment-response'));
        const evaluation = response?.evaluation;
        if (evaluation?.automaticTotal > 0) target.append(node('small', `${evaluation.correct ?? '—'}/${evaluation.automaticTotal} automatic answers correct`));
        else if (row && row.automaticTotal !== '' && row.automaticTotal !== undefined) target.append(node('small', `${row.score}/${row.automaticTotal} automatic answers correct`));
    }
    async function loadDetail() {
        if (!repository.studentInsight) return;
        const request = ++loadRequest;
        try {
            const result = await repository.studentInsight(student.studentId, Number(schoolYear), {signal});
            if (!active() || request !== loadRequest) return;
            detail = result.assignments?.find(item => item.id === assignment.id);
            if (!detail) { notice.textContent = 'Additional evidence unavailable'; return; }
            notice.textContent = '';
            renderActivities();
        } catch {
            if (active() && request === loadRequest) notice.replaceChildren(node('span', 'Additional evidence unavailable. '), action('Retry student evidence', () => void loadDetail()));
        }
    }
    renderActivities();
    void loadDetail();
    return {host, controls, heading, canLeave,
        selectActivity(type) {
            if (!type || selection === type) return;
            selection = type; inspectionOpened = true; renderActivities();
        },
        destroy() {
            alive = false; window.removeEventListener('beforeunload', beforeUnload);
            for (const [type, item] of editors) {
                const key = JSON.stringify([assignment.id, student.studentId, type]);
                if (item.hasUnsavedChanges()) drafts.set(key, item.getDraft()); else drafts.delete(key);
            }
            for (const url of urls) URL.revokeObjectURL(url);
            host.remove();
        }
    };
}
