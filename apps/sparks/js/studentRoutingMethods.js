import { notifications } from './notifications.js';
import { loadStudentFeatureStyles } from './student/studentFeatureStyleLoader.js';
import { getStudentPageSkeleton, setStudentPageLoading } from './student/studentLoadingSkeletons.js';
import { classProgressReportHash, readClassProgressReportFilters } from './services/classProgressReportRoute.js';
import { parseHashLocation, writeHashLocation } from './services/hashRouting.js';

export class StudentRouting {
    constructor(studentManager) {
        this.sm = studentManager;
        this.routeReady = false;
        this.isApplyingRoute = false;
        this.pendingRoute = null;
        this.games = null;
        this.gamesPromise = null;
        this.gamesGeneration = 0;
        this.arcadeReadController = new AbortController();
        this.sparkReadController = null;
        this.classroomView = null;
        this.loadGamesModule = () => import('./student/studentGames.js');
    }

    reset() {
        this.arcadeReadController.abort();
        this.arcadeReadController = new AbortController();
        this.routeReady = false;
        this.isApplyingRoute = false;
        this.pendingRoute = null;
    }

    resetSession() {
        this.sparkReadController?.abort();
        document.getElementById('student-progress-report')?.replaceChildren?.();
        document.getElementById('student-my-progress')?.replaceChildren?.();
        this.sm.activities?.vocabularyData?.classSelection?.reset();
        this.classroomView?.destroy();
        this.classroomView = null;
        this.gamesGeneration += 1;
        this.games?.destroy?.();
        this.games = null;
        this.gamesPromise = null;
        this.reset();
    }

