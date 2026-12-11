import { createAssignmentDialog } from './teacherAssignmentUi.js';
import '../css/teacher-assignments.css';
import { bindFloatingActionMenu } from './ui/floatingActionMenu.js';
import { schoolContext } from './services/schoolContext.js';
import { schoolRepository } from './services/schoolRepository.js';
import { classroomRepository } from './services/classroomRepository.js';
import { openClassWorkspaceDialog } from './teacherClassWorkspaceDialog.js';
import { createClassWorkspaceLoading } from './classWorkspaceLoading.js';
import '../css/classrooms.css';
import '../css/compact-workspace-table.css';
import { compactFilter, sortAssignments, assignmentDate, assignmentWhen, assignmentSortOptions, assignmentStatusOptions, assignmentTypeOptions } from './compactAssignmentControls.js';
import { assignmentTrimester, assignmentTrimesterLabel, assignmentTrimesterOptions } from './assignmentTrimester.js';
import { assignmentStatus } from './teacherAssignmentResults.js';
import { loadAssignmentReviewQueue } from './teacherAssignmentReviewQueue.js';
import { progressTerms, progressMonths, schoolDay, validProgressRange } from './teacherClassProgressModel.js';
import { mountClassProgress } from './teacherClassProgressView.js';
import '../css/teacher-class-workspace.css';

function element(tag, text, className) {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    return node;
}

