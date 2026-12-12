import { createLibraryRowList, createLibraryRow } from './learningLibraryView.js';
import { bindFloatingActionMenu } from './ui/floatingActionMenu.js';
import { assignmentListTab, loadAssignmentReviewQueue } from './teacherAssignmentReviewQueue.js';
import { schoolContext } from './services/schoolContext.js';
import { assignmentTrimester, assignmentTrimesterLabel, assignmentTrimesterOptions } from './assignmentTrimester.js';
import { classroomRepository } from './services/classroomRepository.js';
import { node, action, iconAction, selectField, createAssignmentDialog } from './teacherAssignmentUi.js';
import { assignmentResultRows, assignmentStatus, vocabularyStudentRows } from './teacherAssignmentResults.js';
import { openPublishedMaterial } from './teacherPublishedMaterial.js';
import { getActivityLabel } from './activityMetadata.js';
import { createUniqueId } from './randomUtils.js';
import { createTeacherNoteButton, createStudentFeedbackEditor, updateTeacherNoteButton } from './teacherStudentFeedbackEditor.js';
import { openAssignmentExport } from './teacherAssignmentExport.js';
import { createStudentWorkDetail } from './teacherStudentWorkDetail.js';
import '../css/teacher-assignments.css';
import '../css/classrooms.css';
import '../css/compact-workspace-table.css';
import { createClassWorkspaceLoading } from './classWorkspaceLoading.js';
import { compactFilter, sortAssignments, assignmentDate, assignmentWhen, assignmentSortOptions, assignmentTypeOptions } from './compactAssignmentControls.js';
import '../css/teacher-student-feedback.css';
import '../css/teacher-class-progress.css';
import { mountAssignmentLearningSettings } from './teacherLearningResultsSettings.js';
import { mountTeacherLearningResults } from './teacherLearningResults.js';

