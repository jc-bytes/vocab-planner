import { canOpenSchoolSection } from './services/schoolScope.js';
import { schoolSessionKey } from './services/schoolScope.js';
import { parseHashLocation, writeHashLocation } from './services/hashRouting.js';
import { teacherPageRegistry } from './teacherPageRegistry.js';
import { readProgressContext, writeProgressContext } from './teacherClassProgressModel.js';
import { readGradebookContext, writeGradebookContext } from './teacherGradebookRoute.js';
import { studentProfileRoute } from './teacherStudentNavigation.js';

const boardFields = ['boardKind', 'boardSearch', 'boardFrom', 'boardTo', 'studentOffset', 'assignmentOffset'];
function boardContext(params) {
    const context = {};
    for (const key of boardFields) {
        if (!params.has(key)) continue;
        const value = params.get(key);
        context[key] = key.endsWith('Offset') ? Number.isSafeInteger(Number(value)) && Number(value) >= 0 ? Number(value) : 0 : value;
    }
    return context;
}

const OVERVIEW_PAGE = teacherPageRegistry.get('overview');
const VOCABULARY_PAGE = teacherPageRegistry.get('vocabulary');
const SPARKS_PAGE = teacherPageRegistry.get('sparks');
const STUDENTS_PAGE = teacherPageRegistry.get('students');
const GROUPS_PAGE = teacherPageRegistry.get('groups');
const DATA_PAGE = teacherPageRegistry.get('data');
const SETTINGS_PAGE = teacherPageRegistry.get('settings');

