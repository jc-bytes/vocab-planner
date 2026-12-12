import { schoolContext } from '../services/schoolContext.js';
import { schoolDay } from '../teacherClassProgressModel.js';
import { reportActivityLabel, reportRunningAccuracy } from '../classProgressReportPresentation.js';
import { formatVocabularyPurpose, getVocabularyPurposeClass, scheduleFirstVocabularyPreload } from './studentVocabularyPresentation.js';
import { createLibraryChoiceCard, createLibraryRowList, createLibraryRow } from '../learningLibraryView.js';
import { createVocabularyCard, formatVocabularyCardTitle, formatVocabularyCardDescription } from '../vocabularyCardView.js';
import { formatClassSparkHeading } from './studentClassSparkModel.js';
import { createElement, escapeHtml, refreshIcons } from '../main.js';
import { getSubjectBySlug, getVocabSubjectSlug, preloadVocabularyFile } from '../services/vocabularyApi.js';

export class StudentActivityBrowserCards {
    constructor(browser) {
        this.browser = browser;
        this.activities = browser.activities;
        this.sm = browser.sm;
        this.calendar = browser.calendar;
        this.schedule = browser.schedule;
        this.vocabularyData = browser.vocabularyData;
    }

    createStudentLibraryChoiceCard(options) { return createLibraryChoiceCard(options); }
    createStudentVocabRowList(headers = []) { return createLibraryRowList(headers); }
    createStudentVocabRow(options) { return createLibraryRow(options); }

    refreshIcons(root = document) {
        refreshIcons(root);
    }

    renderVocabularyGroups(container, vocabs) {
        const visibleVocabs = this.schedule.filterStudentAvailableVocabulary(vocabs);
        const grouped = visibleVocabs.reduce((groups, vocab) => {
            const key = this.schedule.getVocabTrimesterKey(vocab);
            if (!groups[key]) groups[key] = [];
            groups[key].push(vocab);
            return groups;
        }, {});

        ['IT', 'IIT', 'IIIT', 'other'].forEach(trimester => {
            const trimesterVocabs = grouped[trimester];
            if (!trimesterVocabs || trimesterVocabs.length === 0) return;

            const group = createElement('section', 'vocab-trimester-group');
            const heading = createElement('div', 'vocab-trimester-heading');
            heading.innerHTML = `
                <h3>${this.schedule.getTrimesterLabel(trimester)}</h3>
                <span>${trimesterVocabs.length} ${trimesterVocabs.length === 1 ? 'unit' : 'units'}</span>
            `;

            const monthGroups = this.schedule.buildVocabularyMonthGroups(trimesterVocabs);
            const monthList = createElement('div', 'student-vocab-month-list');
            Array.from(monthGroups.entries())
                .sort(([monthA], [monthB]) => this.schedule.getMonthOrder(monthA) - this.schedule.getMonthOrder(monthB))
                .forEach(([monthKey, monthVocabs]) => {
                    const monthSection = createElement('section', 'student-vocab-month-group');
                    const monthHeading = createElement('div', 'student-vocab-month-heading');
                    monthHeading.innerHTML = `
                        <h4>${this.schedule.getMonthLabel(monthKey)}</h4>
                        <span>${monthVocabs.length} ${monthVocabs.length === 1 ? 'unit' : 'units'}</span>
                    `;

                    const grid = createElement('div', 'vocab-grid trimester-vocab-grid');
                    monthVocabs
                        .sort((a, b) => this.schedule.compareVocabularySchedule(a, b))
                        .forEach(vocab => grid.appendChild(this.createVocabularyCard(vocab)));

                    monthSection.appendChild(monthHeading);
                    monthSection.appendChild(grid);
                    monthList.appendChild(monthSection);
                });

            group.appendChild(heading);
            group.appendChild(monthList);
            container.appendChild(group);
        });
        void this.renderVocabularyAccuracy(container, visibleVocabs);
        this.refreshIcons(container);
    }

    createVocabularyCard(vocab) {
        const card = createVocabularyCard.call(this, vocab);
        if (vocab.assignmentId) card.dataset.assignmentId = vocab.assignmentId;
        this.markEmberUnit(card, vocab);
        return card;
    }

