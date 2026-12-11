import { compactFilter } from '../compactAssignmentControls.js';
import { reportElement as element, renderStudentProgressReport } from '../classProgressReportView.js';
import { formatUtcDateOnly, parseUtcDateOnly } from '../services/dateOnly.js';
import { progressActivities, schoolDay, validProgressRange } from '../teacherClassProgressModel.js';

export async function showStudentMyProgress(root, { repository, school, signal, isCurrent, preferredClassId }) {
    const status = element('p');
    status.setAttribute('role', 'status');
    root.replaceChildren(status);
    if (!school) {
        status.textContent = 'Sign in with your school account to see your progress.';
        return;
    }

    async function loadClasses() {
        status.textContent = 'Loading your classes…';
        root.replaceChildren(status);
        try {
            const classes = (await repository.listMyClasses({ signal })).filter(item => !item.archived && item.schoolId === school.id);
            if (!isCurrent()) return;
            if (!classes.length) {
                status.textContent = 'Join a class to see your progress.';
                return;
            }
            mountFilters(classes);
        } catch {
            if (!isCurrent()) return;
            status.textContent = 'Your classes could not load.';
            root.append(retryButton(loadClasses));
        }
    }

    function mountFilters(classes) {
        const form = element('form');
        form.className = 'my-progress-filters';
        const classroom = compactFilter(form, 'Class', classes.map(item => [item.id, [item.subjectName, item.name].filter(Boolean).join(' · ')]));
        if (classes.some(item => item.id === preferredClassId)) classroom.value = preferredClassId;
        const period = compactFilter(form, 'Period', [['current', 'This month'], ['previous', 'Last month'], ['custom', 'Custom dates']]);
        const addDate = label => {
            const field = element('label', label);
            const input = element('input');
            input.type = 'date';
            input.required = true;
            field.append(input);
            form.append(field);
            return input;
        };
        const from = addDate('Available from'), to = addDate('Available through');
        const activity = compactFilter(form, 'Activity', [['', 'All activities'], ...progressActivities]);
        const unit = compactFilter(form, 'Vocabulary unit', [['', 'All units']]);
        const apply = element('button', 'Show progress');
        apply.type = 'submit';
        apply.className = 'btn secondary-btn';
        form.append(apply);
        const results = element('div');
        root.replaceChildren(form, results);
        let read, rangeKey = '', unfiltered;

        function updateDates() {
            const custom = period.value === 'custom';
            from.parentElement.hidden = to.parentElement.hidden = !custom;
            from.disabled = to.disabled = !custom;
            if (custom) return;
            const first = parseUtcDateOnly(schoolDay(Date.now(), school.timezone || 'UTC'));
            first.setUTCDate(1);
            if (period.value === 'previous') first.setUTCMonth(first.getUTCMonth() - 1);
            const last = new Date(first);
            last.setUTCMonth(last.getUTCMonth() + 1, 0);
            from.value = formatUtcDateOnly(first);
            to.value = formatUtcDateOnly(last);
        }

        function clearReport() {
            read?.abort();
            results.replaceChildren();
        }

        async function loadReport() {
            clearReport();
            const filters = { classId: classroom.value, from: from.value, to: to.value };
            if (!validProgressRange(filters)) {
                status.textContent = 'Choose an end date on or after the start date.';
                results.append(status);
                return;
            }
            const controller = read = new AbortController();
            const requestSignal = controller.signal;
            signal.addEventListener('abort', () => controller.abort(), { once: true, signal: requestSignal });
            const current = () => isCurrent() && !requestSignal.aborted;
            status.textContent = 'Loading your progress report…';
            results.append(status);
            const scope = [filters.classId, filters.from, filters.to].join(':');
            unit.disabled = true;
            try {
                if (scope !== rangeKey || (!activity.value && !unit.value)) {
                    const report = await repository.classProgressReport(filters, { signal: requestSignal });
                    if (!current()) return;
                    const selected = unit.value;
                    unit.replaceChildren(new Option('All units', ''), ...report.vocabularyUnits.map(([id, title]) => new Option(title, id)));
                    unit.value = report.vocabularyUnits.some(([id]) => id === selected) ? selected : '';
                    unfiltered = report;
                    rangeKey = scope;
                }
                if (activity.value === 'reading-check') unit.value = '';
                const report = activity.value || unit.value
                    ? await repository.classProgressReport({ ...filters, activity: activity.value || null, vocabularyId: unit.value || null }, { signal: requestSignal })
                    : unfiltered;
                if (current()) renderStudentProgressReport(results, report, current);
            } catch (error) {
                if (!current()) return;
                status.textContent = error?.code === '42501'
                    ? 'This report is unavailable for your account.'
                    : 'Your report could not load.';
                if (error?.code !== '42501') results.append(retryButton(loadReport));
            } finally {
                if (current()) unit.disabled = activity.value === 'reading-check';
            }
        }

        form.addEventListener('submit', event => {
            event.preventDefault();
            void loadReport();
        });
        form.addEventListener('input', () => {
            clearReport();
            unit.disabled = activity.value === 'reading-check';
        });
        period.addEventListener('change', updateDates);
        activity.addEventListener('change', () => {
            if (activity.value === 'reading-check') unit.value = '';
            unit.disabled = activity.value === 'reading-check';
        });
        updateDates();
        void loadReport();
    }

    await loadClasses();
}

function retryButton(load) {
    const button = element('button', 'Try again');
    button.type = 'button';
    button.className = 'btn secondary-btn';
    button.addEventListener('click', () => void load());
    return button;
}
