import { compactFilter } from './compactAssignmentControls.js';
import { classProgressReportHash } from './services/classProgressReportRoute.js';
import { validProgressRange } from './teacherClassProgressModel.js';
import { renderClassProgressReport, renderReportScope, reportElement as element } from './classProgressReportView.js';

const pageSize = 15;

function createShareIcon() {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    /** @type {Array<[string, Record<string, string>]>} */
    const shapes = [
        ['path', { d: 'M4 12v7a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7' }],
        ['polyline', { points: '16 6 12 2 8 6' }],
        ['line', { x1: '12', y1: '2', x2: '12', y2: '15' }]
    ];
    for (const [tag, attrs] of shapes) {
        const node = document.createElementNS(ns, tag);
        for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
        svg.append(node);
    }
    return svg;
}

export function createProgressReportPanel({ active, roster, repository, signal, isCurrent, getDates }) {
    const trigger = element('button');
    trigger.type = 'button';
    trigger.className = 'btn secondary-btn progress-report-trigger';
    trigger.append(createShareIcon(), element('span', 'Share report'));

    const dialog = element('dialog');
    dialog.className = 'class-workspace-dialog progress-report-dialog';
    dialog.setAttribute('aria-label', 'Share progress report');
    const header = element('div');
    header.className = 'progress-report-dialog__header';
    const heading = element('h3', 'Share progress report');
    const closeBtn = element('button', '×');
    closeBtn.type = 'button';
    closeBtn.className = 'btn text-btn progress-report-dialog__close';
    closeBtn.setAttribute('aria-label', 'Close progress report');
    header.append(heading, closeBtn);

    const controls = element('div');
    controls.className = 'progress-report-controls';
    const unit = compactFilter(controls, 'Vocabulary unit', [['', 'All units']], 'Report vocabulary unit');
    const scope = element('div'), message = element('p'), preview = element('div'), results = element('div');
    const copy = element('button', 'Copy report link');
    const manualLink = element('input');
    manualLink.readOnly = true;
    manualLink.hidden = true;
    manualLink.setAttribute('aria-label', 'Report link');
    copy.type = 'button';
    copy.className = 'btn primary-btn';
    copy.disabled = true;
    controls.append(copy);
    const copyStatus = element('p');
    copyStatus.className = 'progress-report-status';
    copyStatus.setAttribute('role', 'status');
    message.className = 'progress-report-status';
    message.setAttribute('role', 'status');
    preview.className = 'progress-report-details';
    const body = element('div');
    body.className = 'progress-report-dialog__body';
    body.append(controls, manualLink, copyStatus, scope, message, results, preview);
    dialog.append(header, body);
    const students = [...roster].sort((a, b) => a.name.localeCompare(b.name) || a.studentId.localeCompare(b.studentId));
    let page = 0, read, link = '';

    function renderPage(reports) {
        const table = element('table');
        table.setAttribute('aria-label', 'Class report progress');
        const headings = table.createTHead().insertRow();
        for (const label of ['Student', 'Required activities completed']) {
            const cell = element('th', label);
            cell.scope = 'col';
            headings.append(cell);
        }
        const body = table.createTBody();
        for (const report of reports.sort((a, b) => a.student.name.localeCompare(b.student.name))) {
            const row = body.insertRow();
            const button = element('button', report.student.name);
            button.type = 'button';
            button.className = 'class-table-link';
            button.addEventListener('click', () => {
                renderClassProgressReport(preview, report);
                preview.querySelector('h2').tabIndex = -1;
                preview.querySelector('h2').focus();
            });
            row.insertCell().append(button);
            const { completed, required, unknown } = report.summary;
            const count = required ? `${completed} / ${required}` : 'No known required work';
            row.insertCell().textContent = unknown ? `${count} · ${unknown} with unknown requirements` : count;
        }
        if (reports.length) results.append(table);
        if (students.length <= pageSize) return;
        const navigation = element('div');
        navigation.className = 'progress-report-paging';
        /** @type {Array<[string, number, boolean]>} */
        const pagingControls = [
            ['Previous students', page - 1, page === 0],
            ['Next students', page + 1, (page + 1) * pageSize >= students.length]
        ];
        for (const [label, nextPage, disabled] of pagingControls) {
            const button = element('button', label);
            button.type = 'button';
            button.className = 'btn secondary-btn';
            button.disabled = disabled;
            button.addEventListener('click', () => { page = nextPage; void refresh(); });
            navigation.append(button);
        }
        results.append(navigation);
    }

    async function refresh(resetPage = false) {
        if (resetPage) page = 0;
        read?.abort();
        copy.disabled = true;
        manualLink.hidden = true;
        copyStatus.textContent = '';
        link = '';
        results.replaceChildren();
        preview.replaceChildren();
        scope.replaceChildren();
        if (!dialog.open || signal.aborted || !isCurrent()) return;
        const filters = { classId: active.id, ...getDates(), vocabularyId: unit.value || null };
        if (!validProgressRange(filters)) {
            message.textContent = 'Apply a valid date range to share a report.';
            return;
        }
        if (filters.activity === 'reading-check') filters.vocabularyId = null;
        unit.disabled = true;
        message.textContent = 'Loading class report…';
        const controller = read = new AbortController();
        const current = () => !controller.signal.aborted && isCurrent();
        const studentIds = students.slice(page * pageSize, (page + 1) * pageSize).map(student => student.studentId);
        try {
            const { units, reports } = await repository.teacherClassReportPage({ ...filters, studentIds }, { signal: controller.signal });
            if (!current()) return;
            unit.replaceChildren(new Option('All units', ''), ...units.map(item => new Option(item.name, item.id)));
            const selected = units.find(item => item.id === filters.vocabularyId);
            if (filters.vocabularyId && !selected) {
                unit.value = '';
                await refresh();
                return;
            }
            unit.value = filters.vocabularyId || '';
            unit.disabled = filters.activity === 'reading-check';
            renderReportScope(scope, { className: active.name, ...filters, vocabularyName: selected?.name || 'All units' });
            const url = new URL('student.html', window.location.href);
            url.hash = classProgressReportHash(filters);
            link = url.href;
            copy.disabled = false;
            message.textContent = reports.length ? 'Choose a student to view their report.' : 'No active students on this page.';
            renderPage(reports);
        } catch {
            if (!current()) return;
            unit.disabled = false;
            message.textContent = 'The class report could not load.';
            const retry = element('button', 'Retry class report');
            retry.type = 'button';
            retry.className = 'btn secondary-btn';
            retry.addEventListener('click', () => void refresh());
            results.append(retry);
        }
    }

    async function copyLink() {
        if (!link || signal.aborted || !isCurrent()) return;
        const copied = link;
        try {
            await navigator.clipboard.writeText(copied);
            if (link === copied) copyStatus.textContent = 'Report link copied.';
        } catch {
            if (link !== copied) return;
            manualLink.value = copied;
            manualLink.hidden = false;
            manualLink.focus();
            manualLink.select();
            copyStatus.textContent = 'Copy the selected link to share it.';
        }
    }
    copy.addEventListener('click', () => void copyLink());
    const closeDialog = () => {
        read?.abort();
        if (dialog.open) dialog.close();
        if (trigger.isConnected) trigger.focus();
    };
    trigger.addEventListener('click', () => {
        if (!dialog.open) dialog.showModal();
        void refresh(true);
    });
    closeBtn.addEventListener('click', closeDialog);
    dialog.addEventListener('cancel', event => { event.preventDefault(); closeDialog(); });
    dialog.addEventListener('click', event => { if (event.target === dialog) closeDialog(); });
    signal.addEventListener('abort', () => { read?.abort(); if (dialog.open) dialog.close(); }, { once: true });
    unit.addEventListener('change', () => void refresh(true));
    return { trigger, dialog, panel: dialog, refresh };
}