    createSparkCard(spark) {
        const heading = formatClassSparkHeading(spark.title);
        const monthLabel = this.schedule.getMonthLabel(spark.month);
        const weekNumber = spark.week || Number(heading.context.match(/Week (\d+)/)?.[1]) || null;
        const scheduleLabel = weekNumber ? `${monthLabel} Week ${weekNumber}` : monthLabel;
        const statusLabel = spark.closed ? 'Closed · Review' : 'Open';
        const description = spark.closed
            ? 'Review the passage and your saved response.'
            : 'Read the passage and check your understanding.';
        const card = createElement('button', 'card option-card student-vocab-card student-spark-card student-classwork-spark-card');
        card.type = 'button';
        card.dataset.workType = 'spark';
        card.dataset.sparkId = String(spark.id);
        card.setAttribute('aria-label', `${heading.title}. Spark. ${scheduleLabel}. ${statusLabel}.`);
        card.innerHTML = `<div class="student-vocab-card-head"><span class="student-vocab-icon" aria-hidden="true"><i data-lucide="sparkles"></i></span><span class="student-vocab-card-meta"><span class="student-vocab-schedule">${escapeHtml(scheduleLabel)}</span><span class="student-vocab-completion-label">${escapeHtml(statusLabel)}</span></span></div><div class="student-vocab-copy"><h3>${escapeHtml(heading.title)}</h3><span class="student-vocab-purpose is-spark">Spark</span><p data-vocab-description>${escapeHtml(description)}</p></div><span class="student-vocab-required-progress"><span class="student-vocab-required-progress-copy"><span>Spark activity</span><strong>${spark.closed ? 'Review' : 'Read & answer'}</strong></span></span>`;
        card.addEventListener('click', () => {
            if (this.sm.routing) this.sm.routing.sparkReturnView = 'units';
            this.sm.navigateTo({
                view: 'sparks',
                trimester: spark.trimester,
                month: spark.month,
                sparkId: spark.id
            });
        });
        return card;
    }

    createSparkRow(spark) {
        const heading = formatClassSparkHeading(spark.title);
        const monthLabel = this.schedule.getMonthLabel(spark.month);
        const weekNumber = spark.week || Number(heading.context.match(/Week (\d+)/)?.[1]) || null;
        const weekLabel = weekNumber ? `Week ${weekNumber}` : 'No week';
        const statusLabel = spark.closed ? 'Closed' : 'Open';
        const subLabel = spark.closed ? 'Review' : 'Spark';
        const row = createElement('button', 'student-vocab-row student-vocab-unit-row student-classwork-spark-row');
        row.type = 'button';
        row.dataset.workType = 'spark';
        row.dataset.sparkId = String(spark.id);
        row.setAttribute('aria-label', `${heading.title}. Spark. ${monthLabel} ${weekLabel}. ${statusLabel}.`);
        row.innerHTML = `
            <strong>${escapeHtml(heading.title)}</strong>
            <span class="student-vocab-row-month">${escapeHtml(monthLabel)}</span>
            <span class="student-vocab-row-week">${escapeHtml(weekLabel)}</span>
            <span class="student-vocab-purpose student-vocab-row-type is-spark">Spark</span>
            <span class="student-vocab-row-progress">
                <strong>${escapeHtml(statusLabel)}</strong>
                <small>${escapeHtml(subLabel)}</small>
            </span>
            <i data-lucide="arrow-right"></i>
        `;
        row.addEventListener('click', () => {
            if (this.sm.routing) this.sm.routing.sparkReturnView = 'units';
            this.sm.navigateTo({
                view: 'sparks',
                trimester: spark.trimester,
                month: spark.month,
                sparkId: spark.id
            });
        });
        return row;
    }

    async renderVocabularyAccuracy(grid, vocabs) {
        const selection = this.vocabularyData.classSelection;
        const classId = selection?.selectedId;
        const user = this.sm.currentUser;
        if (this.sm.authDisabled || !user || !classId || !grid.closest('#vocab-selection-view.active')) return;

        const dates = new Map();
        const zone = schoolContext.getSchool()?.timezone || 'UTC';
        for (const vocab of vocabs) {
            if (!vocab.assignmentId || vocab.classId !== classId || !vocab.releaseAt) continue;
            const day = schoolDay(vocab.releaseAt, zone);
            if (day) dates.set(vocab.assignmentId, day);
        }
        const cards = [...grid.querySelectorAll('.student-vocab-card[data-assignment-id]')]
            .filter(card => dates.has(card.dataset.assignmentId));
        if (!cards.length) return;
        const days = [...dates.values()].sort();
        const route = window.location.hash;
        const schoolGeneration = schoolContext.getGeneration();
        const signal = this.sm.routing?.arcadeReadController?.signal;
        const current = () => grid.isConnected && Boolean(grid.closest('#vocab-selection-view.active'))
            && !signal?.aborted && this.sm.currentUser === user
            && selection.selectedId === classId && schoolContext.getGeneration() === schoolGeneration
            && window.location.hash === route;

        const slots = cards.map(card => {
            const heading = createElement('strong', '', 'Accuracy');
            const content = createElement('span', 'student-vocab-accuracy-results', 'Loading…');
            const section = createElement('span', 'student-vocab-accuracy');
            section.append(heading, content);
            card.append(section);
            return { card, content };
        });

        function showResults(assignments, fallback) {
            const byAssignment = new Map(assignments.map(assignment => [assignment.id, assignment.activities]));
            for (const { card, content } of slots) {
                const metrics = (byAssignment.get(card.dataset.assignmentId) || []).flatMap(activity => {
                    const accuracy = reportRunningAccuracy(activity);
                    return accuracy ? [`${reportActivityLabel(activity.type)}: ${accuracy}`] : [];
                });
                const lines = metrics.length ? metrics : [fallback];
                content.replaceChildren(...lines.map(line => createElement('span', '', line)));
                card.ariaLabel += `. Accuracy. ${lines.join('. ')}`;
            }
        }

        try {
            const report = await selection.repository.classProgressReport({ classId, from: days[0], to: days.at(-1) }, { signal });
            if (current()) showResults(report.assignments, 'No measured results yet');
        } catch {
            if (current()) showResults([], 'Currently unavailable');
        }
    }

