import { schoolContext } from '../services/schoolContext.js';
import { $, createElement } from '../main.js';
import { StudentActivityBrowserCards } from './studentActivityBrowserCards.js';
import { StudentActivityBrowserNavigation } from './studentActivityBrowserNavigation.js';
import { getReleasedClassSparks, formatClassSparkHeading } from './studentClassSparkModel.js';
import { getStudentPageSkeleton, setStudentPageLoading } from './studentLoadingSkeletons.js';

export class StudentActivityBrowser {
    #renderedScope;
    constructor(activities) {
        this.activities = activities;
        this.sm = activities.sm;
        this.calendar = activities.calendar;
        this.schedule = activities.schedule;
        this.vocabularyData = activities.vocabularyData;
        this.cards = new StudentActivityBrowserCards(this);
        this.navigation = new StudentActivityBrowserNavigation(this);
        this.classworkTypeFilter = 'all';
    }

    hasCurrentPresentation() {
        const shown = this.#renderedScope, user = this.sm.currentUser, selection = this.vocabularyData.classSelection;
        return Boolean(shown && (this.sm.authDisabled || selection?.hasSnapshot) && shown.user === user && shown.cloud === this.sm.progress?.cloud
            && shown.cloudGeneration === shown.cloud?.cloudGeneration && shown.school === schoolContext.getGeneration()
            && shown.selection === selection && shown.classId === selection?.selectedId
            && shown.navigation === this.sm.routing?.arcadeReadController?.signal && !shown.navigation?.aborted
            && shown.route === globalThis.location?.hash && this.sm.parseRoute?.()?.view === 'units');
    }

