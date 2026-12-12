import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { reportActivityDetails, reportActivityLabel, reportCompletionSummary, reportDateFormatter, reportScope, reportScopeEntries } from './classProgressReportPresentation.js';

function filenamePart(value, maxLength) {
    const clean = value.normalize('NFC').replace(/[<>:"/\\|?*\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/g, ' ').trim();
    return Array.from(clean).slice(0, maxLength).join('').replace(/[. ]+$/u, '');
}

export function classProgressReportFilename(report) {
    const { from, to, activity, vocabularyId, vocabularyName } = reportScope(report);
    const parts = [
        'Sparks Progress', filenamePart(report.student.name, 50) || 'Student', from === to ? from : `${from} to ${to}`,
        activity && filenamePart(reportActivityLabel(activity), 28), vocabularyId && filenamePart(vocabularyName, 28)
    ];
    return parts.filter(Boolean).join(' - ') + '.pdf';
}

export function createClassProgressReportPdf(report) {
    const doc = new jsPDF({ unit: 'mm', format: 'letter', compress: true });
    const title = 'Sparks progress report';
    doc.setProperties({ title });
    const margin = { left: 15, right: 15, top: 15, bottom: 17 };
    /** @type {[number, number, number]} */
    const ink = [25, 40, 58];
    const scope = reportScopeEntries(reportScope(report));
    const profile = [['Student', report.student.name]];
    if (report.student.section) profile.push(['Section', report.student.section]);

    doc.setTextColor(...ink);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(21);
    doc.text(title, margin.left, 20);

    autoTable(doc, {
        startY: 26,
        margin,
        theme: 'plain',
        body: [...profile, ...scope],
        styles: { fontSize: 10, textColor: ink, cellPadding: 1.6 },
        columnStyles: { 0: { cellWidth: 34, fontStyle: 'bold' } }
    });

    const summaryY = /** @type {any} */ (doc).lastAutoTable.finalY + 8;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.text(reportCompletionSummary(report.summary), margin.left, summaryY);

    const date = reportDateFormatter(report.class.timezone);
    const body = report.assignments.flatMap(assignment => {
        const title = `${assignment.title}\nAvailable ${date.format(new Date(assignment.releaseAt))}`;
        if (!assignment.requirementsKnown) return [[title, 'Requirements unavailable', '']];
        return assignment.activities.map(activity => {
            const [label, status, ...evidence] = reportActivityDetails(activity, date);
            return [title, `${label}\n${status}`, evidence.join('\n')];
        });
    });
    autoTable(doc, {
        startY: summaryY + 5,
        margin,
        head: [['Assignment', 'Activity and status', 'Completion and results']],
        body,
        showHead: 'everyPage',
        rowPageBreak: 'avoid',
        styles: { fontSize: 10, cellPadding: 3, overflow: 'linebreak', textColor: ink, valign: 'top' },
        headStyles: { fillColor: [37, 60, 87], textColor: 255 },
        alternateRowStyles: { fillColor: [241, 245, 249] },
        columnStyles: { 0: { cellWidth: 74 }, 1: { cellWidth: 47 } }
    });

    const pageCount = doc.getNumberOfPages();
    for (let page = 1; page <= pageCount; page++) {
        doc.setPage(page);
        const bottom = doc.internal.pageSize.getHeight() - 9;
        const right = doc.internal.pageSize.getWidth() - margin.right;
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(9);
        doc.setTextColor(75, 88, 104);
        doc.text(`Page ${page} of ${pageCount}`, right, bottom, { align: 'right' });
    }
    return doc.output('blob');
}