    createVocabularyRow(vocab) {
        const subject = getSubjectBySlug(this.sm.subjects, getVocabSubjectSlug(vocab));
        const schedule = this.schedule.getVocabSchedule(vocab);
        const title = this.formatVocabularyCardTitle(vocab);
        const purposeLabel = this.formatVocabularyPurpose(vocab.purpose);
        const monthLabel = this.schedule.getMonthLabel(schedule.month);
        const weekLabel = schedule.week ? `Week ${schedule.week}` : 'No week';
        const progress = this.getVocabularyRequiredProgress(vocab);
        const progressState = progress.isComplete
            ? 'is-complete'
            : (progress.percent > 0 ? 'is-in-progress' : 'is-not-started');
        const progressLabel = progress.isComplete
            ? 'Complete'
            : (progress.percent > 0 ? 'In progress' : 'Not started');
        const row = createElement('button', 'student-vocab-row student-vocab-unit-row');
        row.type = 'button';
        row.style.setProperty('--subject-color', subject.color);
        row.classList.add(progressState);
        row.setAttribute('aria-label', `${title}. ${purposeLabel}. ${progress.ariaLabel}.`);
        row.innerHTML = `
            <strong>${escapeHtml(title)}</strong>
            <span class="student-vocab-row-month">${escapeHtml(monthLabel)}</span>
            <span class="student-vocab-row-week">${escapeHtml(weekLabel)}</span>
            <span class="student-vocab-purpose student-vocab-row-type ${escapeHtml(this.getVocabularyPurposeClass(vocab.purpose))}">${escapeHtml(purposeLabel)}</span>
            <span class="student-vocab-row-progress ${progressState}" aria-label="${escapeHtml(progress.ariaLabel)}">
                <strong>${progress.percent}%</strong>
                <small>${progressLabel}</small>
            </span>
            <i data-lucide="arrow-right"></i>
        `;
        if (vocab.path) {
            row.dataset.vocabPath = vocab.path;
            const preload = () => preloadVocabularyFile(vocab.path);
            row.addEventListener('pointerenter', preload, { once: true });
            row.addEventListener('focus', preload, { once: true });
        }
        row.addEventListener('click', () => this.vocabularyData.loadVocabulary(vocab));
        this.markEmberUnit(row, vocab);
        return row;
    }

    markEmberUnit(element, vocab) {
        const progress = this.getVocabularyRequiredProgress(vocab);
        element.dataset.emberUnit = String(vocab.id);
        element.dataset.emberRequiredTotal = String(progress.total);
        element.dataset.emberRequiredCompleted = String(progress.completed);
    }

    getVocabularyRequiredProgress(vocab) {
        const completion = this.activities.getUnitRequiredCompletion(vocab);
        const completed = Math.max(0, Number(completion?.completed) || 0);
        const total = Math.max(0, Number(completion?.total) || 0);
        const percent = total > 0
            ? Math.min(100, Math.round((completed / total) * 100))
            : 0;
        const isComplete = total > 0 && completed >= total;
        const actionLabel = isComplete ? 'Review unit' : percent > 0 ? 'Continue unit' : 'Start unit';

        return {
            completed,
            total,
            percent,
            isComplete,
            actionLabel,
            ariaLabel: `${percent}% complete: ${completed} of ${total} required activities`
        };
    }

    formatVocabularyCardTitle(vocab) { return formatVocabularyCardTitle(vocab); }

    formatVocabularyPurpose(purpose) { return formatVocabularyPurpose(purpose); }

    getVocabularyPurposeClass(purpose) { return getVocabularyPurposeClass(purpose); }

    formatVocabularyScheduleLabel(vocab) {
        const schedule = this.schedule.getVocabSchedule(vocab);
        return schedule.label || this.schedule.getTrimesterLabel(this.schedule.getVocabTrimesterKey(vocab));
    }

    formatVocabularyCardDescription(vocab, title) { return formatVocabularyCardDescription(vocab, title); }

    scheduleFirstVocabularyPreload(container) {
        return scheduleFirstVocabularyPreload(container, this.calendar);
    }
}