/** @param {any} options */
export function createTeacherAssignmentsWorkspace({ root, getUserId, getSessionKey = getUserId, repository = classroomRepository, onNavigate, onReturn, onPublish, reviewOnly = false, getSchoolCalendar = async () => null }) {
    let generation = 0, destroyed = false, controller, dialog, learningSettings, learningReport;
    /** @type {Record<string, any>} */
    let context = { mode: 'assignments' };
    let studentFilter = '', stateOwner, restoreTabFocus = false;
    const defaults = () => ({ search: '', trimester: 'all', type: 'all', sort: 'release-desc', offset: 0, listTab: reviewOnly ? 'needs-review' : 'current' });
    let listState = defaults();
    const statesByClass = new Map();
    const detailDrafts = new Map(), rosterStates = new Map();
    let detailView, selectStudent, mountedAssignment, mountedClass, lastSelectedStudent;
    const current = (id, owner) => !destroyed && id === generation && owner === getSessionKey();
    function navigate(next) {
        if (detailView && (next.studentId !== context.studentId || next.tab !== context.tab) && !detailView.canLeave()) return;
        const destination = { ...(context.returnTo ? {returnTo:context.returnTo} : {}),
            ...(context.returnTo === 'students' ? {originStudentId:context.originStudentId,progressContext:context.progressContext,gradebookContext:context.gradebookContext} : {}),
            ...(next.assignmentId && next.assignmentId === context.assignmentId ? {studentId:context.studentId,activity:context.activity} : {}), ...next };
        if (!next.assignmentId && Object.hasOwn(next, 'assignmentId')) { delete destination.studentId; delete destination.activity; }
        if (onNavigate) onNavigate(destination); else show(destination);
    }
    function closeDialog() { dialog?.close(); dialog = null; }
    /** @param {Record<string, any>} [next] */
    async function show(next = {}) {
        if (destroyed) return;
        const { refresh = false, ...destination } = next;
        if (!refresh && stateOwner === getSessionKey() && selectStudent && mountedAssignment === destination.assignmentId
            && mountedClass === destination.classId && (destination.tab || 'student-work') === 'student-work') {
            context = { mode: 'assignments', ...destination };
            selectStudent();
            return;
        }
        learningSettings?.destroy();learningSettings=null;learningReport?.destroy();learningReport=null;
        detailView?.destroy(); detailView = null; selectStudent = null;
        context = { mode: 'assignments', ...destination }; closeDialog(); controller?.abort(); controller = new AbortController();
        const id = ++generation, owner = getSessionKey(), { mode, classId, assignmentId } = context;
        const focusAfterShow = restoreTabFocus; restoreTabFocus = false;
        if (stateOwner !== owner) { statesByClass.clear(); detailDrafts.clear(); rosterStates.clear(); studentFilter = ''; stateOwner = owner; }
        const rosterState = rosterStates.get(assignmentId) || {search:'',review:'all'};
        studentFilter = rosterState.search;
        rosterStates.set(assignmentId, rosterState);
        const stateKey = classId || 'all';
        listState = statesByClass.get(stateKey) || defaults(); statesByClass.set(stateKey, listState);
        const validListTabs = reviewOnly ? ['current', 'needs-review', 'history'] : ['current', 'needs-review', 'scheduled', 'history'];
        const listTab = validListTabs.includes(context.listTab) ? context.listTab
            : !assignmentId && validListTabs.includes(context.tab) ? context.tab
            : mode === 'review' && !assignmentId ? 'needs-review' : listState.listTab;
        listState.listTab = listTab;
        root.classList.add('classrooms', 'assignment-workspace', 'teacher-student-library');
        root.classList.toggle('assignment-review-detail', Boolean(assignmentId));
        root.replaceChildren(node('h2', assignmentId ? 'Assignment' : 'Assignments', 'teacher-library-accessible-title'));
        function tabs(items, selected, onSelect, label) {
            const bar = node('div', undefined, 'data-tab-list activity-workflow-tabs secondary-tabs');
            bar.setAttribute('role', 'tablist'); bar.setAttribute('aria-label', label);
            for (const [key, text] of items) {
                const control = action(text, () => { restoreTabFocus = true; onSelect(key); });
                control.className = `data-tab-btn activity-workflow-tab secondary-tab${key === selected ? ' active secondary-tab--active' : ''}`;
                control.id = `assignment-tab-${key}`; control.setAttribute('role', 'tab');
                control.setAttribute('aria-selected', String(key === selected));
                control.setAttribute('aria-controls', 'assignment-panel'); control.tabIndex = key === selected ? 0 : -1;
                bar.append(control);
            }
            bar.addEventListener('keydown', event => {
                if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
                event.preventDefault(); const controls = [...bar.children], index = controls.indexOf(event.target);
                const next = event.key === 'Home' ? 0 : event.key === 'End' ? controls.length - 1
                    : (index + (event.key === 'ArrowRight' ? 1 : controls.length - 1)) % controls.length;
                controls[next].focus();
            });
            root.append(bar);
        }
        const status = node('p', '', 'inline-status'); status.setAttribute('role', 'status'); root.append(status);
        const loading = createClassWorkspaceLoading({ section: assignmentId ? 'results' : mode });
        root.setAttribute('aria-busy', String(Boolean(owner)));
        if (owner) root.append(loading);
        if (!owner) { status.textContent = 'Sign in to see your assignments.'; return; }
        let studentWorkPanel = null;
        try {
            if (refresh) await repository.invalidateWorkspaceCache?.();
            if (!current(id, owner)) return;
            const [classes, assignments, calendar] = await Promise.all([
                repository.listClasses({ signal: controller.signal }), repository.listAssignments(classId, { signal: controller.signal }), getSchoolCalendar({ signal: controller.signal })
            ]);
            if (!current(id, owner)) return;
            const selectedClass = classes.find(c => c.id === classId);
            if (classId && !selectedClass) { status.textContent = 'This class is unavailable.'; return; }
            const classLabel = c => `${c.subject?.name || ''} · ${c.name} · ${c.school_year}${c.archived ? ' · Archived' : ''}`;
            function openDetails(assignment, ownClass) {
                if (!current(id, owner)) return;
                const details = { body: node('section'), footer: node('div', undefined, 'assignment-detail-actions') };
                const metadata = node('dl', undefined, 'assignment-details-metadata');
                const term = assignmentTrimester(assignment, calendar, ownClass.school_year, schoolContext.getSchool()?.timezone || 'UTC');
                for (const [label, value] of [['Class',classLabel(ownClass)],['Trimester',assignmentTrimesterLabel(term)],['Type',assignment.kind === 'spark' ? 'Spark' : 'Vocabulary'],['Available',assignmentDate(assignment.release_at)],['Due',assignmentDate(assignment.due_at)],['Responses close',assignmentDate(assignment.close_at)],['Status',assignmentStatus(assignment)]]) {
                    metadata.append(node('dt',label),node('dd',value));
                }
                details.body.append(metadata, node('p', 'This assignment uses the saved material published to this class. Editing Library does not change this copy.'));

                if (assignment.kind === 'vocabulary') details.footer.append(action('View vocabulary', () => {
                    if (!current(id, owner)) return;
                    closeDialog();
                    dialog = { close: openPublishedMaterial({ assignment, repository, signal: controller.signal, isCurrent: () => current(id, owner) }) };
                }));

                if (assignment.kind === 'vocabulary' && ownClass.canTeach === true) details.footer.append(action('Manage vocabulary publications', async () => {
                    if (!current(id, owner)) return;
                    const detail = await repository.readAssignment(assignment.id);
                    const { openVocabularyPublicationManager } = await import('./teacherVocabularyPublicationManager.js');
                    if (current(id, owner)) await openVocabularyPublicationManager({ materialId: detail.materialId, repository,
                        isCurrent: () => current(id, owner), onChanged: () => show(context) });
                }));

                if (!assignment.withdrawn && ownClass.canTeach === true) details.footer.append(action('Withdraw assignment', () => {
                            if (!current(id, owner)) return; closeDialog();
                            const confirm = createAssignmentDialog('Withdraw assignment', () => { dialog = null; }); dialog = confirm;
                            confirm.body.append(node('p', `Withdraw “${assignment.title}” from ${ownClass.name}? Students will no longer be able to open it. Saved results remain available to you.`));
                            const feedback = node('p'); feedback.setAttribute('role', 'status'); confirm.body.append(feedback);
                            const save = action('Withdraw assignment', async () => {
                                if (!current(id, owner) || save.disabled) return; save.disabled = true; feedback.textContent = 'Withdrawing… Closing this dialog does not cancel the request.';
                                try { await repository.withdrawAssignment(assignment.id); if (current(id, owner) && confirm.dialog.isConnected) { confirm.close(); await show(context); } }
                                catch (error) { if (current(id, owner) && confirm.dialog.isConnected) feedback.textContent = error.message || 'Could not withdraw assignment.'; }
                                finally { save.disabled = false; }
                            }, true); confirm.footer.append(save);
                }));
                return [details.body, details.footer];
            }
            if (assignmentId) {
                const getLearningOwner = () => current(id, owner) ? getUserId() : null;
                const assignment = assignments.find(a => a.id === assignmentId);
                if (!assignment) { status.textContent = 'This assignment is unavailable.'; return; }
                const ownClass = classes.find(c => c.id === assignment.class_id);
                if (!ownClass) { status.textContent = 'This class is unavailable.'; return; }
                const heading = node('div', undefined, 'assignment-detail-heading');
                heading.dataset.workType = assignment.kind;
                if (onReturn && ['classwork','students'].includes(context.returnTo)) heading.append(iconAction(
                    context.returnTo === 'classwork' ? 'Back to Classwork' : 'Back to student', 'previous', () => {
                        if (!detailView || detailView.canLeave()) onReturn(context);
                    }));
                if (!['classwork','students'].includes(context.returnTo)) {
                    const back = iconAction(reviewOnly ? 'All reviews' : 'Back to assignments', 'previous', () => navigate({ mode: 'assignments', classId, tab: listTab }));
                    heading.append(back);
                }
                heading.append(node('h3', assignment.title));
                root.append(heading);
                const detailTab = context.tab === 'details' ? 'details' : 'student-work';
                tabs([['student-work', 'Student work'], ['details', 'Details']], detailTab, tab => navigate({ mode: 'assignments', classId, assignmentId, tab, listTab }), 'Assignment sections');
                const panel = node('section'); panel.id = 'assignment-panel'; panel.setAttribute('role', 'tabpanel'); panel.setAttribute('aria-labelledby', `assignment-tab-${detailTab}`); root.append(panel);
                if (detailTab === 'details') {
                    panel.append(...openDetails(assignment, ownClass));
                    if(ownClass.canTeach === true && !assignment.withdrawn)learningSettings=mountAssignmentLearningSettings({root:panel,source:{kind:'assignment',id:assignment.id},getOwner:getLearningOwner,isCurrent:()=>current(id,owner),...(assignment.kind==='spark'?{activities:['reading-check']}:{})});
                } else {
                    studentWorkPanel = panel;
                    /** @param {string} label @param {() => any} read @returns {Promise<any>} */
                    const readStudentWork = (label, read) => Promise.resolve().then(read).catch(error => {
                        /** @type {SparksError} */
                        const failure = new Error(`Could not load ${label}`, { cause: error });
                        failure.status = error?.status ?? error?.statusCode;
                        failure.code = error?.code;
                        throw failure;
                    });
                    const [roster, records, feedback, vocabularyDetail, verifiedCompletions] = await Promise.all([
                        readStudentWork('the class roster', () => repository.getRoster(ownClass.id, { signal: controller.signal })),
                        readStudentWork(assignment.kind === 'spark' ? 'Spark submissions' : 'vocabulary results', () => assignment.kind === 'spark' ? repository.listResponses(assignment.id, { signal: controller.signal }) : repository.getResults(assignment.id, { signal: controller.signal })),
                        readStudentWork('teacher feedback', () => repository.assignmentFeedback?.(assignment.id, { signal: controller.signal }) || []),
                        assignment.kind === 'vocabulary' ? repository.readAssignment?.(assignment.id, { signal: controller.signal }).catch(() => null) : null,
                        assignment.kind === 'vocabulary' ? repository.listVerifiedVocabularyCompletions?.(assignment.id, { signal: controller.signal }).catch(() => null) : null
                    ]);
                    if (!current(id, owner)) return;
                    learningReport=mountTeacherLearningResults({root:panel,classId:ownClass.id,assignmentId:assignment.id,roster,getOwner:getLearningOwner,isCurrent:()=>current(id,owner)});
                    let rows = assignmentResultRows(assignment.kind, records, roster, feedback, verifiedCompletions);
                    const toolbar = node('div', undefined, 'assignment-review-toolbar');
                    const reviewFilter = assignment.kind === 'spark' ? selectField(toolbar, 'Show work', 'reviewFilter', [['all', 'All work'], ['needs-review', 'Needs review']]) : null;
                    if (reviewFilter) reviewFilter.value = rosterState.review;
                    reviewFilter?.setAttribute('aria-label', 'Show work');
                    if (reviewFilter && listTab === 'needs-review') reviewFilter.value = 'needs-review';
                    const people = [...new Map(rows.map(r => [r.studentId, r.name]))];
                    const searchField = node('div', undefined, 'assignment-student-search');
                    const searchLabel = node('label', 'Student');
                    const student = node('input'); student.type = 'search'; student.name = 'student';
                    student.id = createUniqueId('review-search-'); searchLabel.htmlFor = student.id;
                    student.placeholder = 'Search students'; student.setAttribute('aria-label', 'Search students');
                    student.autocomplete = 'off'; student.setAttribute('role', 'combobox');
                    student.setAttribute('aria-autocomplete', 'list'); student.setAttribute('aria-expanded', 'false');
                    const suggestions = node('div', undefined, 'assignment-student-suggestions');
                    suggestions.id = createUniqueId('review-students-'); suggestions.hidden = true;
                    suggestions.setAttribute('role', 'listbox'); suggestions.setAttribute('aria-label', 'Matching students');
                    student.setAttribute('aria-controls', suggestions.id);
                    const names = [...new Set(people.map(([, name]) => name))];
                    let activeSuggestion = -1;
                    const hideSuggestions = () => {
                        suggestions.hidden = true; student.setAttribute('aria-expanded', 'false');
                        student.removeAttribute('aria-activedescendant'); activeSuggestion = -1;
                    };
                    function chooseStudent(name) {
                        student.value = name; hideSuggestions(); renderRows();
                    }
                    function suggestStudents() {
                        const query = student.value.trim().toLocaleLowerCase();
                        hideSuggestions(); suggestions.replaceChildren();
                        if (!query || document.activeElement !== student) return;
                        const matches = names.filter(name => name.toLocaleLowerCase().includes(query)).slice(0, 6);
                        if (matches.length === 1 && matches[0].toLocaleLowerCase() === query) return;
                        matches.forEach((name, index) => {
                            const option = node('div', name, 'assignment-student-option');
                            option.id = `${suggestions.id}-${index}`;
                            option.setAttribute('role', 'option'); option.setAttribute('aria-selected', 'false');
                            option.addEventListener('pointerdown', event => {
                                event.preventDefault(); chooseStudent(name);
                            });
                            suggestions.append(option);
                        });
                        suggestions.hidden = !matches.length; student.setAttribute('aria-expanded', String(Boolean(matches.length)));
                    }
                    student.addEventListener('focus', suggestStudents);
                    student.addEventListener('blur', hideSuggestions);
                    student.addEventListener('keydown', event => {
                        if (event.key === 'Escape') { event.stopPropagation(); hideSuggestions(); return; }
                        if (suggestions.hidden) return;
                        const options = [...suggestions.children];
                        if (event.key === 'Enter' && activeSuggestion >= 0) {
                            event.preventDefault(); chooseStudent(options[activeSuggestion].textContent); return;
                        }
                        if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return;
                        event.preventDefault();
                        activeSuggestion = activeSuggestion < 0
                            ? event.key === 'ArrowDown' ? 0 : options.length - 1
                            : (activeSuggestion + (event.key === 'ArrowDown' ? 1 : options.length - 1)) % options.length;
                        options.forEach((option, index) => option.setAttribute('aria-selected', String(index === activeSuggestion)));
                        const active = options[activeSuggestion]; student.setAttribute('aria-activedescendant', active.id);
                        active.scrollIntoView({block: 'nearest'});
                    });
                    student.value = studentFilter; searchField.append(searchLabel, student, suggestions); toolbar.append(searchField);
                    const matchesStudent = row => !student.value.trim() || row.name.toLocaleLowerCase().includes(student.value.trim().toLocaleLowerCase());
                    const content = node('section', undefined, 'assignment-review-results');
                    const editors = new Map(), editorSessions = new Map();
                    let noteView = null, refreshReviewRows = false;
                    let updateStudentNavigation = () => {};
                    let rosterStartStudentId = context.studentId;
                    function renderRows() {
                        const scrollTop = content.scrollTop;
                        studentFilter = student.value;
                        rosterState.search = studentFilter; rosterState.review = reviewFilter?.value || 'all';
                        updateStudentNavigation();
                        const visible = rows.filter(r => matchesStudent(r) && (reviewFilter?.value !== 'needs-review' || r.needsTeacherReview));
                        const selectedIndex = visible.findIndex(row => row.studentId === rosterStartStudentId);
                        if (selectedIndex > 0) visible.push(...visible.splice(0, selectedIndex));
                        content.replaceChildren();
                        if (!visible.length) { content.append(node('p', student.value.trim() ? 'No students match your search.' : reviewFilter?.value === 'needs-review' ? 'No submissions need review.' : 'No students or results yet.')); return; }
                        if (assignment.kind === 'spark') {
                            for (const row of visible) {
                                const card = node('article', undefined, 'assignment-review-submission'); card.dataset.studentRow = row.studentId; card.dataset.selected = String(context.studentId === row.studentId);
                                const reviewLabel = node('p', row.status); reviewLabel.dataset.feedbackStudent = row.studentId; card.append(node('h4', row.name), reviewLabel);
                                if (row.response) card.append(node('p', row.response, 'teacher-assignment-response'));
                                if (row.automaticTotal !== '') card.append(node('p', `${row.score} of ${row.automaticTotal} automatic answers correct.`));
                                const reviewNeeded = node('p', row.needsTeacherReview ? 'Written answers need teacher review.' : ''); reviewNeeded.dataset.reviewNeededStudent = row.studentId; card.append(reviewNeeded);
                                if (row.updatedAt) card.append(node('p', new Date(row.updatedAt).toLocaleString()));
                                card.append(noteButton(row));
                                card.append(action('Open student details', () => openStudentActivities(row)));
                                content.append(card);
                            }
                        } else {
                            const scroll = node('div', undefined, 'class-directory-scroll');
                            const table = node('table', undefined, 'teacher-assignment-table'); table.setAttribute('aria-label', assignment.title);
                            const head = node('thead'), heading = node('tr');
                            for (const text of ['Student', 'Required work progress', 'Accuracy on attempted work']) { const cell = node('th', text); cell.scope = 'col'; heading.append(cell); }
                            head.append(heading); table.append(head); const body = node('tbody');
                            const settings = vocabularyDetail?.content?.activitySettings;
                            for (const summary of vocabularyStudentRows(visible, settings, verifiedCompletions)) {
                                const tr = node('tr', undefined, 'assignment-student-summary');
                                tr.dataset.studentRow = summary.studentId; tr.dataset.selected = String(context.studentId === summary.studentId);
                                const name = node('th'); name.scope = 'row';
                                const open = action(summary.name, () => openStudentActivities(summary));
                                open.className = 'class-table-link'; open.setAttribute('aria-controls', 'assignment-student-detail');
                                open.dataset.studentOpen = summary.studentId;
                                open.setAttribute('aria-expanded', String(context.studentId === summary.studentId)); name.append(open);
                                tr.addEventListener('click', event => {
                                    if (event.target.closest('button')) return;
                                    open.focus(); open.click();
                                });
                                const completion = node('td', undefined, 'class-progress-completion');
                                if (summary.required === null || !summary.required) completion.append(node('span', summary.status));
                                else {
                                    const bar = node('div', undefined, 'assignment-task-progress');
                                    bar.setAttribute('role', 'img');
                                    const descriptions = [];
                                    for (const task of summary.requiredTasks) {
                                        const segment = node('span'); segment.dataset.state = task.status;
                                        const status = task.status === 'complete' ? 'Complete' : task.status === 'in-progress' ? 'In progress' : 'Not started';
                                        const label = getActivityLabel(task.activity);
                                        segment.style.setProperty('--task-progress', `${task.progress ?? 0}%`);
                                        segment.title = `${label}: ${task.progress === null ? 'Amount unavailable' : `${task.progress}% done`}. ${status}`;
                                        descriptions.push(segment.title);
                                        segment.setAttribute('aria-hidden', 'true'); bar.append(segment);
                                    }
                                    bar.setAttribute('aria-label', `${summary.name}: ${summary.completed} of ${summary.required} required tasks complete. ${descriptions.join('; ')}`);
                                    bar.title = bar.getAttribute('aria-label');
                                    bar.tabIndex = 0;
                                    const progress = node('div', undefined, 'assignment-progress-inline');
                                    const percentage = node('span', summary.overallProgress === null ? '—' : `${Math.round(summary.overallProgress)}%`, 'assignment-progress-percentage');
                                    percentage.setAttribute('aria-label', summary.overallProgress === null ? 'Overall activity progress unavailable'
                                        : `${Math.round(summary.overallProgress)}% overall activity progress`);
                                    percentage.title = summary.overallProgress === null ? 'Some activities have no measurable progress data.'
                                        : 'Average progress across required activities. This includes partial work, not accuracy or verified completion.';
                                    progress.append(bar, percentage); completion.append(progress);
                                }
                                tr.append(name, completion, node('td', summary.averageAccuracy === null ? '—' : `${Math.round(summary.averageAccuracy * 10) / 10}%`));
                                body.append(tr);
                            }
                            table.append(body); scroll.append(table); content.append(scroll);
                        }
                        content.scrollTop = scrollTop;
                    }
                    function openStudentActivities(summary) {
                        if (!current(id, owner)) return;
                        navigate({ ...context, tab: 'student-work', studentId: summary.studentId, activity: null });
                    }
                    function noteButton(row) {
                        const label = assignment.kind === 'vocabulary' && row.activity ? `${row.name} · ${getActivityLabel(row.activity)}` : row.name;
                        const trigger = createTeacherNoteButton(label, () => {
                            if (!current(id, owner)) return;
                            closeDialog();
                            const view = createAssignmentDialog(`Teacher note for ${label}`, () => {
                                dialog = null; noteView = null;
                                if (assignment.kind === 'vocabulary' && current(id, owner)) renderRows();
                                if (refreshReviewRows && current(id, owner)) {
                                    refreshReviewRows = false;
                                    renderRows(); reviewFilter.focus();
                                }
                            });
                            dialog = view; noteView = view;
                            view.footer.firstElementChild.textContent = 'Close';
                            const general = feedback.find(f => f.student_id === row.studentId && f.activity_type === '');
                            if (row.activity && general?.note) view.body.append(node('p', `Assignment note: ${general.note}`));
                            const key = JSON.stringify([row.studentId, row.activity]);
                            if (!editors.has(key)) editors.set(key, createStudentFeedbackEditor({
                                repository, assignmentId: assignment.id, studentId: row.studentId,
                                activityType: assignment.kind === 'spark' ? '' : row.activity || '', kind: assignment.kind,
                                responseRevision: row.responseRevision, feedback: row.feedback,
                                isCurrent: () => current(id, owner), onSaved: record => {
                                    const index = feedback.findIndex(f => f.student_id === record.student_id && f.activity_type === record.activity_type);
                                    if (index < 0) feedback.push(record); else feedback[index] = record;
                                    rows = assignmentResultRows(assignment.kind, records, roster, feedback, verifiedCompletions);
                                    const updated = rows.find(item => item.studentId === row.studentId && item.activity === row.activity) || row;
                                    updateTeacherNoteButton(content.querySelector(`[data-note-key="${CSS.escape(key)}"]`) || trigger, label, Boolean(record.note));
                                    for (const status of content.querySelectorAll('[data-feedback-student]')) {
                                        if (status.dataset.feedbackStudent === row.studentId) status.textContent = updated.status;
                                    }
                                    for (const status of content.querySelectorAll('[data-review-needed-student]')) {
                                        if (status.dataset.reviewNeededStudent === row.studentId) status.textContent = updated.needsTeacherReview ? 'Written answers need teacher review.' : '';
                                    }
                                    if (reviewFilter?.value === 'needs-review' && !updated.needsTeacherReview) {
                                        if (noteView?.dialog.open) refreshReviewRows = true;
                                        else renderRows();
                                    }
                                }
                            }));
                            view.body.append(editors.get(key));
                            view.body.querySelector('textarea')?.focus();
                        }, Boolean(row.feedback?.note));
                        trigger.dataset.noteKey = JSON.stringify([row.studentId, row.activity]);
                        return trigger;
                    }
                    student.addEventListener('input', () => { renderRows(); suggestStudents(); });
                    reviewFilter?.addEventListener('change', renderRows);
                    const tools = node('div', undefined, 'assignment-review-tools');
                    tools.append(action('Export results', () => {
                        if (!current(id, owner)) return; closeDialog();
                        dialog = openAssignmentExport({ rows: rows.filter(matchesStudent),
                            kind: assignment.kind, className: classLabel(ownClass), assignmentTitle: assignment.title,
                            isCurrent: () => current(id, owner), onClose: () => { dialog = null; } });
                    }));
                    tools.prepend(action('Refresh', () => show({ ...context, refresh: true })));
                    toolbar.append(tools);
                    const workspace = node('div', undefined, 'assignment-student-workspace');
                    const detailHost = node('div'); detailHost.id = 'assignment-student-detail'; detailHost.hidden = true;
                    workspace.append(content, detailHost);
                    panel.append(toolbar, workspace); renderRows();
                    mountedAssignment = assignmentId; mountedClass = classId;
                    selectStudent = () => {
                        if (!current(id, owner)) return;
                        if (detailView && detailView.host.dataset.student === context.studentId) { detailView.selectActivity(context.activity); return; }
                        detailView?.destroy(); detailView = null;
                        const selected = people.find(([studentId]) => studentId === context.studentId);
                        workspace.classList.toggle('has-student-detail', Boolean(selected)); detailHost.hidden = !selected;
                        if (!selected) {
                            rosterStartStudentId = null;
                            if (context.studentId) detailHost.replaceChildren(node('p', 'This student is not available in this assignment.'));
                            detailHost.hidden = !context.studentId;
                            renderRows();
                            root.querySelector(`[data-student-open="${CSS.escape(lastSelectedStudent || '')}"]`)?.focus({preventScroll:true});
                            return;
                        }
                        lastSelectedStudent = selected[0];
                        renderRows();
                        detailView = createStudentWorkDetail({ assignment, student:{studentId:selected[0], name:selected[1]}, rows,
                            settings:vocabularyDetail?.content?.activitySettings, completions:verifiedCompletions, feedback, repository,
                            schoolYear:ownClass.school_year, signal:controller.signal, isCurrent:() => current(id, owner), drafts:detailDrafts, editorSessions,
                            activity:context.activity, onClose:() => navigate({...context, previousStudent:context.studentId, studentId:null, activity:null}),
                            onSelectActivity:activity => navigate({...context, activity, replaceRoute:true}),
                            onSaved:record => {
                                const index = feedback.findIndex(item => item.student_id === record.student_id && item.activity_type === record.activity_type);
                                if (index < 0) feedback.push(record); else feedback[index] = record;
                                rows = assignmentResultRows(assignment.kind, records, roster, feedback, verifiedCompletions); renderRows(); return rows;
                            } });
                        detailView.host.dataset.student = selected[0];
                        updateStudentNavigation();
                        detailHost.replaceChildren(detailView.host); detailView.heading.focus({preventScroll:true});
                    };
                    updateStudentNavigation = () => {
                        if (!detailView) return;
                        for (const button of [...detailView.controls.children].slice(1)) button.remove();
                        const visiblePeople = people.filter(([studentId]) => rows.some(row => row.studentId === studentId && matchesStudent(row)
                            && (reviewFilter?.value !== 'needs-review' || row.needsTeacherReview)));
                        const position = people.findIndex(([studentId]) => studentId === context.studentId);
                        const previous = visiblePeople.filter(person => people.indexOf(person) < position).at(-1) || visiblePeople.at(-1);
                        const next = visiblePeople.find(person => people.indexOf(person) > position) || visiblePeople[0];
                        for (const [label, person] of [['Previous student',previous],['Next student',next]]) {
                            const button = iconAction(label, label === 'Previous student' ? 'previous' : 'next', () => {
                                rosterStartStudentId = person[0]; content.scrollTop = 0;
                                navigate({...context, studentId:person[0], activity:null});
                            });
                            button.disabled = !person || person[0] === context.studentId; detailView.controls.append(button);
                        }
                    };
                    selectStudent();
                }
            } else {
                tabs(reviewOnly ? [['needs-review', 'Needs review'], ['current', 'Current work'], ['history', 'History']] : [['current', 'Current'], ['needs-review', 'Needs review'], ['scheduled', 'Scheduled'], ['history', 'History']], listTab,
                    tab => { listState.offset = 0; navigate({ mode: 'assignments', classId, tab }); }, 'Assignment views');
                const directory = node('section'); directory.id = 'assignment-panel'; directory.setAttribute('role', 'tabpanel');
                directory.setAttribute('aria-labelledby', `assignment-tab-${listTab}`);
                const toolbar = node('div', undefined, 'assignment-review-toolbar');
                const filters = node('div', undefined, 'teacher-library-filters');
                if (!selectedClass) {
                    const filter = compactFilter(filters, 'Class', [['', 'All classes'], ...classes.map(c => [c.id, classLabel(c)])]); filter.value = classId || ''; filter.name = 'class';
                    filter.addEventListener('change', () => { listState.offset = 0; navigate({ mode: 'assignments', classId: filter.value || undefined, tab: listTab }); });
                }
                const filterButton = action('Filters');
                const filterPanel = node('div', undefined, 'teacher-library-filter-panel');
                filterPanel.id = 'assignment-filter-panel'; filterPanel.popover = 'auto';
                filterButton.popoverTargetElement = filterPanel;
                filterButton.setAttribute('aria-label', 'Filter assignments');
                filterPanel.append(node('h3', 'Filter assignments'));
                const fields = node('div', undefined, 'teacher-library-filter-fields'); filterPanel.append(fields);
                filterPanel.append(action('Done', () => filterPanel.hidePopover()));
                filterPanel.addEventListener('beforetoggle', event => {
                    if (event.newState !== 'open') return;
                    const rect = filterButton.getBoundingClientRect();
                    filterPanel.style.left = `${Math.max(12, Math.min(rect.left, innerWidth - 352))}px`;
                    filterPanel.style.top = `${Math.max(12, Math.min(rect.bottom + 6, innerHeight - 420))}px`;
                });
                filters.append(filterButton, filterPanel);
                const trimester = compactFilter(fields, 'Trimester', assignmentTrimesterOptions); trimester.value = listState.trimester;
                const types = compactFilter(fields, 'Type', assignmentTypeOptions); types.value = listState.type;
                const sort = compactFilter(fields, 'Sort', assignmentSortOptions); sort.value = listState.sort;
                const searchLabel = node('label', undefined, 'teacher-library-search');
                const search = node('input'); search.type = 'search'; search.placeholder = 'Search assignments'; search.setAttribute('aria-label', 'Search assignments'); search.value = listState.search;
                searchLabel.append(search); filters.append(searchLabel); toolbar.append(filters);
                const actions = node('div', undefined, 'teacher-library-authoring-tools');
                if (onPublish && classes.some(c => c.canTeach === true && !c.archived && (!classId || c.id === classId))) actions.append(action('Assign material', () => { if (current(id, owner)) onPublish({ classId }); }, true));
                toolbar.append(actions); directory.append(toolbar);
                let reviewCounts = new Map();
                if (listTab === 'needs-review') {
                    root.append(directory);
                    reviewCounts = await loadAssignmentReviewQueue(repository, assignments.filter(a => classes.some(c => c.id === a.class_id)
                        && !a.withdrawn && assignmentStatus(a) !== 'Scheduled'), { signal: controller.signal });
                    if (!current(id, owner)) return;
                }
                const list = createLibraryRowList(['Assignment', 'Class', 'Type', listTab === 'needs-review' ? 'Needs review' : 'When']);
                list.classList.add('assignment-library-rows'); directory.append(list);
                const footer = node('div', undefined, 'class-directory-footer'), paging = node('div'), count = node('span'); count.className = 'teacher-library-result-count'; count.setAttribute('role', 'status');
                const previous = action('Previous', () => { listState.offset -= 10; renderAssignments(); }); previous.setAttribute('aria-label', 'Previous assignments page');
                const next = action('Next', () => { listState.offset += 10; renderAssignments(); }); next.setAttribute('aria-label', 'Next assignments page');
                paging.append(previous,next); footer.append(paging,count); directory.append(footer); root.append(directory);
                function renderAssignments() {
                    const activeFilters = [trimester, types].filter(control => control.value !== 'all').length;
                    filterButton.textContent = activeFilters ? `Filters (${activeFilters})` : 'Filters';
                    listState.search = search.value; listState.trimester = trimester.value; listState.type = types.value; listState.sort = sort.value;
                    for (const child of [...list.children].slice(1)) child.remove();
                    const query = search.value.trim().toLocaleLowerCase();
                    const matches = assignments.filter(a => {
                        const ownClass = classes.find(c => c.id === a.class_id);
                        return ownClass && (listTab === 'needs-review' ? reviewCounts.has(a.id) : assignmentListTab(a, ownClass) === listTab)
                            && (trimester.value === 'all' || assignmentTrimester(a, calendar, ownClass.school_year, schoolContext.getSchool()?.timezone || 'UTC') === trimester.value)
                            && (types.value === 'all' || a.kind === types.value)
                            && `${a.title} ${classLabel(ownClass)}`.toLocaleLowerCase().includes(query);
                    });
                    const visible = sortAssignments(matches, sort.value);
                    listState.offset = Math.min(listState.offset, Math.max(0, Math.floor((visible.length - 1) / 10) * 10));
                    if (!visible.length) list.append(node('p', listTab === 'needs-review' ? 'No submissions need review with these filters.' : 'No assignments match this view.'));
                    for (const assignment of visible.slice(listState.offset, listState.offset + 10)) {
                        const ownClass = classes.find(c => c.id === assignment.class_id);
                        const open = tab => navigate({ mode: 'assignments', classId, assignmentId: assignment.id, tab, listTab });
                        const wrapper = node('article', undefined, 'assignment-library-item');
                        wrapper.dataset.workType = assignment.kind;
                        const row = createLibraryRow({ primary: assignment.title, cells: [ownClass.name, assignment.kind === 'spark' ? 'Spark' : 'Vocabulary',
                            listTab === 'needs-review' ? `${reviewCounts.get(assignment.id)} awaiting review` : assignmentWhen(assignment, assignmentStatus(assignment))] });
                        row.setAttribute('aria-label', `Open ${assignment.title} · ${ownClass.name}`); row.children[1].title = classLabel(ownClass);
                        row.children[2].id = `assignment-type-${assignment.id}`;
                        row.children[2].classList.add('teacher-work-type-label');
                        row.children[3].id = `assignment-when-${assignment.id}`;
                        row.setAttribute('aria-describedby', `${row.children[2].id} ${row.children[3].id}`);
                        row.lastElementChild.setAttribute('aria-hidden', 'true'); row.addEventListener('click', () => open('student-work'));
                        const trigger = action(''); trigger.setAttribute('aria-label', `More actions for ${assignment.title} · ${ownClass.name}`);
                        const menu = node('div'); menu.setAttribute('aria-label', `Actions for ${assignment.title}`);
                        menu.append(action('Student work', () => open('student-work')), action('Assignment details', () => open('details')));
                        bindFloatingActionMenu({ trigger, menu }); wrapper.append(row, trigger, menu); list.append(wrapper);
                    }
                    previous.disabled = listState.offset === 0; next.disabled = listState.offset + 10 >= visible.length;
                    paging.hidden = visible.length <= 10;
                    count.textContent = `Assignments ${visible.length ? listState.offset+1 : 0}–${Math.min(listState.offset+10,visible.length)} of ${visible.length}`;
                }
                for (const control of [trimester,types,sort,search]) control.addEventListener(control === search ? 'input' : 'change', () => { listState.offset = 0; renderAssignments(); });
                renderAssignments();
            }
            if (current(id, owner)) status.textContent = '';
        } catch (error) {
            if (!current(id, owner)) return;
            status.textContent = '';
            const { showSectionLoadError, isAccessFailure } = await import('./ui/sectionRecovery.js');
            const notice = showSectionLoadError(studentWorkPanel || root, { label: studentWorkPanel ? 'student work' : 'assignments', error, current: () => current(id, owner),
                keepContent: true, hasPreviousContent: false, retry: () => show({ ...context, refresh: true }) });
            if (studentWorkPanel && notice) {
                if (!isAccessFailure(error)) notice.querySelector('p').textContent = 'Could not load student work for this activity. Assignment details are still available. Try again.';
                const details = node('details');
                details.append(node('summary', 'Technical details'), node('p', `${error.message || 'Student work failed'}${error.cause?.message ? `: ${error.cause.message}` : ''}`));
                notice.append(details);
                console.error('Assignment student work failed:', error);
            }
        }
        finally {
            if (current(id, owner)) {
                loading.remove(); root.setAttribute('aria-busy', 'false');
                if (focusAfterShow) root.querySelector('[role="tab"][aria-selected="true"]')?.focus({ preventScroll: true });
            }
        }
    }
    return { show, hide() { learningSettings?.destroy();learningSettings=null;learningReport?.destroy();learningReport=null;detailView?.destroy(); detailView = null; selectStudent = null; generation++; controller?.abort(); closeDialog(); root.replaceChildren(); root.removeAttribute('aria-busy'); }, destroy() { learningSettings?.destroy();learningSettings=null;learningReport?.destroy();learningReport=null;destroyed = true; detailView?.destroy(); detailView = null; selectStudent = null; detailDrafts.clear(); rosterStates.clear(); generation++; controller?.abort(); closeDialog(); context = {}; studentFilter = ''; listState = defaults(); stateOwner = null; statesByClass.clear(); root.replaceChildren(); } };
}