// Navigation and publication are injected so this workspace can move without
// bringing another screen's data, drafts or lifecycle along with it.
export function createTeacherClassWorkspace({ root, getUserId, repository = classroomRepository, schoolRepository: schoolData = schoolRepository,
    onNavigate, onPublish, onReview, onGroups, onStudent, onClassesLoaded, onProgressState, onGradebookState, onWorkState, headerRoot = null, getSchoolCalendar = async () => null }) {
    let generation = 0, destroyed = false, controller, closeDialog;
    let route = { classId: null, tab: 'work' };
    const workStates = new Map(), studentStates = new Map();
    let stateOwner, directoryState = {};
    let externalHeader = null;
    function clearHeader() {
        if (!externalHeader) return;
        externalHeader.remove(); externalHeader = null;
    }
    const status = element('p', '', 'inline-status');
    status.setAttribute('role', 'status');
    const current = (id, owner) => !destroyed && generation === id && owner === getUserId();
    function button(label, action, primary = false) {
        const node = element('button', label, `btn ${primary ? 'primary-btn' : 'secondary-btn'}`);
        node.type = 'button';
        const id = generation, owner = getUserId();
        node.addEventListener('click', () => {
            if (!current(id, owner) || !owner || node.disabled) return;
            Promise.resolve().then(() => { if (current(id, owner)) return action(); }).catch(error => { if (current(id, owner)) status.textContent = error.message || 'Could not complete this action.'; });
        });
        return node;
    }
    function navigate(next) { return onNavigate ? onNavigate(next) : show(next); }
    async function mutate(control, action) {
        const id = generation, owner = getUserId();
        if (!owner || !current(id, owner)) return;
        control.disabled = true;
        try { await action(); if (current(id, owner)) await show({ ...route, refresh: true }); }
        catch (error) { if (current(id, owner)) status.textContent = error.message || 'Could not save. Please try again.'; }
        finally { if (current(id, owner)) control.disabled = false; }
    }
    function dialog(title, fields, save, help) {
        closeDialog?.();
        const id = generation, owner = getUserId();
        closeDialog = openClassWorkspaceDialog({ root, title, fields, help,
            isCurrent: () => current(id, owner),
            save, onSaved: () => { if (current(id, owner)) return show({ ...route, refresh: true }); }
        });
    }
    function setupActions(subjects, years) {
        const actions = element('div', undefined, 'class-workspace-actions');
        actions.append(button('Add subject', () => dialog('Add subject', [
            { name: 'name', label: 'Subject name', maxLength: 100 }
        ], data => repository.createSubject(data.get('name')))));
        const available = subjects.filter(subject => !subject.archived);
        const availableYears = years.filter(year => !year.archived);
        const create = button('Create class', () => dialog('Create class', [
            { name: 'name', label: 'Class name', maxLength: 100 },
            { name: 'subject', label: 'Subject', options: available.map(subject => ({ value: subject.id, label: subject.name })) },
            { name: 'year', label: 'School year', options: availableYears.map(year => ({ value: String(year.year), label: year.label })) }
        ], data => repository.createClass({ name: data.get('name'), subjectId: data.get('subject'), schoolYear: data.get('year') })), true);
        create.disabled = !available.length || !availableYears.length;
        actions.append(create);
        if (!available.length) actions.append(element('p', 'Add a subject before creating a class.'));
        if (!availableYears.length) actions.append(element('p', 'Ask a school administrator to add or reopen an academic year.'));
        return actions;
    }
    function renderDirectory(classes, subjects, years) {
        const directory = element('section', undefined, 'class-directory');
        directory.setAttribute('aria-label', 'Class directory');
        const toolbar = element('div', undefined, 'class-directory-toolbar');
        const filters = element('div', undefined, 'class-directory-filters');
        const search = element('input');
        search.type = 'search'; search.value = directoryState.search || ''; search.placeholder = 'Search classes';
        search.setAttribute('aria-label', 'Search classes');
        filters.append(search);
        function select(label, values) {
            return compactFilter(filters, {Subjects:'Subject',Years:'Year',Statuses:'Status'}[label] || label,
                [['', `All ${label.toLowerCase()}`], ...values], label);
        }
        const subject = select('Subjects', [...new Set(classes.map(c => c.subject?.name).filter(Boolean))]
            .sort((a, b) => a.localeCompare(b)).map(name => [name, name]));
        const year = select('Years', [...new Set(classes.map(c => String(c.school_year)))].sort().reverse().map(value => [value, value]));
        const state = select('Statuses', [['active', 'Active'], ['archived', 'Archived']]);
        subject.value = directoryState.subject || ''; year.value = directoryState.year || ''; state.value = directoryState.status ?? 'active';
        toolbar.append(filters, setupActions(subjects, years));
        const cards = element('div', undefined, 'teacher-class-cards');
        cards.setAttribute('aria-label', 'My classes');
        const footer = element('div', undefined, 'class-directory-footer');
        const paging = element('div');
        let offset = directoryState.offset || 0;
        const previous = button('Previous', () => { offset -= 12; render(); });
        previous.setAttribute('aria-label', 'Previous classes page');
        const next = button('Next', () => { offset += 12; render(); });
        next.setAttribute('aria-label', 'Next classes page');
        const count = element('span'); count.setAttribute('role', 'status');
        paging.append(previous, next); footer.append(paging, count);
        function render() {
            const query = search.value.trim().toLocaleLowerCase();
            const filtered = classes.filter(c => (!query || `${c.name} ${c.subject?.name || ''}`.toLocaleLowerCase().includes(query))
                && (!subject.value || c.subject?.name === subject.value)
                && (!year.value || String(c.school_year) === year.value)
                && (!state.value || (c.archived ? 'archived' : 'active') === state.value));
            offset = Math.min(offset, Math.max(0, Math.ceil(filtered.length / 12) - 1) * 12);
            directoryState = { search: search.value, subject: subject.value, year: year.value, status: state.value, offset };
            cards.replaceChildren();
            for (const c of filtered.slice(offset, offset + 12)) {
                const card = element('article', undefined, 'teacher-class-card');
                const copy = element('div', undefined, 'teacher-class-card__body');
                const title = element('h3', c.name);
                const details = element('p', `${c.subject?.name || 'Subject'} · ${c.school_year}${c.archived ? ' · Archived' : ''}`);
                copy.append(title, details);
                const open = button('', () => navigate({ classId: c.id, tab: 'work' }));
                open.className = 'teacher-class-card__open';
                open.setAttribute('aria-label', `Open class ${c.name}`);
                const ns = 'http://www.w3.org/2000/svg';
                const chevron = document.createElementNS(ns, 'svg');
                chevron.setAttribute('viewBox', '0 0 24 24');
                chevron.setAttribute('fill', 'none');
                chevron.setAttribute('stroke', 'currentColor');
                chevron.setAttribute('stroke-width', '2');
                chevron.setAttribute('stroke-linecap', 'round');
                chevron.setAttribute('stroke-linejoin', 'round');
                chevron.setAttribute('aria-hidden', 'true');
                const path = document.createElementNS(ns, 'path');
                path.setAttribute('d', 'm9 6 6 6-6 6');
                chevron.append(path);
                open.append(chevron);
                card.addEventListener('click', event => {
                    if (open.contains(event.target)) return;
                    open.click();
                });
                card.append(copy, open); cards.append(card);
            }
            if (!filtered.length) cards.append(element('p', classes.length ? 'No classes match these filters.' : 'Create your first class to begin.', 'teacher-empty-state'));
            previous.disabled = offset === 0; next.disabled = offset + 12 >= filtered.length;
            paging.hidden = filtered.length <= 12;
            count.textContent = `Classes ${filtered.length ? offset + 1 : 0}–${Math.min(offset + 12, filtered.length)} of ${filtered.length}`;
        }
        for (const control of [search, subject, year, state]) control.addEventListener(control === search ? 'input' : 'change', () => { offset = 0; render(); });
        directory.append(toolbar, cards, footer); root.append(directory); render();
    }
    function renderClassHeader(active, id, owner, signal) {
        if (!schoolContext.hasRole('school_admin')) return;
        const header = element('div', undefined, 'class-detail-header');
        (headerRoot || root).append(header);
        if (headerRoot) externalHeader = header;
        const trigger = button('Class actions', () => {});
        trigger.setAttribute('aria-label', 'Class actions'); trigger.title = 'Class actions';
        const menu = element('div'); menu.setAttribute('aria-label', 'Class actions');
        menu.append(button('Manage teachers', openTeachers), button(active.archived ? 'Reopen class' : 'Archive class', () => {
            dialog(active.archived ? 'Reopen class' : 'Archive class', [],
                () => repository.setClassArchived(active.id, !active.archived),
                active.archived ? 'New invitations and student submissions will be available again.' : 'New invitations and student submissions will stop. Saved work remains available for review.');
        }));
        bindFloatingActionMenu({ trigger, menu }); header.append(trigger, menu);
        async function openTeachers() {
            closeDialog?.();
            const view = createAssignmentDialog('Manage teachers'); closeDialog = view.close;
            const loading = element('p', 'Loading teachers…'); loading.setAttribute('role', 'status'); view.body.append(loading);
            try {
                const [members, assigned] = await Promise.all([
                    schoolData.listMembers(active.school_id, { signal }), repository.listClassTeachers(active.id, { signal })
                ]);
                if (!current(id, owner) || !view.dialog.isConnected) return;
                const teacherMembers = members.filter(member => member.active && member.roles.includes('teacher'));
                const popup = element('section', undefined, 'class-settings-panel');
                popup.setAttribute('aria-label', 'Class teachers');
                const message = element('p'); message.setAttribute('role', 'status');
                const list = element('div', undefined, 'class-settings-teachers');
                let pending = false;
                for (const member of teacherMembers) {
                    const present = assigned.some(teacher => teacher.user_id === member.user_id && teacher.active);
                    const row = element('div', undefined, 'class-settings-teacher');
                    row.append(element('span', member.display_name || member.email || 'Teacher'));
                    const control = button(present ? 'Remove teacher' : 'Assign teacher', async () => {
                        if (pending || !current(id, owner)) return;
                        pending = true; list.querySelectorAll('button').forEach(button => { button.disabled = true; });
                        message.textContent = 'Saving…';
                        try {
                            await repository.setClassTeacher(active.id, member.user_id, !present);
                            if (current(id, owner)) await show({ ...route, refresh: true });
                        } catch (error) { if (current(id, owner)) message.textContent = error.message || 'Could not save teacher assignment.'; }
                        finally { pending = false; list.querySelectorAll('button').forEach(button => { button.disabled = false; }); }
                    });
                    control.setAttribute('aria-label', `${present ? 'Remove teacher' : 'Assign teacher'} ${member.display_name || member.email || 'Teacher'}`);
                    row.append(control); list.append(row);
                }
                if (!teacherMembers.length) list.append(element('p', 'No active teachers in this school.'));
                popup.append(list, message);
                view.body.replaceChildren(popup);
            } catch (error) {
                if (current(id, owner) && view.dialog.isConnected) loading.textContent = error.message || 'Could not load teachers. Close and try again.';
            }
        }
    }
    async function renderStudents(active, id, owner, signal) {
        const views = element('div', undefined, 'class-detail-tabs');
        views.setAttribute('aria-label', 'Student views');
        for (const [label, contextKey] of [['Progress', null], ['Grades', 'gradebookContext']]) {
            const control = button(label, () => navigate({ classId: active.id, tab: 'students', ...(contextKey ? { [contextKey]: studentStates.get(`${contextKey}:${active.id}`) || {} } : { progressContext: studentStates.get(`progressContext:${active.id}`) }) }));
            const selected = contextKey ? Boolean(route[contextKey]) : !route.gradebookContext;
            control.className = 'class-detail-tab'; control.setAttribute('aria-pressed', String(selected)); views.append(control);
        }
        root.append(views);
        if (route.gradebookContext) {
            const [{ mountVocabularyGradebook }, calendar] = await Promise.all([import('./teacherVocabularyGradebook.js'), getSchoolCalendar({ signal })]);
            if (!current(id, owner)) return;
            return mountVocabularyGradebook({ root, active, calendar, timeZone: schoolContext.getSchool()?.timezone || 'UTC', repository, signal,
                ownerUserId: String(owner).split(':')[0],
                isCurrent: () => current(id, owner), initial: Object.keys(route.gradebookContext).length ? route.gradebookContext : undefined,
                onStateChange: context => {
                    studentStates.set(`gradebookContext:${active.id}`, context); route.gradebookContext = context;
                    onGradebookState?.({ classId: active.id, gradebookContext: context });
                }, onStudent: context => {
                    const { progressContext: unusedPeriod, ...studentContext } = context;
                    onStudent?.({ ...studentContext, gradebookContext: { ...route.gradebookContext } });
                } });
        }
        const [roster, calendar] = await Promise.all([
            repository.getRoster(active.id, { signal }), getSchoolCalendar({ signal })
        ]);
        if (!current(id, owner)) return;
        const actions = element('div', undefined, 'class-workspace-actions');
        if (!active.archived) actions.append(button('Invite students', () => dialog('Invite students', [
            { name: 'emails', label: 'Student emails', type: 'textarea', maxLength: 76500 }
        ], data => repository.inviteStudents(active.id, [...new Set(String(data.get('emails')).toLowerCase().split(/[\s,;]+/).filter(Boolean))]),
        'Enter one email or paste an email column from a spreadsheet. Invitations appear when students sign in with those emails.'), true));
        if (onGroups && !active.archived) actions.append(button('Make groups', () => onGroups({ classId: active.id })));
        const invitationsHost = element('div');
        const initial = route.progressContext || studentStates.get(`progressContext:${active.id}`);
        const progress = mountClassProgress({ root, active, roster, calendar, timeZone: schoolContext.getSchool()?.timezone || 'UTC', repository, signal,
            isCurrent: () => current(id, owner), initial: initial && Object.keys(initial).length ? initial : undefined,
            onStateChange: context => {
                studentStates.set(`progressContext:${active.id}`, context); route.progressContext = context;
                onProgressState?.({ classId: active.id, progressContext: context });
            }, onStudent, actions, invitationsHost, studentActions });
        const invitations = await repository.listInvitations(active.id, { signal }).catch(() => null);
        if (!current(id, owner)) return;
        if (!invitations) {
            invitationsHost.append(element('p', 'Invitations could not be loaded.'));
            return progress;
        }
        function studentActions(student, openStudent) {
            const menu = element('div', undefined, 'class-student-menu');
            menu.setAttribute('aria-label', `Actions for ${student.name}`);
            const trigger = element('button');
            trigger.setAttribute('aria-label', `Actions for ${student.name}`);
            if (onStudent) for (const [label, tab] of [['View profile', 'overview'], ['Assigned work', 'assigned'], ['Rewards and account', 'account']]) {
                menu.append(button(label, () => openStudent(tab)));
            }
            if (!active.archived) menu.append(button('Remove from class', () => {
                dialog('Remove student', [], () => repository.removeStudent(active.id, student.studentId),
                    `Remove ${student.name} from ${active.name}? They will lose access to this class. Saved work remains in its history.`);
            }));
            if (!menu.childElementCount) return element('span', '—');
            bindFloatingActionMenu({ trigger, menu });
            const controls = element('div'); controls.append(trigger, menu); return controls;
        }
        const pending = invitations.filter(invite => !invite.acceptedAt && !invite.revokedAt);
        if (pending.length) {
            const details = element('details', undefined, 'class-pending-invitations'); details.append(element('summary', `Invitations (${pending.length})`));
            for (const invite of pending) {
                const row = element('p', `${invite.email} · ${new Date(invite.expiresAt) <= new Date() ? 'Expired' : 'Invited'} `);
                if (!active.archived) {
                    const cancel = button('Cancel invitation', () => mutate(cancel, () => repository.revokeInvitation(invite.id)));
                    row.append(cancel);
                }
                details.append(row);
            }
            invitationsHost.append(details);
        }
        return progress;
    }
    async function renderWork(active, id, owner, signal, requestedView) {
        const [assignments, calendar] = await Promise.all([repository.listAssignments(active.id, { signal }), getSchoolCalendar({ signal })]);
        const timeZone = schoolContext.getSchool()?.timezone || 'UTC';
        const terms = progressTerms(calendar, active.school_year);
        const trimesterOf = assignment => assignmentTrimester(assignment, calendar, active.school_year, timeZone);
        if (!current(id, owner)) return;
        const block = element('section', undefined, 'class-directory class-work-directory'); block.setAttribute('aria-label', 'Class work');
        const saved = workStates.get(active.id) || { view: 'current', search: '', trimester: 'all', month: '', from: '', to: '', status: 'all', type: 'all', sort: 'release-desc', offset: 0 };
        if (['current','needs-review','upcoming','history','all'].includes(requestedView)) saved.view = requestedView;
        workStates.set(active.id, saved);
        let reviewCounts = new Map(), reviewUnavailable = false;
        try {
            reviewCounts = await loadAssignmentReviewQueue(repository, assignments.filter(assignment => !assignment.withdrawn && assignmentStatus(assignment) !== 'Scheduled'), { signal });
        } catch {
            if (!current(id, owner)) return;
            reviewUnavailable = true;
        }
        if (!current(id, owner)) return;
        const toolbar = element('div', undefined, 'class-directory-toolbar'), filters = element('div', undefined, 'class-directory-filters');
        const periodOptions = assignmentTrimesterOptions.map(([value, label]) => [value, value === 'all' ? 'All periods' : label]);
        const trimester = compactFilter(filters, 'Period', [...periodOptions, ['custom', 'Custom dates']]);
        trimester.title = 'Filter by availability date in the school time zone';
        const month = compactFilter(filters, 'Month', [['', 'All months']]);
        const search = element('input'); search.type = 'search'; search.placeholder = 'Search work'; search.setAttribute('aria-label', 'Search work'); const searchLabel = element('label', 'Work'); searchLabel.append(search); filters.append(searchLabel); toolbar.append(filters);
        const tools = element('div', undefined, 'class-workspace-actions');
        const filterButton = button('Filters and sort', () => {});
        const advanced = element('div', undefined, 'class-work-filters'); advanced.popover = 'auto';
        filterButton.popoverTargetElement = advanced;
        tools.append(filterButton); toolbar.append(tools);
        const extraFilters = element('div', undefined, 'class-directory-filters'); advanced.append(extraFilters);
        const states = compactFilter(extraFilters, 'Status', assignmentStatusOptions);
        const types = compactFilter(extraFilters, 'Type', assignmentTypeOptions);
        const sort = compactFilter(extraFilters, 'Sort', assignmentSortOptions);
        search.value = saved.search; trimester.value = saved.trimester; states.value = saved.status; types.value = saved.type; sort.value = saved.sort;
        month.value = saved.month || '';
        const dates = element('div', undefined, 'class-work-dates');
        function dateField(label, value) {
            const wrapper = element('label', label), input = element('input'); input.type = 'date'; input.required = true; input.value = value || '';
            input.setAttribute('aria-label', label); wrapper.append(input); dates.append(wrapper); return input;
        }
        const from = dateField('Available from', saved.from), to = dateField('Available through', saved.to);
        const applyDates = button('Apply dates', () => {
            if (!from.reportValidity() || !to.reportValidity()) return;
            to.setCustomValidity(to.value < from.value ? 'The end date must be on or after the start date.' : '');
            if (!to.reportValidity()) return;
            saved.from = from.value; saved.to = to.value; offset = 0; render();
        });
        from.addEventListener('input', () => to.setCustomValidity(''));
        to.addEventListener('input', () => to.setCustomValidity(''));
        dates.append(applyDates);
        const dateCaption = element('p', undefined, 'class-work-date-caption'); dateCaption.setAttribute('role', 'status');
        function syncMonths() {
            const term = terms.find(item => item.period === trimester.value);
            const range = term || (trimester.value === 'all' ? { from: `${active.school_year}-01-01`, to: `${active.school_year}-12-31` } : null);
            const months = progressMonths(range);
            month.replaceChildren(new Option('All months', ''), ...months.map(item => new Option(item.label, item.id)));
            month.value = months.some(item => item.id === saved.month) ? saved.month : '';
            month.parentElement.hidden = !months.length;
            dates.hidden = trimester.value !== 'custom';
        }
        syncMonths();
        let workView = saved.view;
        const viewBar = element('div', undefined, 'class-detail-tabs class-work-views');
        viewBar.setAttribute('role', 'group'); viewBar.setAttribute('aria-label', 'Work views');
        const viewOf = assignment => {
            const state = assignmentStatus(assignment);
            return state === 'Scheduled' ? 'upcoming' : ['Closed', 'Withdrawn'].includes(state) ? 'history' : 'current';
        };
        const viewButtons = new Map();
        for (const [value, label] of [['current', 'Current'], ['needs-review', 'Needs review'], ['upcoming', 'Upcoming'], ['history', 'History'], ['all', 'All work']]) {
            const control = button(label, () => {
                workView = value; offset = 0; states.value = 'all';
                sort.value = value === 'upcoming' ? 'release-asc' : 'release-desc'; render();
                onWorkState?.({ classId: active.id, tab: 'work', workView });
            });
            control.className = 'class-detail-tab'; viewButtons.set(value, control); viewBar.append(control);
        }
        tools.append(button('Completion board', () => navigate({ classId: active.id, tab: 'completion' })));
        if (!active.archived && active.canTeach === true && onPublish) tools.append(button('Assign material', () => onPublish({ classId: active.id }), true));
        const scroll = element('div', undefined, 'class-directory-scroll'); scroll.tabIndex = 0; scroll.setAttribute('role', 'region'); scroll.setAttribute('aria-label', 'Work table');
        const table = element('table'); table.setAttribute('aria-label', 'Class work');
        const head = element('thead'), headings = element('tr');
        const columns = ['Title', 'Type', 'Trimester', 'When'].map(label => {
            const cell = element('th', label); cell.scope = 'col'; return cell;
        });
        const whenHeading = columns[3];
        headings.append(...columns);
        head.append(headings); const body = element('tbody'); table.append(head, body); scroll.append(table);
        let offset = saved.offset;
        const footer = element('div', undefined, 'class-directory-footer'), paging = element('div'), count = element('span'); count.setAttribute('role', 'status');
        const previous = button('Previous', () => { offset -= 10; render(); }); previous.setAttribute('aria-label', 'Previous work page');
        const next = button('Next', () => { offset += 10; render(); }); next.setAttribute('aria-label', 'Next work page');
        paging.append(previous, next); footer.append(paging, count);
        function render() {
            const query = search.value.trim().toLocaleLowerCase();
            const filterCount = [states, types].filter(control => control.value !== 'all').length;
            filterButton.textContent = filterCount ? `Filters and sort (${filterCount})` : 'Filters and sort';
            for (const [value, control] of viewButtons) control.setAttribute('aria-pressed', String(value === workView));
            whenHeading.textContent = workView === 'upcoming' ? 'Available on' : 'When';
            const term = terms.find(item => item.period === trimester.value);
            const selectedMonth = progressMonths(term || {from: `${active.school_year}-01-01`, to: `${active.school_year}-12-31`}).find(item => item.id === month.value);
            const range = trimester.value === 'custom' ? {from: saved.from, to: saved.to} : selectedMonth || term;
            const validDates = validProgressRange(range);
            dateCaption.hidden = !range;
            dateCaption.textContent = range ? validDates ? `Work available from ${range.from} through ${range.to}` : 'Choose a start and end date, then apply.' : '';
            const filtered = sortAssignments(assignments.filter(assignment => (workView === 'all' || (workView === 'needs-review' ? reviewCounts.has(assignment.id) : viewOf(assignment) === workView))
                && (assignment.title || '').toLocaleLowerCase().includes(query)
                && (trimester.value === 'all' || trimester.value === 'custom' || trimesterOf(assignment) === trimester.value)
                && (!range || validDates && schoolDay(assignment.release_at, timeZone) >= range.from && schoolDay(assignment.release_at, timeZone) <= range.to)
                && (states.value === 'all' || assignmentStatus(assignment) === states.value)
                && (types.value === 'all' || assignment.kind === types.value)), sort.value);
            offset = Math.min(offset, Math.max(0, Math.ceil(filtered.length / 10) - 1) * 10);
            Object.assign(saved, { view: workView, search: search.value, trimester: trimester.value, month: month.value, status: states.value, type: types.value, sort: sort.value, offset });
            states.parentElement.hidden = workView !== 'all';
            body.replaceChildren();
            for (const assignment of filtered.slice(offset, offset + 10)) {
                const row = element('tr', undefined, 'class-work-row'), title = element('th'); title.scope = 'row';
                row.dataset.workType = assignment.kind;
                const status = assignmentStatus(assignment);
                const term = assignmentTrimesterLabel(trimesterOf(assignment));
                const preview = button(assignment.title, () => {
                    if (!current(id, owner)) return;
                    closeDialog?.();
                    onReview?.({ classId: active.id, assignmentId: assignment.id, listTab: workView === 'needs-review' ? 'needs-review' : 'current' });
                });
                preview.className = 'class-table-link';
                title.append(preview);
                if (reviewCounts.has(assignment.id)) title.append(element('span', `${reviewCounts.get(assignment.id)} awaiting review`, 'class-work-review-count'));
                row.addEventListener('click', event => {
                    if (preview.contains(event.target)) return;
                    preview.focus();
                    preview.click();
                });
                const when = element('td', assignmentWhen(assignment, status, { showScheduledStatus: workView !== 'upcoming' }));
                if (assignment.due_at && ['Withdrawn', 'Closed'].includes(status)) when.prepend(element('span', `${status} · `));
                when.title = `Available: ${assignmentDate(assignment.release_at)} · Due: ${assignmentDate(assignment.due_at)}`;
                const type = assignmentTypeOptions.find(([kind]) => kind === assignment.kind)?.[1] || 'Activity';
                const typeCell = element('td'); typeCell.append(element('span', type, 'class-work-type'));
                row.append(title, typeCell, element('td', term), when); body.append(row);
            }
            if (!filtered.length) {
                const hasFilters = query || trimester.value !== 'all' || states.value !== 'all' || types.value !== 'all';
                const emptyView = {
                    current: 'No work is available now. Check Upcoming for scheduled work.',
                    'needs-review': reviewUnavailable ? 'Review counts could not be loaded. Retry or open an assignment from Current or History.' : 'No submissions need review.',
                    upcoming: 'No upcoming work is scheduled.',
                    history: 'No closed or withdrawn work yet.',
                    all: 'No work matches your search.'
                }[workView];
                const message = !assignments.length ? 'No work has been assigned to this class.'
                    : hasFilters ? 'No work matches your search.' : emptyView;
                const row = element('tr', undefined, 'class-table-empty-row'), cell = element('td', message);
                cell.colSpan = columns.length; row.append(cell); body.append(row);
            }
            previous.disabled = offset === 0; next.disabled = offset + 10 >= filtered.length;
            paging.hidden = filtered.length <= 10;
            count.textContent = paging.hidden
                ? `${filtered.length} ${filtered.length === 1 ? 'assignment' : 'assignments'}`
                : `Work ${offset + 1}–${Math.min(offset + 10, filtered.length)} of ${filtered.length}`;
        }
        search.addEventListener('input', () => { offset = 0; render(); });
        trimester.addEventListener('change', () => { saved.month = ''; syncMonths(); offset = 0; render(); });
        month.addEventListener('change', () => { offset = 0; render(); });
        for (const control of [states, types, sort]) control.addEventListener('change', () => { offset = 0; render(); });
        block.append(viewBar, toolbar, dates, dateCaption, advanced);
        if (reviewUnavailable) {
            const notice = element('p', 'Review counts are unavailable. You can still open assignments. '); notice.setAttribute('role', 'status');
            notice.append(button('Retry review counts', () => show({ classId: active.id, workView, refresh: true })));
            block.append(notice);
        }
        block.append(scroll, footer); root.append(block); render();
    }
    async function show(context = {}) {
        const { classId = null, tab = 'work', workView, resetWork = false, refresh = false } = context;
        if (destroyed) return;
        clearHeader();
        closeDialog?.(); closeDialog = null;
        controller?.abort(); controller = new AbortController();
        const signal = controller.signal, id = ++generation, owner = getUserId();
        if (stateOwner !== owner) { workStates.clear(); studentStates.clear(); directoryState = {}; stateOwner = owner; }
        if (resetWork) workStates.delete(classId);
        const changedClass = route.classId !== classId;
        route = { ...context, classId, tab: ['students', 'completion'].includes(tab) ? tab : 'work' };
        root.classList.add('classrooms');
        root.classList.toggle('class-detail', Boolean(classId));
        root.replaceChildren(element('h2', classId ? (route.tab === 'students' ? 'Students' : 'Classwork') : 'My classes', 'classrooms-page-title'), status);
        status.textContent = owner ? '' : 'Sign in to see your classes.';
        root.setAttribute('aria-busy', String(Boolean(owner)));
        if (!owner) return;
        let placeholder = createClassWorkspaceLoading({ classId, tab: route.tab, includeNavigation: Boolean(classId) });
        root.append(placeholder);
        try {
            if (refresh) await repository.invalidateWorkspaceCache?.();
            if (!current(id, owner)) return;
            const classes = await repository.listClasses({ signal });
            if (!current(id, owner)) return;
            onClassesLoaded?.(classes);
            if (!classId) {
                const [subjects, years] = await Promise.all([repository.listSubjects({ signal }), schoolData.listYears(schoolContext.getSchoolId(), { signal })]);
                if (!current(id, owner)) return;
                renderDirectory(classes, subjects, years);
            } else {
                const active = classes.find(c => c.id === classId);
                if (!active) {
                    root.append(button('All classes', () => navigate({ classId: null, tab: 'students' })));
                    status.textContent = 'This class is unavailable. Choose another class.'; return;
                }
                renderClassHeader(active, id, owner, signal);
                if (!current(id, owner)) return;
                placeholder.remove();
                placeholder = createClassWorkspaceLoading({ classId, tab: route.tab });
                root.append(placeholder);
                if (route.tab === 'completion') {
                    const back = button('Back to classwork', () => navigate({ classId: active.id, tab: 'work' }));
                    back.classList.add('teacher-completion-back'); root.append(back);
                    const { showClassCompletionBoard } = await import('./teacherClassCompletionBoard.js');
                    if (!current(id, owner)) return;
                    await showClassCompletionBoard({ root, repository, classId: active.id, schoolYear: active.school_year,
                        context: route, signal, isCurrent: () => current(id, owner),
                        onNavigate: next => navigate({ ...route, ...next }),
                        onStudentProgress: (studentId, details) => onStudent?.({ ...details, studentId, tab: 'assigned' }) });
                } else if (route.tab === 'work') await renderWork(active, id, owner, signal, workView);
                else await renderStudents(active, id, owner, signal);
                if (!current(id, owner)) return;
                const panel = root.lastElementChild;
                panel.setAttribute('role', 'region');
                if (!panel.hasAttribute('aria-label')) panel.setAttribute('aria-label', route.tab === 'completion' ? 'Completion board' : route.tab === 'students' ? 'Class students' : 'Class work');
            }
            if (current(id, owner)) status.textContent = '';
        } catch (error) {
            if (current(id, owner)) {
                status.textContent = '';
                const { showSectionLoadError, isAccessFailure } = await import('./ui/sectionRecovery.js');
                if (!current(id, owner)) return;
                const errorPanel = element('section');
                const notice = showSectionLoadError(errorPanel, { label: 'classes', error, current: () => current(id, owner),
                    retry: () => show({ ...route, refresh: true }) });
                notice?.querySelector('button')?.classList.add('class-loading-retry');
                if (isAccessFailure(error)) root.replaceChildren();
                errorPanel.setAttribute('role', 'region');
                errorPanel.setAttribute('aria-label', route.tab === 'students' ? 'Class students' : 'Class work');
                root.append(errorPanel);
            }
        } finally {
            if (current(id, owner)) {
                placeholder.remove(); root.setAttribute('aria-busy', 'false');
                if (changedClass && headerRoot) window.scrollTo({ top: 0, behavior: 'instant' });
            }
        }
    }
    function hide() { clearHeader(); root.removeAttribute('aria-busy'); generation++; controller?.abort(); closeDialog?.(); closeDialog = null; root.replaceChildren(); }
    return { show, hide, destroy() { destroyed = true; workStates.clear(); studentStates.clear(); hide(); } };
}
