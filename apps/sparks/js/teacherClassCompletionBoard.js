import { node, action, inputField, selectField } from './teacherAssignmentUi.js';
import { buildClassCompletionBoard } from './teacherClassCompletionBoardModel.js';
import { schoolContext } from './services/schoolContext.js';
import { schoolDateTimeToISO, schoolDateTimeValue, formatSchoolTime } from './services/schoolTime.js';
import '../css/teacher-class-completion-board.css';

const offset = value => Number.isSafeInteger(Number(value)) && Number(value) >= 0 ? Number(value) : 0;
const pageLabel = (label, offset, count, total, empty) => count ? `${label} ${offset + 1}–${offset + count} of ${total}`
    : total ? `${label}: ${total} · Page unavailable` : empty;

/** @param {{ root: HTMLElement, repository: any, classId: string, schoolYear: number, context?: Record<string, any>, signal?: AbortSignal, isCurrent: () => boolean, onNavigate: (next: any) => void, onStudentProgress?: (studentId: any, details?: any) => void }} options */
export async function showClassCompletionBoard({ root, repository, classId, schoolYear, context = {}, signal, isCurrent, onNavigate, onStudentProgress }) {
    const section = node('section', undefined, 'teacher-completion-board');
    section.append(node('h3', 'Completion board'));
    root.append(section);
    const timeZone = schoolContext.getSchool()?.timezone || 'America/Panama';
    const state = { classId, tab: 'completion', boardKind: ['all', 'vocabulary', 'spark'].includes(context.boardKind) ? context.boardKind : 'all',
        boardSearch: context.boardSearch || '', boardFrom: context.boardFrom || '', boardTo: context.boardTo || '',
        studentOffset: offset(context.studentOffset), assignmentOffset: offset(context.assignmentOffset) };
    const form = node('form', undefined, 'teacher-completion-filters');
    const kind = selectField(form, 'Material', 'kind', [['all', 'All materials'], ['vocabulary', 'Vocabulary'], ['spark', 'Reading']]); kind.value = state.boardKind;
    kind.setAttribute('aria-label', 'Material');
    const search = inputField(form, 'Assignment title', 'search', 'search'); search.value = state.boardSearch; search.maxLength = 200;
    const period = node('details', undefined, 'teacher-completion-period'); period.open = Boolean(state.boardFrom || state.boardTo);
    period.append(node('summary', 'Release period'));
    const dates = node('div', undefined, 'teacher-completion-dates'); period.append(dates); form.append(period);
    const from = inputField(dates, 'Released from', 'from', 'datetime-local');
    const to = inputField(dates, 'Released before', 'to', 'datetime-local');
    const message = node('p'); message.setAttribute('role', 'status');
    try { from.value = schoolDateTimeValue(state.boardFrom, timeZone); to.value = schoolDateTimeValue(state.boardTo, timeZone); }
    catch { message.textContent = 'The saved period is invalid. Choose the dates again.'; }
    const apply = action('Apply filters', () => {}); apply.type = 'submit'; form.append(apply);
    form.addEventListener('submit', event => {
        event.preventDefault(); if (!isCurrent()) return;
        try {
            const boardFrom = schoolDateTimeToISO(from.value, timeZone), boardTo = schoolDateTimeToISO(to.value, timeZone);
            if (boardFrom && boardTo && boardFrom >= boardTo) throw new Error('Released before must be later than Released from.');
            onNavigate({ ...state, boardKind: kind.value, boardSearch: search.value.trim(), boardFrom, boardTo, studentOffset: 0, assignmentOffset: 0 });
        } catch (error) { message.textContent = error.message; }
    });
    section.append(form, node('p', `${schoolYear} · ${timeZone} · Current work totals for this page.`), message);
    const content = node('div'); section.append(content); message.textContent ||= 'Loading completion…';
    try {
        const report = await repository.classCompletionBoard({ classId, schoolYear, kind: state.boardKind, search: state.boardSearch,
            releaseFrom: state.boardFrom || null, releaseTo: state.boardTo || null, studentOffset: state.studentOffset, assignmentOffset: state.assignmentOffset }, { signal });
        if (!isCurrent()) return;
        const board = buildClassCompletionBoard(report, Date.parse(report.asOf));
        message.textContent = '';
        const pages = node('nav', undefined, 'teacher-completion-pages'); pages.setAttribute('aria-label', 'Completion board pages');
        const studentPages = node('div', undefined, 'teacher-completion-page-group'), assignmentPages = node('div', undefined, 'teacher-completion-page-group');
        const pageButton = (group, label, next, disabled) => {
            const button = action(label.startsWith('Previous') ? 'Previous' : 'Next', () => { if (isCurrent()) onNavigate({ ...state, ...next }); });
            button.setAttribute('aria-label', label); button.disabled = disabled; group.append(button);
        };
        studentPages.append(node('p', pageLabel('Students', state.studentOffset, board.rows.length, report.totalStudents, 'No current students')));
        pageButton(studentPages, 'Previous students', { studentOffset: Math.max(0, state.studentOffset - 25) }, state.studentOffset === 0);
        pageButton(studentPages, 'Next students', { studentOffset: state.studentOffset + 25 }, state.studentOffset + board.rows.length >= report.totalStudents);
        assignmentPages.append(node('p', pageLabel('Assignments', state.assignmentOffset, report.columns.length, report.totalAssignments, 'No matching assignments')));
        pageButton(assignmentPages, 'Previous assignments', { assignmentOffset: Math.max(0, state.assignmentOffset - 5) }, state.assignmentOffset === 0);
        pageButton(assignmentPages, 'Next assignments', { assignmentOffset: state.assignmentOffset + 5 }, state.assignmentOffset + report.columns.length >= report.totalAssignments);
        pages.append(studentPages, assignmentPages);
        content.append(pages);
        if (!board.rows.length || !report.columns.length) {
            const reason = !board.rows.length ? report.totalStudents
                ? 'This student page is no longer available. Use Previous students.' : 'No students are currently enrolled in this class.'
                : report.totalAssignments ? 'This assignment page is no longer available. Use Previous assignments.' : 'No assignments match these filters.';
            content.append(node('p', reason)); return;
        }
        const scroll = node('div', undefined, 'teacher-completion-scroll'); scroll.tabIndex = 0; scroll.setAttribute('role', 'region'); scroll.setAttribute('aria-label', 'Student completion matrix');
        const table = node('table', undefined, 'teacher-completion-table'); table.append(node('caption', `${report.class.name} · Student completion`));
        const head = node('thead'), headers = node('tr'); const studentHeader = node('th', 'Student'); studentHeader.scope = 'col'; headers.append(studentHeader);
        for (const column of report.columns) {
            const th = node('th'); th.scope = 'col'; th.append(node('span', column.title), node('small', column.kind === 'spark' ? 'Reading' : 'Vocabulary'),
                node('small', `Available ${formatSchoolTime(column.releaseAt, timeZone)}`), node('small', column.dueAt ? `Due ${formatSchoolTime(column.dueAt, timeZone)}` : 'No deadline'));
            headers.append(th);
        }
        const totalHeader = node('th', 'Checks in this page'); totalHeader.scope = 'col'; headers.append(totalHeader); head.append(headers); table.append(head);
        const body = node('tbody');
        for (const row of board.rows) {
            const tr = node('tr'), identity = node('th', row.name); identity.scope = 'row'; tr.append(identity);
            for (const cell of row.cells) {
                const td = node('td'); const details = `${cell.status}${cell.required === null ? '' : ` · ${cell.completed}/${cell.required}`}`;
                const open = action(details, () => { if (isCurrent()) onStudentProgress?.(row.studentId, { classId, assignmentId: cell.assignmentId, schoolYear }); });
                open.setAttribute('aria-label', `${row.name} · ${report.columns.find(column => column.id === cell.assignmentId).title} · ${details}`);
                td.append(open, node('small', cell.lifecycle));
                if (cell.overdue) td.append(node('small', 'Past due · unfinished'));
                tr.append(td);
            }
            const total = node('td', row.summary.required === null ? 'Unavailable requirements' : `${row.summary.completed}/${row.summary.required} complete`);
            if (row.summary.awaitingReview) total.append(node('small', `${row.summary.awaitingReview} awaiting review`));
            tr.append(total); body.append(tr);
        }
        table.append(body); scroll.append(table); content.append(scroll);
    } catch (error) {
        if (!isCurrent() || signal?.aborted) return;
        message.textContent = error.message || 'Could not load completion. Please try again.';
        content.replaceChildren(action('Retry completion', () => { if (isCurrent()) onNavigate(state); }));
    }
}
