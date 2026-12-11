import { compactFilter } from './compactAssignmentControls.js';
import { classProgressReportHash } from './services/classProgressReportRoute.js';
import { validProgressRange } from './teacherClassProgressModel.js';
import { renderClassProgressReport, renderReportScope, reportElement as element } from './classProgressReportView.js';

const pageSize = 15;

export function createProgressReportPanel({ active, roster, repository, signal, isCurrent, getDates }) {
    const panel = element('details');
    panel.className = 'progress-report-panel';
    panel.append(element('summary', 'Share a progress report'));
    const unit = compactFilter(panel, 'Vocabulary unit', [['', 'All units']], 'Report vocabulary unit');
    const scope = element('div'), message = element('p'), preview = element('div'), results = element('div');
    const copy = element('button', 'Copy report link');
    const manualLink = element('input');
    manualLink.readOnly = true;
    manualLink.hidden = true;
    manualLink.setAttribute('aria-label', 'Report link');
    copy.type = 'button';
    copy.className = 'btn secondary-btn';
    copy.disabled = true;
    const copyStatus = element('p');
    copyStatus.setAttribute('role', 'status');
    message.setAttribute('role', 'status');
    preview.className = 'progress-report-details';
    panel.append(scope, copy, manualLink, copyStatus, message, results, preview);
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
        for (const [label, nextPage, disabled] of [['Previous students', page - 1, page === 0],
            ['Next students', page + 1, (page + 1) * pageSize >= students.length]]) {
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
        if (!panel.open || signal.aborted || !isCurrent()) return;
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
    signal.addEventListener('abort', () => read?.abort(), { once: true });
    panel.addEventListener('toggle', () => void refresh(true));
    unit.addEventListener('change', () => void refresh(true));
    return { panel, refresh };
}