    clearPresentation() { this.#renderedScope = null; }

    #rememberPresentation() {
        const cloud = this.sm.progress?.cloud, selection = this.vocabularyData.classSelection;
        this.#renderedScope = { user: this.sm.currentUser, cloud, cloudGeneration: cloud?.cloudGeneration,
            school: schoolContext.getGeneration(), navigation: this.sm.routing?.arcadeReadController?.signal, selection, classId: selection?.selectedId, route: globalThis.location?.hash };
    }

    async renderDashboard({ isCurrent = () => true, prepared = null } = {}) {
        const route = globalThis.location?.hash;
        const owner = this.sm.currentUser?.uid || this.sm.currentUser?.id;
        const container = $('#vocab-list');
        const view = $('#vocab-selection-view');
        if (!container) return;
        if (!this.vocabularyData.classSelection?.loadedAt && !this.sm.authDisabled) {
            setStudentPageLoading(view, true);
            container.classList.remove('vocab-grid', 'vocab-groups');
            container.classList.add('teacher-library-browser');
            container.innerHTML = getStudentPageSkeleton(this.getStudentVocabularyViewMode() === 'rows' ? (this.sm.studentVocabularyDrilldown?.month ? 'rows' : 'month-rows') : this.sm.studentVocabularyDrilldown?.month ? 'units' : 'months', 'Loading vocabulary units');
        }
        if (!this.sm.authDisabled) {
            try { if (!(prepared || await this.vocabularyData.prepareClassData({ isCurrent }))?.isCurrent()) return; }
            catch (error) {
                if (!isCurrent()) return;
                container.textContent = error.message || 'Could not load class units. Please try again.';
                setStudentPageLoading(view, false);
                return;
            }
        }
        if (!isCurrent() || route !== globalThis.location?.hash || owner !== (this.sm.currentUser?.uid || this.sm.currentUser?.id)) {
            setStudentPageLoading(view, false);
            return;
        }
        this.sm.logStudentDomUpdate?.('vocab-list', { source: 'renderDashboard:clear' });
        this.vocabularyData.renderSubjectPicker('#student-subject-picker');
        this.vocabularyData.renderSubjectPicker('#vocab-subject-picker');

        const { vocabs, message } = this.vocabularyData.getVisibleVocabularyList({ availableOnly: true, currentTrimesterOnly: true });
        const sparks = this.getVisibleClassSparks();

        if (vocabs.length === 0 && sparks.length === 0) {
            container.innerHTML = `<p>${message}</p>`;
            this.vocabularyData.classSelection?.renderInvitations(container);
            this.#rememberPresentation();
            setStudentPageLoading(view, false);
            return;
        }

        this.renderVocabularyBrowser(container, vocabs, sparks);
        this.vocabularyData.classSelection?.renderInvitations(container);
        this.scheduleFirstVocabularyPreload(container);
        this.#rememberPresentation();
        setStudentPageLoading(view, false);
    }

    getVisibleClassSparks() {
        if (this.sm.authDisabled) return [];
        const assignments = this.vocabularyData.classSelection?.assignments;
        if (!Array.isArray(assignments) || assignments.length === 0) return [];
        const schoolCalendar = this.calendar?.schoolCalendar ?? this.activities?.schoolCalendar ?? null;
        const currentTrimester = this.calendar?.getCurrentTrimesterKey?.();
        return getReleasedClassSparks(assignments, schoolCalendar).filter(
            spark => !currentTrimester || spark.trimester === currentTrimester
        );
    }

    toVocabularyClassworkItem(vocab, fallbackTrimester = 'other', fallbackMonth = 'other') {
        const schedule = this.schedule?.getVocabSchedule?.(vocab) || {
            month: vocab?.month || fallbackMonth,
            week: vocab?.week || null,
            assignedDate: vocab?.assignedDate || ''
        };
        const trimester = this.schedule?.getVocabTrimesterKey?.(vocab) || vocab?.trimester || fallbackTrimester;
        return {
            kind: 'vocabulary',
            vocab,
            trimester,
            month: schedule.month || fallbackMonth,
            week: Number(schedule.week) || 99,
            date: schedule.assignedDate || vocab?.releaseAt || '',
            title: this.formatVocabularyCardTitle(vocab)
        };
    }

    toSparkClassworkItem(spark) {
        const heading = formatClassSparkHeading(spark.title);
        const week = Number(spark.week || heading.context.match(/Week (\d+)/)?.[1]) || 99;
        return {
            kind: 'spark',
            spark,
            trimester: spark.trimester || 'other',
            month: spark.month || 'other',
            week,
            date: spark.date || spark.release_at || '',
            title: heading.title
        };
    }

    buildClassworkTrimesterGroups(vocabs = [], sparks = []) {
        const groups = new Map();
        const vocabTrimesterGroups = this.schedule.buildVocabularyTrimesterGroups(vocabs);
        vocabTrimesterGroups.forEach((trimesterVocabs, trimesterKey) => {
            groups.set(trimesterKey, trimesterVocabs.map(vocab => this.toVocabularyClassworkItem(vocab, trimesterKey)));
        });
        for (const spark of sparks) {
            const item = this.toSparkClassworkItem(spark);
            const key = item.trimester || 'other';
            if (!groups.has(key)) groups.set(key, []);
            groups.get(key).push(item);
        }
        return groups;
    }

    buildClassworkMonthGroups(items = []) {
        const groups = new Map();
        const vocabEntries = items.filter(item => item.kind === 'vocabulary');
        const sparkEntries = items.filter(item => item.kind === 'spark');
        if (vocabEntries.length > 0) {
            const vocabByRef = new Map(vocabEntries.map(entry => [entry.vocab, entry]));
            const vocabMonthGroups = this.schedule.buildVocabularyMonthGroups(vocabEntries.map(entry => entry.vocab));
            vocabMonthGroups.forEach((monthVocabs, monthKey) => {
                groups.set(monthKey, monthVocabs.map(vocab => vocabByRef.get(vocab) || this.toVocabularyClassworkItem(vocab, 'other', monthKey)));
            });
        }
        for (const item of sparkEntries) {
            const key = item.month || 'other';
            if (!groups.has(key)) groups.set(key, []);
            groups.get(key).push(item);
        }
        return groups;
    }

    compareClassworkItems(a, b) {
        if (a.week !== b.week) return a.week - b.week;
        if (a.date !== b.date) return String(a.date).localeCompare(String(b.date));
        if (a.kind !== b.kind) return a.kind === 'vocabulary' ? -1 : 1;
        return String(a.title).localeCompare(String(b.title));
    }

    formatClassworkCount(items = []) {
        const vocabCount = items.filter(item => item.kind === 'vocabulary').length;
        const sparkCount = items.filter(item => item.kind === 'spark').length;
        if (vocabCount > 0 && sparkCount > 0) {
            return `${this.schedule.formatUnitCount(vocabCount)} · ${sparkCount} ${sparkCount === 1 ? 'Spark' : 'Sparks'}`;
        }
        if (sparkCount > 0) {
            return `${sparkCount} ${sparkCount === 1 ? 'Spark' : 'Sparks'}`;
        }
        return this.schedule.formatUnitCount(vocabCount);
    }

    renderVocabularyBrowser(container = $('#vocab-list'), vocabs = null, sparks = null) {
        if (!container) return;
        this.sm.logStudentDomUpdate?.(container.id || 'vocab-list', { source: 'renderVocabularyBrowser:clear' });

        container.classList.remove('vocab-grid', 'vocab-groups');
        container.classList.add('teacher-library-browser');
        container.innerHTML = '';

        const visibleVocabs = Array.isArray(vocabs)
            ? this.schedule.filterStudentAvailableVocabulary(vocabs)
            : this.vocabularyData.getVisibleVocabularyList({ availableOnly: true, currentTrimesterOnly: true }).vocabs;
        const visibleSparks = Array.isArray(sparks) ? sparks : this.getVisibleClassSparks();
        // Auth and progress refreshes also render this hidden library. Only an
        // active Units route owns its URL; those background paints keep their
        // drilldown state without replacing an activity or newer navigation.
        const ownsUnitsRoute = this.sm.parseRoute?.()?.view === 'units';
        const drilldown = this.sm.studentVocabularyDrilldown || { trimester: null, month: null };
        const trimesterGroups = this.buildClassworkTrimesterGroups(visibleVocabs, visibleSparks);
        const selectedTrimester = this.calendar.getCurrentTrimesterKey();
        const selectedMonth = drilldown.trimester === selectedTrimester ? drilldown.month : null;
        if (drilldown.trimester !== selectedTrimester) {
            this.sm.studentVocabularyDrilldown = { trimester: selectedTrimester, month: null };
            if (ownsUnitsRoute) this.sm.setRoute({ view: 'units', trimester: selectedTrimester }, { replace: true });
        }

        this.renderStudentVocabularyViewControls();

        if (!selectedMonth && this.sm.studentVocabularyAutoSelect) {
            const automaticLocation = this.getAutomaticStudentVocabularyLocation(trimesterGroups);
            if (automaticLocation) {
                this.sm.studentVocabularyDrilldown = automaticLocation;
                this.sm.rememberStudentVocabularyLocation(automaticLocation.trimester, automaticLocation.month);
                if (ownsUnitsRoute) this.sm.setRoute({ view: 'units', ...automaticLocation }, { replace: true });
                const monthGroups = this.buildClassworkMonthGroups(trimesterGroups.get(automaticLocation.trimester));
                this.renderStudentAssignmentPicker(
                    container,
                    automaticLocation.trimester,
                    automaticLocation.month,
                    monthGroups.get(automaticLocation.month),
                    monthGroups
                );
                return;
            }

            this.renderStudentTrimesterPicker(container, trimesterGroups);
            return;
        }

        if (!trimesterGroups.has(selectedTrimester)) {
            this.sm.studentVocabularyDrilldown = { trimester: null, month: null };
            this.renderStudentTrimesterPicker(container, trimesterGroups);
            return;
        }

        const monthGroups = this.buildClassworkMonthGroups(trimesterGroups.get(selectedTrimester));

        if (!selectedMonth || !monthGroups.has(selectedMonth)) {
            this.sm.studentVocabularyDrilldown.month = null;
            this.renderStudentMonthPicker(container, selectedTrimester, monthGroups);
            return;
        }

        this.sm.rememberStudentVocabularyLocation(selectedTrimester, selectedMonth);
        this.renderStudentAssignmentPicker(container, selectedTrimester, selectedMonth, monthGroups.get(selectedMonth), monthGroups);
    }

    getAutomaticStudentVocabularyLocation(trimesterGroups) {
        return this.navigation.getAutomaticStudentVocabularyLocation(trimesterGroups);
    }

    isCurrentAcademicMonth(monthKey) {
        return this.navigation.isCurrentAcademicMonth(monthKey);
    }

    appendCurrentMonthBadge(target, monthKey) {
        return this.navigation.appendCurrentMonthBadge(target, monthKey);
    }

    renderStudentLibraryBreadcrumb(container, selectedTrimester = null, selectedMonth = null) {
        return this.navigation.renderStudentLibraryBreadcrumb(container, selectedTrimester, selectedMonth);
    }

    createStudentBreadcrumbButton(label, onClick) {
        return this.navigation.createStudentBreadcrumbButton(label, onClick);
    }

    getStudentVocabularyViewMode() {
        return this.navigation.getStudentVocabularyViewMode();
    }

    setStudentVocabularyViewMode(mode) {
        return this.navigation.setStudentVocabularyViewMode(mode);
    }

    renderStudentVocabularyViewControls() {
        return this.navigation.renderStudentVocabularyViewControls();
    }

    renderStudentTrimesterPicker(container, trimesterGroups) {
        this.renderStudentLibraryBreadcrumb(container);

        if (this.getStudentVocabularyViewMode() === 'rows') {
            const list = this.createStudentVocabRowList(['Trimester', 'Months', 'Classwork']);
            Array.from(trimesterGroups.entries())
                .sort(([trimesterA], [trimesterB]) => this.schedule.getTrimesterOrder(trimesterA) - this.schedule.getTrimesterOrder(trimesterB))
                .forEach(([trimesterKey, trimesterItems]) => {
                    const monthSummary = this.schedule.formatMonthSummary(this.buildClassworkMonthGroups(trimesterItems)) || 'No months';
                    const row = this.createStudentVocabRow({
                        primary: this.schedule.getTrimesterLabel(trimesterKey),
                        cells: [monthSummary, this.formatClassworkCount(trimesterItems)],
                        icon: 'chevron-right'
                    });
                    row.addEventListener('click', () => {
                        this.sm.studentVocabularyDrilldown = { trimester: trimesterKey, month: null };
                        this.sm.navigateTo({ view: 'units', trimester: trimesterKey });
                    });
                    list.appendChild(row);
                });
            container.appendChild(list);
            this.refreshIcons(container);
            return;
        }

        const grid = createElement('div', 'teacher-library-choice-grid');
        Array.from(trimesterGroups.entries())
            .sort(([trimesterA], [trimesterB]) => this.schedule.getTrimesterOrder(trimesterA) - this.schedule.getTrimesterOrder(trimesterB))
            .forEach(([trimesterKey, trimesterItems]) => {
                const card = this.createStudentLibraryChoiceCard({
                    title: this.schedule.getTrimesterLabel(trimesterKey),
                    count: this.formatClassworkCount(trimesterItems),
                    meta: this.schedule.formatMonthSummary(this.buildClassworkMonthGroups(trimesterItems)),
                    icon: 'chevron-right'
                });
                card.addEventListener('click', () => {
                    this.sm.studentVocabularyDrilldown = { trimester: trimesterKey, month: null };
                    this.sm.navigateTo({ view: 'units', trimester: trimesterKey });
                });
                grid.appendChild(card);
            });

        container.appendChild(grid);
        this.refreshIcons(container);
    }

    renderStudentMonthPicker(container, selectedTrimester, monthGroups) {
        this.renderStudentLibraryBreadcrumb(container, selectedTrimester);

        if (this.getStudentVocabularyViewMode() === 'rows') {
            const list = this.createStudentVocabRowList(['Month', 'Classwork', 'Trimester']);
            Array.from(monthGroups.entries())
                .sort(([monthA], [monthB]) => this.schedule.getMonthOrder(monthA) - this.schedule.getMonthOrder(monthB))
                .forEach(([monthKey, monthItems]) => {
                    const row = this.createStudentVocabRow({
                        primary: this.schedule.getMonthLabel(monthKey),
                        cells: [this.formatClassworkCount(monthItems), this.schedule.getTrimesterLabel(selectedTrimester)],
                        icon: 'chevron-right'
                    });
                    this.appendCurrentMonthBadge(row.querySelector('strong'), monthKey);
                    row.addEventListener('click', () => {
                        this.sm.studentVocabularyDrilldown = {
                            trimester: selectedTrimester,
                            month: monthKey
                        };
                        this.sm.navigateTo({ view: 'units', trimester: selectedTrimester, month: monthKey });
                    });
                    list.appendChild(row);
                });
            container.appendChild(list);
            this.refreshIcons(container);
            return;
        }

        const grid = createElement('div', 'teacher-library-choice-grid');
        Array.from(monthGroups.entries())
            .sort(([monthA], [monthB]) => this.schedule.getMonthOrder(monthA) - this.schedule.getMonthOrder(monthB))
            .forEach(([monthKey, monthItems]) => {
                const card = this.createStudentLibraryChoiceCard({
                    title: this.schedule.getMonthLabel(monthKey),
                    count: this.formatClassworkCount(monthItems),
                    meta: this.schedule.getTrimesterLabel(selectedTrimester),
                    icon: 'chevron-right'
                });
                this.appendCurrentMonthBadge(card.querySelector('strong'), monthKey);
                card.addEventListener('click', () => {
                    this.sm.studentVocabularyDrilldown = {
                        trimester: selectedTrimester,
                        month: monthKey
                    };
                    this.sm.navigateTo({ view: 'units', trimester: selectedTrimester, month: monthKey });
                });
                grid.appendChild(card);
            });

        container.appendChild(grid);
        this.refreshIcons(container);
    }

    renderStudentMonthNavigation(container, selectedTrimester, selectedMonth, monthGroups) {
        return this.navigation.renderStudentMonthNavigation(container, selectedTrimester, selectedMonth, monthGroups);
    }

    renderStudentAssignmentPicker(container, selectedTrimester, selectedMonth, monthItems = [], monthGroups) {
        this.renderStudentLibraryBreadcrumb(container, selectedTrimester, selectedMonth);
        const normalizedItems = monthItems.map(item => (item?.kind ? item : {
            kind: 'vocabulary',
            vocab: item,
            trimester: selectedTrimester,
            month: selectedMonth,
            week: Number(this.schedule.getVocabSchedule(item).week) || 99,
            date: this.schedule.getVocabSchedule(item).assignedDate || item?.releaseAt || '',
            title: this.formatVocabularyCardTitle(item)
        }));
        const vocabCount = normalizedItems.filter(item => item.kind === 'vocabulary').length;
        const sparkCount = normalizedItems.filter(item => item.kind === 'spark').length;
        const hasBothTypes = vocabCount > 0 && sparkCount > 0;
        const activeFilter = hasBothTypes ? (this.classworkTypeFilter || 'all') : 'all';
        const sortedItems = [...normalizedItems]
            .filter(item => activeFilter === 'all' || item.kind === activeFilter)
            .sort((a, b) => this.compareClassworkItems(a, b));

        const headingRow = createElement('div', 'student-classwork-month-bar');
        this.renderStudentMonthNavigation(headingRow, selectedTrimester, selectedMonth, monthGroups);
        headingRow.appendChild(createElement('h2', 'student-unit-list-heading', `${this.schedule.getMonthLabel(selectedMonth)} classwork`));
        if (hasBothTypes) {
            const filterGroup = createElement('div', 'student-classwork-filter');
            filterGroup.setAttribute('role', 'group');
            filterGroup.setAttribute('aria-label', 'Filter classwork by type');
            for (const [value, label] of [
                ['all', `All (${normalizedItems.length})`],
                ['vocabulary', `Vocabulary (${vocabCount})`],
                ['spark', `Sparks (${sparkCount})`]
            ]) {
                const button = createElement('button', 'student-classwork-filter-chip', label);
                button.type = 'button';
                button.setAttribute('aria-pressed', String(activeFilter === value));
                button.addEventListener('click', () => {
                    if (this.classworkTypeFilter === value) return;
                    this.classworkTypeFilter = value;
                    container.innerHTML = '';
                    this.renderStudentAssignmentPicker(container, selectedTrimester, selectedMonth, normalizedItems, monthGroups);
                });
                filterGroup.appendChild(button);
            }
            headingRow.appendChild(filterGroup);
        }
        container.appendChild(headingRow);

        if (this.getStudentVocabularyViewMode() === 'rows') {
            const list = this.createStudentVocabRowList(['Name', 'Month', 'Week', 'Type', 'Progress']);
            sortedItems.forEach(item => {
                list.appendChild(item.kind === 'spark'
                    ? this.cards.createSparkRow(item.spark)
                    : this.createVocabularyRow(item.vocab));
            });

            container.appendChild(list);
            this.scheduleFirstVocabularyPreload(container);
            this.refreshIcons(container);
            return;
        }

        const grid = createElement('div', 'vocab-grid trimester-vocab-grid');
        sortedItems.forEach(item => {
            grid.appendChild(item.kind === 'spark'
                ? this.cards.createSparkCard(item.spark)
                : this.createVocabularyCard(item.vocab));
        });

        container.appendChild(grid);
        const visibleVocabs = sortedItems.filter(item => item.kind === 'vocabulary').map(item => item.vocab);
        if (visibleVocabs.length > 0) void this.cards.renderVocabularyAccuracy(grid, visibleVocabs);
        this.scheduleFirstVocabularyPreload(container);
        this.refreshIcons(container);
    }

    createStudentLibraryChoiceCard(options) {
        return this.cards.createStudentLibraryChoiceCard(options);
    }

    createStudentVocabRowList(headers = []) {
        return this.cards.createStudentVocabRowList(headers);
    }

    createStudentVocabRow(options) {
        return this.cards.createStudentVocabRow(options);
    }

    refreshIcons(root = document) {
        return this.cards.refreshIcons(root);
    }

    renderVocabularyGroups(container, vocabs) {
        return this.cards.renderVocabularyGroups(container, vocabs);
    }

    createVocabularyCard(vocab) {
        return this.cards.createVocabularyCard(vocab);
    }

    createVocabularyRow(vocab) {
        return this.cards.createVocabularyRow(vocab);
    }

    formatVocabularyCardTitle(vocab) {
        return this.cards.formatVocabularyCardTitle(vocab);
    }

    formatVocabularyPurpose(purpose) {
        return this.cards.formatVocabularyPurpose(purpose);
    }

    getVocabularyPurposeClass(purpose) {
        return this.cards.getVocabularyPurposeClass(purpose);
    }

    formatVocabularyScheduleLabel(vocab) {
        return this.cards.formatVocabularyScheduleLabel(vocab);
    }

    formatVocabularyCardDescription(vocab, title) {
        return this.cards.formatVocabularyCardDescription(vocab, title);
    }

    scheduleFirstVocabularyPreload(container) {
        return this.cards.scheduleFirstVocabularyPreload(container);
    }

}