    slugifyRouteId(value) {
        return String(value || '')
            .trim()
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, '-')
            .replace(/^-+|-+$/g, '');
    }

    getVocabRouteId(vocab) {
        if (vocab?.assignmentId) return `assignment.${vocab.assignmentId}`;
        return String(vocab?.id || this.slugifyRouteId(vocab?.name) || '').trim();
    }

    getCurrentVocabRouteId() {
        return this.getVocabRouteId(this.sm.currentVocab);
    }

    async getGames() {
        if (this.games) return this.games;

        if (!this.gamesPromise) {
            const gamesGeneration = this.gamesGeneration;
            const gamesPromise = this.loadGamesModule()
                .then(({ StudentGames }) => {
                    if (gamesGeneration !== this.gamesGeneration) return null;
                    this.games = new StudentGames(this.sm);
                    return this.games;
                })
                .finally(() => {
                    if (this.gamesPromise === gamesPromise) this.gamesPromise = null;
                });
            this.gamesPromise = gamesPromise;
        }

        return this.gamesPromise;
    }

    parseRoute(hash = window.location.hash) {
        const location = parseHashLocation(hash);
        if (!location) return null;
        const { parts, params } = location;
        if (parts.length === 1 && parts[0] === 'my-progress') return { view: 'my-progress' };
        if (parts.length === 1 && parts[0] === 'progress-report') {
            return { view: 'progress-report', filters: readClassProgressReportFilters(params) };
        }
        if (parts.length === 1 && parts[0] === 'classes') return { view: 'classes' };

        if (parts.length === 1 && parts[0] === 'menu') {
            return { view: 'menu' };
        }

        if (parts.length === 1 && parts[0] === 'units') {
            return {
                view: 'units',
                all: params.get('all') === '1',
                trimester: params.get('trimester') || null,
                month: params.get('month') || null
            };
        }

        if (parts.length === 1 && parts[0] === 'sparks') {
            return { view: 'sparks', ...(params.get('all') === '1' ? {all:true} : {}),
                ...(params.get('trimester') ? {trimester:params.get('trimester')} : {}),
                ...(params.get('month') ? {month:params.get('month')} : {}),
                ...(params.get('spark') ? {sparkId:params.get('spark')} : {}) };
        }

        if (parts.length === 1 && parts[0] === 'arcade') {
            return { view: 'arcade' };
        }

        if (parts[0] === 'unit' && parts[1]) {
            if (parts.length === 2) {
                return { view: 'unit', unitId: parts[1] };
            }

            if (parts.length === 4 && parts[2] === 'activity' && parts[3]) {
                const wordParam = params.get('word');
                let word = null;
                let wordWasInvalid = false;

                if (wordParam !== null) {
                    const parsedWord = Number.parseInt(wordParam, 10);
                    if (Number.isFinite(parsedWord) && parsedWord >= 1) {
                        word = parsedWord;
                    } else {
                        word = 1;
                        wordWasInvalid = true;
                    }
                }

                return {
                    view: 'activity',
                    unitId: parts[1],
                    activityType: parts[3],
                    word,
                    hasWordParam: wordParam !== null,
                    wordWasInvalid
                };
            }
        }

        return { view: 'invalid' };
    }

    buildRoute(route) {
        if (!route || !route.view) return '#/menu';

        if (route.view === 'menu') return '#/menu';
        if (route.view === 'my-progress') return '#/my-progress';
        if (route.view === 'progress-report') return classProgressReportHash(route.filters);
        if (route.view === 'classes') return '#/classes';
        if (route.view === 'units') {
            const params = new URLSearchParams();
            if (route.all) params.set('all', '1');
            if (route.trimester) params.set('trimester', route.trimester);
            if (route.month) params.set('month', route.month);
            const query = params.toString();
            return query ? `#/units?${query}` : '#/units';
        }
        if (route.view === 'sparks') {
            const params = new URLSearchParams();
            if (route.all) params.set('all', '1');
            if (route.trimester) params.set('trimester', route.trimester);
            if (route.month) params.set('month', route.month);
            if (route.sparkId) params.set('spark', route.sparkId);
            return `#/sparks${params.size ? `?${params}` : ''}`;
        }
        if (route.view === 'arcade') return '#/arcade';

        if (route.view === 'unit' && route.unitId) {
            return `#/unit/${encodeURIComponent(route.unitId)}`;
        }

        if (route.view === 'activity' && route.unitId && route.activityType) {
            let hash = `#/unit/${encodeURIComponent(route.unitId)}/activity/${encodeURIComponent(route.activityType)}`;
            if (route.activityType === 'illustration') {
                const word = Number.isFinite(route.word) && route.word >= 1 ? Math.floor(route.word) : 1;
                hash += `?word=${word}`;
            }
            return hash;
        }

        return '#/menu';
    }

    setRoute(route, options = {}) {
        const hash = this.buildRoute(route);
        if (hash !== window.location.hash) {
            this.arcadeReadController.abort();
            this.arcadeReadController = new AbortController();
        }
        writeHashLocation(hash, options);
    }

    async navigateTo(route, options = {}) {
        this.setRoute(route, options);
        await this.applyRoute(route);
    }

    async restoreRouteOrDefault(defaultRoute = { view: 'menu' }) {
        this.routeReady = true;
        const route = this.parseRoute();

        if (!route) {
            this.setRoute(defaultRoute, { replace: true });
            await this.applyRoute(defaultRoute);
            return;
        }

        await this.applyRoute(route);
    }

    handleRouteChange() {
        if (!this.routeReady) return;
        if (!this.sm.authDisabled && !this.sm.currentUser) return;
        const route = this.parseRoute();
        this.arcadeReadController.abort();
        this.arcadeReadController = new AbortController();
        if (this.isApplyingRoute) {
            this.pendingRoute = route;
            return;
        }
        this.applyRoute(route);
    }

    async findVocabByRouteId(unitId) {
        const normalized = String(unitId || '').trim();
        if (!normalized) return null;

        const route = globalThis.location?.hash;
        const navigation = this.arcadeReadController.signal;
        const prepared = await this.sm.activities.vocabularyData.prepareClassData({
            signal: navigation,
            isCurrent: () => !navigation.aborted && navigation === this.arcadeReadController.signal
                && route === globalThis.location?.hash
        });
        if (!prepared?.isCurrent()) return undefined;
        const { vocabs } = this.sm.activities.vocabularyData.getVisibleVocabularyList({
            availableOnly: true, currentTrimesterOnly: true
        });
        const visible = vocabs.find(vocab => this.getVocabRouteId(vocab) === normalized);
        if (visible) return visible;
        // Archived sets remain addressable for their own grade's saved evidence.
        const grade = String(this.sm.studentProfile?.grade || '');
        return this.sm.activities.getAllVocabularySources?.().find(vocab => (
            vocab.activitySettings?.retiredWeeklySet
            && this.getVocabRouteId(vocab) === normalized
            && vocab.grades?.map(String).includes(grade)
        )) || null;
    }

    isKnownActivityType(activityType) {
        return this.sm.activities.activityRouteTypes.includes(activityType);
    }

    isLeavingActiveActivity(targetRoute = {}) {
        const currentActivityType = this.sm.currentActivityType;
        if (!currentActivityType) return false;
        if (targetRoute.view !== 'activity') return true;
        return targetRoute.activityType !== currentActivityType
            || String(targetRoute.unitId || '') !== String(this.getCurrentVocabRouteId() || '');
    }

    async flushActivityProgressBeforeRoute(targetRoute = {}) {
        if (!this.isLeavingActiveActivity(targetRoute)) return;
        try {
            await this.sm.activities.flushPendingActivityProgress?.();
        } catch (error) {
            console.warn('Could not finish saving activity progress before navigation:', error);
        }
    }

    async showUnitsView(route = {}) {
        this.sm.cleanupActivity();
        this.sm.currentVocab = null;
        this.sm.studentVocabularyAutoSelect = !route.all && !route.trimester;
        if (route.all) {
            this.sm.resetStudentVocabularyDrilldown();
        } else if (route.trimester) {
            this.sm.studentVocabularyDrilldown = {
                trimester: route.trimester,
                month: route.month || null
            };
        } else {
            this.sm.resetStudentVocabularyDrilldown();
        }
        if (!document.getElementById('vocab-selection-view')?.classList.contains('active')) this.sm.switchView('vocab-selection-view');
        await this.sm.activities.renderDashboard();
    }

    async showSparksView(route = this.parseRoute()) {
        if (this.sm.authDisabled === false) {
            const { showStudentClassSparks } = await import('./student/studentClassSparks.js');
            await showStudentClassSparks(this, route);
            return;
        }
        this.sm.cleanupActivity();
        this.sm.currentVocab = null;
        this.sm.switchView('student-sparks-view');
        await this.sm.activities.renderSparkLibrary();
    }

    async showArcadeView() {
        const user = this.sm.currentUser;
        const route = window.location.hash;
        const current = () => this.sm.currentUser === user && window.location.hash === route;
        const { prepareArcadeEligibility, showArcadeEligibilityError } = await import('./student/studentArcadeEligibility.js');
        let eligibility;
        try {
            eligibility = await prepareArcadeEligibility(this.sm, { isCurrent: current });
            if (eligibility?.isCurrent()) this.sm.activities.renderSubjectPicker?.('#student-subject-picker');
        } catch {
            if (current()) showArcadeEligibilityError(this.sm);
            return false;
        }
        if (!eligibility?.isCurrent()) return false;
        const { access } = eligibility;
        this.sm.activities.updateArcadeGateDisplay(access);
        if (access.isBlocked) {
            await this.redirectToPendingRequiredWork(access);
            return false;
        }

        await loadStudentFeatureStyles();
        if (!eligibility.isCurrent()) return false;
        this.sm.cleanupActivity();
        this.sm.currentVocab = null;
        this.sm.switchView('arcade-view');
        const arcadeView = document.getElementById('arcade-view');
        setStudentPageLoading(arcadeView, true);
        const placeholder = arcadeView?.querySelector('.student-page-skeleton--arcade');
        if (placeholder) placeholder.outerHTML = getStudentPageSkeleton('arcade', 'Loading Arcade');
        try {
            const games = await this.getGames();
            if (!games || !eligibility.isCurrent()) return false;
            await Promise.all([
                games.updateArcadeUI(),
                games.updateGameSelectionUI()
            ]);
            if (!eligibility.isCurrent()) return false;
            games.updateLeaderboardGame();
            return true;
        } finally {
            setStudentPageLoading(arcadeView, false);
        }
    }

    async redirectToPendingRequiredWork(access = this.sm.activities.getPendingRequiredWork()) {
        this.sm.cleanupActivity();
        const next = access.next;
        if (next?.kind === 'spark' || access.spark) {
            notifications.warning('Arcade is locked. Complete today\'s Spark check first.');
            this.setRoute({ view: 'sparks' }, { replace: true });
            await this.showSparksView();
            return;
        }
        if (!next?.vocab) {
            this.setRoute({ view: 'menu' }, { replace: true });
            this.sm.activities.renderStudentHome();
            this.sm.switchView('main-menu-view');
            return;
        }

        const activityLabel = access.remainingActivities === 1 ? 'activity' : 'activities';
        notifications.warning(
            `Arcade is locked. Complete ${access.remainingActivities} required ${activityLabel} first.`
        );
        this.setRoute({ view: 'unit', unitId: next.routeId }, { replace: true });
        await this.sm.activities.loadVocabulary(next.vocab, { fromRoute: true });
    }

    async applyRoute(route) {
        const targetRoute = route && route.view ? route : { view: 'menu' };
        if (this.isApplyingRoute) {
            this.pendingRoute = targetRoute;
            return;
        }

        this.isApplyingRoute = true;

        try {
            let nextRoute = targetRoute;
            while (nextRoute) {
                this.pendingRoute = null;
                await this.applyRouteTarget(nextRoute);
                nextRoute = this.pendingRoute;
            }
        } finally {
            this.isApplyingRoute = false;
        }
    }

    async applyRouteTarget(targetRoute) {
        const navigation = this.arcadeReadController.signal;
        const isCurrent = () => !navigation.aborted && navigation === this.arcadeReadController.signal;
        try {
            await this.flushActivityProgressBeforeRoute(targetRoute);
            if (!isCurrent()) return;
            document.getElementById('student-progress-report')?.replaceChildren?.();
            document.getElementById('student-my-progress')?.replaceChildren?.();
            if (targetRoute.view === 'my-progress') {
                const root = document.getElementById('student-my-progress');
                const user = this.sm.currentUser;
                this.sm.cleanupActivity();
                this.sm.currentVocab = null;
                this.sm.switchView('student-my-progress-view');
                const [{ showStudentMyProgress }, { classroomRepository }, { schoolContext }] = await Promise.all([
                    import('./student/studentMyProgress.js'), import('./services/classroomRepository.js'), import('./services/schoolContext.js')
                ]);
                if (!isCurrent() || this.sm.currentUser !== user) return;
                const school = user ? schoolContext.getSchool() : null;
                const schoolGeneration = schoolContext.getGeneration();
                await showStudentMyProgress(root, {
                    repository: classroomRepository, signal: navigation, school,
                    preferredClassId: this.sm.activities?.vocabularyData?.classSelection?.selectedId,
                    isCurrent: () => isCurrent() && this.sm.currentUser === user && schoolContext.getGeneration() === schoolGeneration
                });
                return;
            }
            if (targetRoute.view === 'progress-report') {
                const reportRoot = document.getElementById('student-progress-report');
                const user = this.sm.currentUser;
                const reportIsCurrent = () => isCurrent() && this.sm.currentUser === user;
                this.sm.cleanupActivity();
                this.sm.currentVocab = null;
                this.sm.switchView('student-progress-report-view');
                const [{ showLinkedClassProgressReport }, { classroomRepository }] = await Promise.all([
                    import('./classProgressReportView.js'), import('./services/classroomRepository.js')
                ]);
                if (reportIsCurrent()) {
                    await showLinkedClassProgressReport(reportRoot, user ? targetRoute.filters : null, {
                        repository: classroomRepository, signal: navigation, isCurrent: reportIsCurrent
                    });
                }
                return;
            }
            if (targetRoute.view === 'classes') {
                this.setRoute({ view: 'units' }, { replace: true });
                this.showUnitsView();
                return;
            }

            if (targetRoute.view === 'invalid') {
                this.setRoute({ view: 'units' }, { replace: true });
                this.showUnitsView();
                return;
            }

            if (targetRoute.view === 'menu') {
                this.sm.cleanupActivity();
                this.sm.currentVocab = null;
                this.sm.activities.renderStudentHome();
                this.sm.switchView('main-menu-view');
                return;
            }

            if (targetRoute.view === 'units') {
                await this.showUnitsView(targetRoute);
                return;
            }

            if (targetRoute.view === 'sparks') {
                await this.showSparksView(targetRoute);
                return;
            }

            if (targetRoute.view === 'arcade') {
                await this.showArcadeView();
                return;
            }

            if (targetRoute.view === 'unit' || targetRoute.view === 'activity') {
                const vocab = /^assignment\.[0-9a-f-]{36}$/.test(targetRoute.unitId || '')
                    ? { assignmentId: targetRoute.unitId.slice(11), name: 'Class assignment' }
                    : await this.findVocabByRouteId(targetRoute.unitId);
                // Cancellation is distinct from a successfully prepared missing unit.
                if (!isCurrent() || vocab === undefined) return;
                if (!vocab) {
                    this.setRoute({ view: 'units' }, { replace: true });
                    this.showUnitsView();
                    return;
                }

                const loaded = await this.sm.activities.loadVocabulary(vocab, {
                    fromRoute: true,
                    activityType: targetRoute.activityType,
                    skipActivityPreload: targetRoute.view === 'activity',
                    deferActivityMenu: targetRoute.view === 'activity' && !vocab.activitySettings?.retiredWeeklySet
                });
                if (!isCurrent() || loaded === false) return;

                if (vocab.activitySettings?.retiredWeeklySet) {
                    this.setRoute({ view: 'unit', unitId: this.getVocabRouteId(vocab) }, { replace: true });
                    return;
                }

                if (targetRoute.view === 'unit') {
                    return;
                }

                if (!this.isKnownActivityType(targetRoute.activityType)) {
                    this.setRoute({ view: 'unit', unitId: this.getCurrentVocabRouteId() }, { replace: true });
                    return;
                }

                const requestedWord = targetRoute.activityType === 'illustration'
                    ? (Number.isFinite(targetRoute.word) ? targetRoute.word : 1)
                    : null;

                await this.sm.activities.startActivity(targetRoute.activityType, {
                    fromRoute: true,
                    initialWordIndex: requestedWord ? requestedWord - 1 : 0,
                    requestedWord,
                    hasWordParam: targetRoute.hasWordParam,
                    wordWasInvalid: targetRoute.wordWasInvalid
                });
            }
        } catch (error) {
            if (!isCurrent()) return;
            if (error.name === 'AbortError' || error.code === 'REQUEST_ABORTED') return;
            console.error('Could not apply student route:', error);
            notifications.error('This page could not load. Please try again.');
        }
    }
}