export function installTeacherRoutingMethods(TeacherManager) {
    Object.assign(TeacherManager.prototype, /** @type {Record<string, any>} */ ({
        parseRoute(hash = window.location.hash) {
            const location = parseHashLocation(hash);
            if (!location) return null;
            const { parts, params } = location;

            if (parts[0] !== 'teacher') return null;
            if (['administration', 'platform'].includes(parts[1])) {
                const tab = params.get('tab');
                const validTabs = parts[1] === 'administration' ? ['members', 'invitations', 'years', 'history'] : ['schools', 'administrators', 'history'];
                return { view: parts[1], ...(validTabs.includes(tab) ? { tab } : {}) };
            }
            if (!parts[1] || parts[1] === OVERVIEW_PAGE.id) return { view: OVERVIEW_PAGE.id };
            if (['assignments', 'review'].includes(parts[1]) && !params.get('assignment')) return {
                view: 'classes', classId: params.get('class') || null, tab: 'work',
                workView: ({ 'needs-review': 'needs-review', history: 'history', scheduled: 'upcoming' })[params.get('tab') || params.get('listTab') || (parts[1] === 'review' ? 'needs-review' : 'current')] || 'current'
            };
            if (['classes', 'assignments', 'review'].includes(parts[1])) return {
                view: parts[1] === 'review' ? 'assignments' : parts[1], classId: params.get('class') || null,
                assignmentId: params.get('assignment') || null,
                tab: params.get('tab') || (parts[1] === 'review' ? params.has('assignment') ? 'student-work' : 'needs-review' : undefined),
                ...(params.has('listTab') ? { listTab: params.get('listTab') } : {}),
                ...(parts[1] === 'classes' && params.get('tab') === 'completion' ? boardContext(params) : {}),
                ...(['current', 'needs-review', 'upcoming', 'history', 'all'].includes(params.get('workView')) ? { workView: params.get('workView') } : {}),
                ...(['classwork','students'].includes(params.get('returnTo')) ? { returnTo: params.get('returnTo') } : {}),
                ...(params.has('student') ? {studentId:params.get('student')} : {}),
                ...(params.has('activity') ? {activity:params.get('activity')} : {}),
                ...(params.get('returnTo') === 'students' ? { ...readProgressContext(params), ...readGradebookContext(params),
                    ...(params.has('originStudent') ? {originStudentId:params.get('originStudent')} : {}) } : {})
            };
            if (parts[1] === STUDENTS_PAGE.id && parts[2]) {
                const tab = ['overview', 'assigned', 'activity', 'account'].includes(params.get('tab'))
                    ? params.get('tab')
                    : 'overview';
                return { view: 'student-profile', studentId: parts[2], tab,
                    ...(params.has('class') ? { classId: params.get('class') } : {}),
                    ...(params.has('assignment') ? { assignmentId: params.get('assignment') } : {}),
                    ...(params.has('school') ? { schoolId: params.get('school') } : {}),
                    ...(params.has('year') ? { schoolYear: Number(params.get('year')) } : {}),
                    ...(params.has('return') ? { returnRoute: params.get('return') } : {}), ...readProgressContext(params), ...readGradebookContext(params) };
            }
            if (parts[1] === STUDENTS_PAGE.id) return { view: STUDENTS_PAGE.id, ...(params.has('class') ? { classId: params.get('class') } : {}), ...readProgressContext(params), ...readGradebookContext(params) };
            if (parts[1] === GROUPS_PAGE.id) return { view: GROUPS_PAGE.id, ...(params.has('class') ? { classId: params.get('class') } : {}) };
            if (parts[1] === 'word-hunt') return { view: VOCABULARY_PAGE.id, mode: 'review' };
            if (parts[1] === SPARKS_PAGE.id && parts[2] === 'editor') return { view: 'spark-editor', materialId: parts[3] || null };
            if (parts[1] === SPARKS_PAGE.id) return { view: SPARKS_PAGE.id };
            if (parts[1] === 'activities') return { view: OVERVIEW_PAGE.id };
            if (parts[1] === 'quizzes' && parts[2] === 'editor') return { view: 'quiz-editor' };
            if (parts[1] === 'quizzes' || parts[1] === VOCABULARY_PAGE.id && params.get('mode') === 'quizzes') return {
                view: 'quizzes', ...Object.fromEntries(['subject', 'grade', 'trimester', 'month'].filter(key => params.has(key)).map(key => [key, params.get(key)]))
            };
            if (parts[1] === DATA_PAGE.id) {
                const tab = params.get('tab') || 'dashboard';
                if (tab === 'export') return { view: 'classes', tab: 'work', workView: 'needs-review' };
                if (['view', 'reset'].includes(tab)) return { view: SETTINGS_PAGE.id, tab: 'subjects' };
                return { view: OVERVIEW_PAGE.id };
            }
            if (parts[1] === SETTINGS_PAGE.id) {
                if (params.get('tab') === 'calendar') return {view:'administration',tab:'years'};
                if (params.get('tab') === 'export') return { view: 'classes', tab: 'work', workView: 'needs-review' };
                return { view: SETTINGS_PAGE.id, tab: ['view', 'reset'].includes(params.get('tab')) ? 'subjects' : params.get('tab') || undefined };
            }
            if (parts[1] === 'data-settings') {
                if (params.get('tab') === 'calendar') return {view:'administration',tab:'years'};
                const tab = params.get('tab') || undefined;
                if (tab === 'dashboard') return { view: OVERVIEW_PAGE.id };
                if (tab === 'export') return { view: 'classes', tab: 'work', workView: 'needs-review' };
                return { view: SETTINGS_PAGE.id, tab };
            }
            if (parts[1] === VOCABULARY_PAGE.id && parts[2] === 'editor') {
                if (parts[4] === 'quiz') return {
                    view: 'quiz-editor', vocabularyId: parts[3],
                    ...(params.get('draft') ? { quizId: params.get('draft') } : {}),
                    ...(params.get('copy') === 'local' ? { localCopy: true } : {})
                };
                return {
                    view: 'editor',
                    vocabularyId: parts[3] || params.get('id') || null,
                    ...((parts[3] || params.get('id')) && params.get('copy') === 'local' ? { localCopy: true } : {})
                };
            }
            if (parts[1] === VOCABULARY_PAGE.id) {
                return {
                    view: VOCABULARY_PAGE.id,
                    subject: params.get('subject') || null,
                    grade: params.get('grade') || null,
                    trimester: params.get('trimester') || null,
                    month: params.get('month') || null,
                    mode: ['review', 'quizzes'].includes(params.get('mode')) ? params.get('mode') : 'assign'
                };
            }

            return { view: OVERVIEW_PAGE.id };
        },

        buildRoute(route) {
            if (['administration', 'platform'].includes(route?.view)) {
                const validTabs = route.view === 'administration' ? ['members', 'invitations', 'years', 'history'] : ['schools', 'administrators', 'history'];
                return `#/teacher/${route.view}${validTabs.includes(route.tab) ? `?tab=${encodeURIComponent(route.tab)}` : ''}`;
            }
            if (!route || !route.view) return `#/teacher/${OVERVIEW_PAGE.id}`;
            if (route.view === OVERVIEW_PAGE.id) return `#/teacher/${OVERVIEW_PAGE.id}`;
            if (['assignments', 'review'].includes(route.view) && !route.assignmentId) return this.buildRoute({
                view: 'classes', classId: route.classId, tab: 'work',
                workView: ({ 'needs-review': 'needs-review', history: 'history', scheduled: 'upcoming' })[route.tab || route.listTab || (route.view === 'review' ? 'needs-review' : 'current')] || 'current'
            });
            if (['classes', 'assignments', 'review', GROUPS_PAGE.id].includes(route.view)) {
                const params = new URLSearchParams();
                if (route.classId) params.set('class', route.classId);
                if (route.assignmentId) params.set('assignment', route.assignmentId);
                if (route.tab) params.set('tab', route.tab);
                if (route.listTab) params.set('listTab', route.listTab);
                if (route.view === 'classes' && route.tab === 'completion') {
                    for (const key of boardFields) if (route[key] !== undefined && route[key] !== null && route[key] !== '') params.set(key, route[key]);
                }
                if (['current', 'needs-review', 'upcoming', 'history', 'all'].includes(route.workView)) params.set('workView', route.workView);
                if (['classwork','students'].includes(route.returnTo)) params.set('returnTo', route.returnTo);
                if (route.studentId) params.set('student', route.studentId);
                if (route.activity) params.set('activity', route.activity);
                if (route.returnTo === 'students') {
                    if (route.originStudentId) params.set('originStudent',route.originStudentId);
                    writeProgressContext(params,route.progressContext); writeGradebookContext(params,route.gradebookContext);
                }
                if (route.view === 'review' && !route.tab) params.set('tab', route.assignmentId ? 'student-work' : 'needs-review');
                return `#/teacher/${route.view === 'review' ? 'assignments' : route.view}${params.size ? `?${params}` : ''}`;
            }
            if (route.view === STUDENTS_PAGE.id) {
                const params = new URLSearchParams();
                if (route.classId) params.set('class', route.classId);
                writeProgressContext(params, route.progressContext);
                writeGradebookContext(params, route.gradebookContext);
                return `#/teacher/${STUDENTS_PAGE.id}${params.size ? `?${params}` : ''}`;
            }
            if (route.view === 'student-profile' && route.studentId) {
                const params = new URLSearchParams();
                if (route.tab && route.tab !== 'overview') params.set('tab', route.tab);
                if (route.classId) params.set('class', route.classId);
                writeProgressContext(params, route.progressContext);
                writeGradebookContext(params, route.gradebookContext);
                if (route.assignmentId) params.set('assignment', route.assignmentId);
                if (route.schoolId) params.set('school', route.schoolId);
                if (route.schoolYear !== undefined) params.set('year', route.schoolYear);
                if (route.returnRoute) params.set('return', route.returnRoute);
                const query = params.toString();
                return `#/teacher/${STUDENTS_PAGE.id}/${encodeURIComponent(route.studentId)}${query ? `?${query}` : ''}`;
            }
            if (route.view === GROUPS_PAGE.id) return `#/teacher/${GROUPS_PAGE.id}`;
            if (route.view === 'word-hunt-review') return `#/teacher/${VOCABULARY_PAGE.id}?mode=review`;
            if (route.view === 'spark-editor') return `#/teacher/sparks/editor${route.materialId ? `/${encodeURIComponent(route.materialId)}` : ''}`;
            if (route.view === SPARKS_PAGE.id) return `#/teacher/${SPARKS_PAGE.id}`;
            if (route.view === 'quizzes') {
                const params = new URLSearchParams();
                for (const key of ['subject', 'grade', 'trimester', 'month']) if (route[key]) params.set(key, route[key]);
                return `#/teacher/quizzes${params.size ? `?${params}` : ''}`;
            }
            if (route.view === 'quiz-editor') {
                const params = new URLSearchParams();
                if (route.localCopy) params.set('copy', 'local');
                if (route.quizId) params.set('draft', route.quizId);
                return route.vocabularyId
                    ? `#/teacher/vocabulary/editor/${encodeURIComponent(route.vocabularyId)}/quiz${params.size ? `?${params}` : ''}`
                    : '#/teacher/quizzes/editor';
            }
            if (route.view === 'editor') {
                return route.vocabularyId
                    ? `#/teacher/${VOCABULARY_PAGE.id}/editor/${encodeURIComponent(route.vocabularyId)}${route.localCopy === true ? '?copy=local' : ''}`
                    : `#/teacher/${VOCABULARY_PAGE.id}/editor`;
            }
            if (route.view === DATA_PAGE.id) {
                if (['export', 'view', 'reset'].includes(route.tab)) {
                    return `#/teacher/${SETTINGS_PAGE.id}?tab=${encodeURIComponent(route.tab)}`;
                }
                return `#/teacher/${OVERVIEW_PAGE.id}`;
            }
            if (route.view === SETTINGS_PAGE.id) {
                const params = new URLSearchParams();
                if (route.tab) params.set('tab', route.tab);
                const query = params.toString();
                return `#/teacher/${route.view}${query ? `?${query}` : ''}`;
            }
            if (route.view === VOCABULARY_PAGE.id) {
                const params = new URLSearchParams();
                if (route.subject) params.set('subject', route.subject);
                if (route.grade) params.set('grade', route.grade);
                if (route.trimester) params.set('trimester', route.trimester);
                if (route.month) params.set('month', route.month);
                if (route.mode === 'review' || route.mode === 'quizzes') params.set('mode', route.mode);
                const query = params.toString();
                return `#/teacher/${VOCABULARY_PAGE.id}${query ? `?${query}` : ''}`;
            }
            return `#/teacher/${OVERVIEW_PAGE.id}`;
        },

        currentTeacherRouteForView(viewId) {
            if (viewId === 'teacher-quizzes-view') {
                const route = this.parseRoute();
                return route.view === 'quizzes' ? route : {view: 'quizzes'};
            }
            if (viewId === VOCABULARY_PAGE.viewId) {
                return {
                    view: VOCABULARY_PAGE.id,
                    subject: this.libraryDrilldown.subject,
                    grade: this.libraryDrilldown.grade,
                    trimester: this.libraryDrilldown.trimester,
                    month: this.libraryDrilldown.month,
                    mode: this.vocabularyMode
                };
            }
            if (viewId === 'teacher-editor-view') {
                return {
                    view: 'editor',
                    vocabularyId: this.vocabSet?.id || null,
                    ...(this.vocabSet?.id && this.teacherVocabularyLocalCopyDocumentGeneration != null
                        && this.teacherVocabularyLocalCopyDocumentGeneration === this.teacherVocabularyDocumentGeneration ? { localCopy: true } : {})
                };
            }
            if (viewId === 'teacher-student-profile-view' && this.activeStudentId) {
                return {
                    ...studentProfileRoute(this),
                    ...(this.getSelectedTeacherClassId?.() ? { classId: this.getSelectedTeacherClassId() } : {})
                };
            }
            if (viewId === 'quiz-maker-view') return { view: 'quiz-editor' };
            if (viewId === DATA_PAGE.viewId) {
                const currentRoute = this.parseRoute();
                if (currentRoute?.view === SETTINGS_PAGE.id || (currentRoute?.view === 'administration' && currentRoute.tab === 'years')) return currentRoute;
                return { view: SETTINGS_PAGE.id, tab: 'subjects' };
            }
            if (viewId === 'teacher-progress-view') return { view: 'students' };
            const page = teacherPageRegistry.pages.find(candidate => candidate.viewId === viewId);
            const route = this.parseRoute();
            if (['classes', 'students', 'assignments', 'groups'].includes(page?.id) && route?.view === page.id) return route;
            return { view: page?.id || OVERVIEW_PAGE.id, ...(['classes', 'students', 'assignments', 'groups'].includes(page?.id) && this.getSelectedTeacherClassId?.() ? { classId: this.getSelectedTeacherClassId() } : {}) };
        },

        setRoute(route, options = {}) {
            writeHashLocation(this.buildRoute(route), options);
        },

        getTeacherNavigationOwnerId() {
            return schoolSessionKey(this.currentUser?.uid || this.currentUser?.id);
        },

        beginTeacherNavigation() {
            this.teacherNavigationGeneration = (this.teacherNavigationGeneration || 0) + 1;
            return Object.freeze({
                generation: this.teacherNavigationGeneration,
                ownerId: this.getTeacherNavigationOwnerId()
            });
        },

        captureTeacherNavigation() {
            return Object.freeze({
                generation: this.teacherNavigationGeneration || 0,
                ownerId: this.getTeacherNavigationOwnerId()
            });
        },

        isTeacherNavigationCurrent(navigation) {
            return Boolean(navigation)
                && navigation.generation === (this.teacherNavigationGeneration || 0)
                && navigation.ownerId === this.getTeacherNavigationOwnerId();
        },

        invalidateTeacherNavigation() {
            this.teacherNavigationGeneration = (this.teacherNavigationGeneration || 0) + 1;
            this.pendingTeacherRoute = null;
            this.pendingTeacherNavigation = null;
        },

        updateTeacherRouteForView(viewId, options = {}) {
            if (this.isApplyingRoute || !this.isAuthenticated || viewId === 'teacher-login-view') return;
            this.setRoute(this.currentTeacherRouteForView(viewId), options);
        },

        updateVocabularyRoute(options = {}) {
            if ((this.isApplyingRoute && options.navigationIntent !== true) || !this.isAuthenticated) return;
            this.lastVocabularyRoute = {
                view: VOCABULARY_PAGE.id,
                subject: this.libraryDrilldown.subject,
                grade: this.libraryDrilldown.grade,
                trimester: this.libraryDrilldown.trimester,
                month: this.libraryDrilldown.month,
                mode: this.vocabularyMode
            };
            this.setRoute(this.lastVocabularyRoute, options);
        },

        async restoreRouteOrDefault(defaultRoute = { view: OVERVIEW_PAGE.id }) {
            this.routeReady = true;
            const route = this.parseRoute() || defaultRoute;
            if (!this.parseRoute()) {
                this.setRoute(route, { replace: true });
            }
            await this.applyRoute(route);
        },

        async handleRouteChange() {
            if (!this.isAuthenticated) return;
            const route = this.parseRoute() || { view: OVERVIEW_PAGE.id };
            await this.applyRoute(route);
        },

        async applyRoute(route, navigation = this.beginTeacherNavigation()) {
            if (!route) return;
            const resolved = this.resolveTeacherClassRoute?.(route) || route;
            if (this.buildRoute(resolved) !== this.buildRoute(route) || (resolved.view === 'administration' && resolved.tab === 'years')) this.setRoute(resolved, { replace: true });
            route = resolved;
            if (!this.authDisabled && !canOpenSchoolSection(route.view)) route = { view: 'administration' };
            if (this.isApplyingRoute) {
                this.pendingTeacherRoute = route;
                this.pendingTeacherNavigation = navigation;
                return;
            }
            this.isApplyingRoute = true;
            let routeToApply = route;
            let navigationToApply = navigation;
            try {
                while (routeToApply) {
                    this.pendingTeacherRoute = null;
                    this.pendingTeacherNavigation = null;
                    if (!this.isTeacherNavigationCurrent(navigationToApply)) {
                        routeToApply = this.pendingTeacherRoute;
                        navigationToApply = this.pendingTeacherNavigation;
                        continue;
                    }
                    switch (routeToApply.view) {
                        case 'platform':
                            await this.showPlatformAdministration(routeToApply);
                            break;
                        case 'administration':
                            await this.showSchoolAdministration(routeToApply);
                            break;
                        case VOCABULARY_PAGE.id: {
                            const routeDrilldown = {
                                subject: routeToApply.subject || null,
                                grade: routeToApply.grade || null,
                                trimester: routeToApply.trimester || null,
                                month: routeToApply.month || null
                            };
                            this.vocabularyMode = ['review', 'quizzes'].includes(routeToApply.mode) ? routeToApply.mode : 'assign';
                            if (this.vocabularyMode !== 'quizzes') {
                                this.libraryDrilldown = routeDrilldown;
                            }
                            this.lastVocabularyRoute = { ...routeToApply };
                            this.switchView(VOCABULARY_PAGE.viewId);
                            this.setVocabularyWorkflowTab(this.vocabularyMode, {
                                updateRoute: false,
                                replace: true,
                                loadReview: this.vocabularyMode === 'review',
                                loadQuizzes: this.vocabularyMode === 'quizzes',
                                drilldown: routeDrilldown
                            });
                            if (this.vocabularyMode === 'assign') {
                                const libraryNavigation = navigationToApply;
                                await this.loadLibrary({
                                    isCurrent: () => this.isTeacherNavigationCurrent(libraryNavigation)
                                });
                            } else if (this.vocabularyMode !== 'quizzes') {
                                this.getTeacherLibrary().catch(error => console.warn('Could not warm vocabulary library cache:', error));
                            }
                            break;
                        }
                        case 'editor': {
                            const editorNavigation = navigationToApply;
                            const currentLocalCopy = this.teacherVocabularyLocalCopyDocumentGeneration != null
                                && this.teacherVocabularyLocalCopyDocumentGeneration === this.teacherVocabularyDocumentGeneration;
                            if (routeToApply.vocabularyId && (routeToApply.vocabularyId !== this.vocabSet?.id || (routeToApply.localCopy === true) !== currentLocalCopy)) {
                                await this.loadVocabularyById(routeToApply.vocabularyId, {
                                    isCurrent: () => this.isTeacherNavigationCurrent(editorNavigation),
                                    ...(routeToApply.localCopy === true ? { localCopy: true } : {})
                                });
                            } else {
                                this.showEditor();
                            }
                            break;
                        }
                        case STUDENTS_PAGE.id:
                            await this.showClassStudentsView(routeToApply);
                            break;
                        case 'student-profile':
                            await this.showStudentProfileById(routeToApply.studentId, routeToApply);
                            break;
                        case GROUPS_PAGE.id:
                            await this.showGroupsView({ classId: routeToApply.classId });
                            break;
                        case 'classes':
                            await this.showClassesView(routeToApply);
                            break;
                        case 'assignments':
                        case 'review':
                            await this.showAssignmentsView({ ...routeToApply, mode: routeToApply.view });
                            break;
                        case 'word-hunt-review':
                            await this.showWordHuntReviewView();
                            break;
                        case 'spark-editor':
                            await this.showSparkEditor({ materialId: routeToApply.materialId });
                            break;
                        case SPARKS_PAGE.id:
                            await this.showSparksView();
                            break;
                        case 'quizzes':
                            this.setRoute({ ...routeToApply, view: VOCABULARY_PAGE.id, mode: 'assign' }, { replace: true });
                            await this.showVocabularyLibrary();
                            break;
                        case 'quiz-editor': {
                            const quizLocalCopy = this.teacherVocabularyLocalCopyDocumentGeneration != null
                                && this.teacherVocabularyLocalCopyDocumentGeneration === this.teacherVocabularyDocumentGeneration;
                            if (routeToApply.vocabularyId && (routeToApply.vocabularyId !== this.vocabSet?.id || Boolean(routeToApply.localCopy) !== quizLocalCopy)) {
                                const vocabularyLoaded = await this.loadVocabularyById(routeToApply.vocabularyId, {
                                    isCurrent: () => this.isTeacherNavigationCurrent(navigationToApply),
                                    ...(routeToApply.localCopy ? { localCopy: true } : {})
                                });
                                if (!vocabularyLoaded) break;
                            }
                            if (!this.isTeacherNavigationCurrent(navigationToApply)) break;
                            await this.openQuizMaker({ returnTo: 'editor', restoreDraft: true, quizId: routeToApply.quizId });
                            break;
                        }
                        case SETTINGS_PAGE.id:
                            await this.showDataManagementView({ area: routeToApply.view, tab: routeToApply.tab });
                            break;
                        case OVERVIEW_PAGE.id:
                        default:
                            this.switchView(OVERVIEW_PAGE.viewId);
                            await this.loadTeacherOverview();
                            break;
                    }
                    routeToApply = this.pendingTeacherRoute;
                    navigationToApply = this.pendingTeacherNavigation;
                }
            } finally {
                this.isApplyingRoute = false;
                this.pendingTeacherRoute = null;
                this.pendingTeacherNavigation = null;
            }
        }
    }));
}
