import { reportActivityDetails, reportCompletionSummary, reportDateFormatter, reportScope, reportScopeEntries } from './classProgressReportPresentation.js';
import '../css/class-progress-report.css';

export function reportElement(tag, text) {
    const element = document.createElement(tag);
    if (text !== undefined) element.textContent = text;
    return element;
}

export function renderReportScope(root, { className, from, to, activity, vocabularyName }) {
    const scope = reportElement('dl');
    scope.className = 'progress-report-scope';
    for (const [label, value] of reportScopeEntries({ className, from, to, activity, vocabularyName })) {
        const item = reportElement('div');
        item.append(reportElement('dt', label), reportElement('dd', value));
        scope.append(item);
    }
    root.replaceChildren(scope);
}

export function renderClassProgressReport(root, report, action) {
    const { student, summary, assignments } = report;
    const identity = reportElement('h2', [student.name, student.section].filter(Boolean).join(' · '));
    const scope = reportElement('div');
    renderReportScope(scope, reportScope(report));
    root.replaceChildren(identity, scope);
    if (!assignments.length) {
        root.append(reportElement('p', 'No required work matches this report.'));
        return;
    }
    if (action) root.append(action);
    root.append(reportElement('p', reportCompletionSummary(summary)));
    const date = reportDateFormatter(report.class.timezone);
    for (const assignment of assignments) {
        const group = reportElement('section');
        group.append(reportElement('h3', assignment.title));
        group.append(reportElement('p', `Available ${date.format(new Date(assignment.releaseAt))}`));
        if (!assignment.requirementsKnown) {
            group.append(reportElement('p', 'Requirements unavailable.'));
        } else {
            const list = reportElement('ul');
            for (const activity of assignment.activities) {
                list.append(reportElement('li', reportActivityDetails(activity, date).join(' · ')));
            }
            group.append(list);
        }
        root.append(group);
    }
}

function createReportDownload(report, isCurrent, downloadMessage) {
    const action = reportElement('div');
    action.className = 'progress-report-download';
    const download = reportElement('button', 'Download PDF');
    download.type = 'button';
    download.className = 'btn primary-btn';
    const status = reportElement('p');
    status.setAttribute('role', 'status');
    action.append(download, status);

    const current = () => action.isConnected && isCurrent();
    download.addEventListener('click', async () => {
        if (download.disabled || !current()) return;
        download.disabled = true;
        status.textContent = 'Preparing PDF…';
        try {
            const { classProgressReportFilename, createClassProgressReportPdf } = await import('./classProgressReportPdf.js');
            if (!current()) return;
            const url = URL.createObjectURL(createClassProgressReportPdf(report));
            try {
                const link = reportElement('a');
                link.href = url;
                link.download = classProgressReportFilename(report);
                action.append(link);
                link.click();
                link.remove();
            } finally {
                setTimeout(() => URL.revokeObjectURL(url), 1000);
            }
            status.textContent = downloadMessage;
        } catch {
            if (current()) status.textContent = 'The PDF could not download. Try again.';
        } finally {
            if (current()) download.disabled = false;
        }
    });
    return action;
}

export function renderStudentProgressReport(root, report, isCurrent, downloadMessage = 'Your PDF is ready.') {
    const action = report.assignments.length ? createReportDownload(report, isCurrent, downloadMessage) : null;
    renderClassProgressReport(root, report, action);
}

export async function showLinkedClassProgressReport(root, filters, { repository, signal, isCurrent }) {
    const status = reportElement('p');
    status.setAttribute('role', 'status');
    root.replaceChildren(status);
    if (!filters) {
        status.textContent = 'This report link is incomplete or invalid. Ask your teacher for a new link.';
        return;
    }
    async function load() {
        status.textContent = 'Loading your progress report…';
        root.replaceChildren(status);
        try {
            const report = await repository.classProgressReport(filters, { signal });
            if (isCurrent()) renderStudentProgressReport(root, report, isCurrent,
                'Attach the downloaded PDF to your Google Classroom assignment.');
        } catch (error) {
            if (!isCurrent()) return;
            if (error?.code === '42501') {
                status.textContent = 'This report is unavailable for your account. Make sure you signed in with your class account.';
                return;
            }
            status.textContent = 'Your report could not load.';
            const retry = reportElement('button', 'Try again');
            retry.type = 'button';
            retry.className = 'btn secondary-btn';
            retry.addEventListener('click', () => void load());
            root.append(retry);
        }
    }
    await load();
}
