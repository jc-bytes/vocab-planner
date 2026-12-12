import { canOpenSchoolSection } from './services/schoolScope.js';
import { $, $$, refreshIcons } from './main.js';
import { teacherPageRegistry } from './teacherPageRegistry.js';
import { beginTeacherPageLoading } from './teacherPageLoading.js';

const TEACHER_SIDEBAR_STORAGE_KEY = 'teacher_sidebar_collapsed';
const OVERVIEW_PAGE = teacherPageRegistry.get('overview');
const VOCABULARY_PAGE = teacherPageRegistry.get('vocabulary');
const SPARKS_PAGE = teacherPageRegistry.get('sparks');
const STUDENTS_PAGE = teacherPageRegistry.get('students');
const GROUPS_PAGE = teacherPageRegistry.get('groups');
const DATA_PAGE = teacherPageRegistry.get('data');
const SETTINGS_PAGE = teacherPageRegistry.get('settings');
const TEACHER_SHELL_VIEW_IDS = [
    'teacher-loading-view',
    'teacher-login-view',
    'teacher-editor-view',
    'teacher-spark-editor-view',
    'teacher-student-profile-view',
    'teacher-progress-view',
    'quiz-maker-view'
];
const TEACHER_VIEW_IDS = Object.freeze(Array.from(new Set([
    ...TEACHER_SHELL_VIEW_IDS,
    ...teacherPageRegistry.pages.map(page => page.viewId)
])));

class TeacherShellMethods {
    /** @this {any} */
    beginTeacherPageLoading(viewId) {
        if (!this.authDisabled && !canOpenSchoolSection(this.getSectionForView(viewId))) return () => {};
        return beginTeacherPageLoading(this, viewId);
    }

    /** @this {any} */
    setTeacherSidebarCollapsed(collapsed, { persist = true } = {}) {
        const appContainer = document.querySelector('.app-container');
        const toggle = $('#teacher-sidebar-toggle');
        if (!appContainer || !toggle) return;

        const isCollapsed = Boolean(collapsed);
        appContainer.classList.toggle('teacher-sidebar-collapsed', isCollapsed);
        toggle.setAttribute('aria-expanded', isCollapsed ? 'false' : 'true');
        toggle.setAttribute('aria-label', isCollapsed ? 'Expand navigation' : 'Collapse navigation');
        toggle.title = isCollapsed ? 'Expand navigation' : 'Collapse navigation';
        toggle.innerHTML = `<i data-lucide="${isCollapsed ? 'panel-left-open' : 'panel-left-close'}" aria-hidden="true"></i>`;
        this.refreshIcons(toggle);

        if (persist) {
            try {
                localStorage.setItem(TEACHER_SIDEBAR_STORAGE_KEY, String(isCollapsed));
            } catch {
                // The shell still works when browser storage is unavailable.
            }
        }
    }

    /** @this {any} */
    restoreTeacherSidebarState() {
        let collapsed = false;
        try {
            collapsed = localStorage.getItem(TEACHER_SIDEBAR_STORAGE_KEY) === 'true';
        } catch {
            // Use the expanded layout when browser storage is unavailable.
        }
        this.setTeacherSidebarCollapsed(collapsed, { persist: false });
    }

    /** @this {any} */
    switchView(viewId, options = {}) {
        if (this.teacherPageLoading?.viewId !== viewId) this.teacherPageLoading?.finish();
        this.deactivateTeacherWorkspace?.(viewId);
        const targetView = document.getElementById(viewId);
        TEACHER_VIEW_IDS.forEach(id => {
            const el = document.getElementById(id);
            if (!el) return;
            if (id === viewId) {
                el.classList.remove('hidden');
                el.classList.add('active');
            } else {
                el.classList.add('hidden');
                el.classList.remove('active');
            }
        });
        const isTeacherView = !['teacher-loading-view', 'teacher-login-view'].includes(viewId);
        $('#teacher-tab-shell')?.classList.toggle('hidden', !isTeacherView);
        const sectionId = this.getSectionForView(viewId);
        if (isTeacherView && sectionId && !['settings', 'data', 'administration', 'platform'].includes(sectionId)) {
            this.lastNonSettingsSection = sectionId;
        }
        this.setActiveTeacherTab(sectionId);
        this.syncTeacherSettingsRail(sectionId, options.settingsTab);
        this.closeTeacherMobileMenu();
        document.dispatchEvent?.(new CustomEvent('teacher-shell-view', { detail: { viewId, authenticated: this.isAuthenticated } }));
        if (options.updateRoute !== false) this.updateTeacherRouteForView(viewId);
        if (isTeacherView) this.getSelectedTeacherClassId?.();
        this.updateTeacherClassSwitcher?.();
        if (isTeacherView && !['administration', 'platform', 'settings'].includes(sectionId)) void this.refreshTeacherClassSelector?.();
        this.refreshIcons(targetView);
    }

    /** @this {any} */
    showDashboard() {
        if (!this.ensureAuthenticated(false)) return;
        this.showTeacherSection(OVERVIEW_PAGE.id);
    }


    /** @this {any} */
    showEditor() {
        if (!this.ensureAuthenticated(false)) return;
        this.switchView('teacher-editor-view');
    }

    /** @this {any} */
    showLoginView() {
        if (this.authDisabled) {
            this.showDashboard();
            return;
        }
        this.switchView('teacher-login-view');
    }

    /** @this {any} */
    setCloudStatus(text, state = 'info') {
        const el = $('#teacher-cloud-status');
        if (!el) return;
        const label = String(text || '').trim() || 'Status unknown';
        const normalized = label.toLowerCase();
        const dotState = !navigator.onLine || normalized.includes('offline') || normalized.includes('signed out')
            ? 'offline'
            : state === 'error' || normalized.includes('failed') || normalized.includes('fail')
                ? 'error'
                : normalized.includes('saving') || normalized.includes('loading')
                    ? 'pending'
                    : 'synced';

        el.textContent = '';
        el.dataset.state = dotState;
        el.title = label;
        el.setAttribute('aria-label', label);
        const textEl = $('#teacher-cloud-status-label');
        if (textEl) textEl.textContent = label;
    }

    /** @this {any} */
    refreshIcons(root = document) {
        refreshIcons(root);
    }

    /** @this {any} */
    getSectionForView(viewId) {
        if (viewId === 'teacher-assignments-view' && this.assignmentWorkspaceOrigin === 'students') return 'students';
        if (viewId === 'teacher-assignments-view') return 'classes';
        if (['teacher-quizzes-view', 'quiz-maker-view'].includes(viewId)) return VOCABULARY_PAGE.id;
        if ([VOCABULARY_PAGE.viewId, SPARKS_PAGE.viewId, 'teacher-spark-editor-view', 'teacher-editor-view'].includes(viewId)) {
            return VOCABULARY_PAGE.id;
        }
        if (['teacher-student-profile-view', 'teacher-progress-view', STUDENTS_PAGE.viewId, GROUPS_PAGE.viewId].includes(viewId)) return 'students';
        if (viewId === DATA_PAGE.viewId) {
            return SETTINGS_PAGE.id;
        }
        return teacherPageRegistry.pages.find(page => page.viewId === viewId)?.id || '';
    }

    /** @this {any} */
    setActiveTeacherTab(sectionId) {
        const navSection = ['settings', 'data', 'administration', 'platform'].includes(sectionId) ? 'settings' : sectionId;
        let activeLabel = 'Home';
        $$('.teacher-tab').forEach(tab => {
            const active = tab.dataset.section === navSection;
            tab.classList.toggle('active', active);
            tab.classList.toggle('primary-nav__item--active', active);
            tab.setAttribute('aria-selected', active ? 'true' : 'false');
            tab.tabIndex = active ? 0 : -1;
            if (active) activeLabel = tab.textContent.trim().replace(/\s+/g, ' ');
        });
        const mobileLabel = $('#teacher-mobile-section-label');
        if (mobileLabel) mobileLabel.textContent = activeLabel;
        const topBarLabel = $('#teacher-top-bar-section');
        if (topBarLabel) topBarLabel.textContent = activeLabel;
    }

    /** @this {any} */
    syncTeacherSettingsRail(sectionId = null, activeTab = null) {
        const rail = $('#teacher-settings-rail');
        const shell = $('#teacher-tab-shell');
        if (!rail) return;
        const section = sectionId || this.getSectionForView(document.querySelector('.teacher-main > .view.active:not(.hidden)')?.id || '');
        const isSettings = ['settings', 'administration', 'platform'].includes(section);
        rail.classList.toggle('hidden', !isSettings);
        shell?.classList.toggle('teacher-settings-mode', isSettings);
        if (!isSettings) return;
        if (activeTab) this.activeSettingsRailTab = { section, tab: activeTab };
        const tab = activeTab
            || (this.activeSettingsRailTab?.section === section ? this.activeSettingsRailTab.tab
                : section === 'settings' ? 'subjects' : section === 'platform' ? 'schools' : 'members');
        rail.querySelectorAll('[data-settings-nav]').forEach(btn => {
            const match = btn.dataset.settingsNav === section && (!btn.dataset.settingsTab || btn.dataset.settingsTab === tab);
            btn.classList.toggle('is-active', match);
            if (match) btn.setAttribute('aria-current', 'page');
            else btn.removeAttribute('aria-current');
        });
        this.refreshIcons(rail);
    }

    /** @this {any} */
    exitTeacherSettings() {
        this.showTeacherSection(this.lastNonSettingsSection || OVERVIEW_PAGE.id);
    }

    /** @this {any} */
    setTeacherMobileMenu(open) {
        const shell = $('#teacher-tab-shell');
        const toggle = $('#teacher-mobile-menu-toggle');
        const tabs = $('#teacher-tabs');
        if (!shell || !toggle) return;

        shell.classList.toggle('mobile-menu-open', open);
        toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
        toggle.setAttribute('aria-label', open ? 'Close teacher sections menu' : 'Open teacher sections menu');

        if (tabs) {
            const mobileLayout = window.matchMedia('(max-width: 1180px)').matches;
            tabs.setAttribute('aria-hidden', mobileLayout && !open ? 'true' : 'false');
        }
    }

    /** @this {any} */
    closeTeacherMobileMenu({ focusToggle = false } = {}) {
        const shell = $('#teacher-tab-shell');
        const toggle = $('#teacher-mobile-menu-toggle');
        if (!shell?.classList.contains('mobile-menu-open')) {
            this.setTeacherMobileMenu(false);
            return;
        }

        this.setTeacherMobileMenu(false);
        if (focusToggle) toggle?.focus({ preventScroll: true });
    }

    /** @this {any} */
    showTeacherSection(sectionId, options = {}) {
        if (!this.ensureAuthenticated(false)) return;
        if (sectionId === 'review') {
            sectionId = 'assignments';
            options = { ...options, tab: options.tab || (options.assignmentId ? 'student-work' : 'needs-review') };
        }
        if (sectionId === 'assignments' && !options.assignmentId) {
            sectionId = 'classes';
            options = { ...options, tab: 'work', workView: ({ 'needs-review': 'needs-review', history: 'history', scheduled: 'upcoming' })[options.tab || options.listTab] || 'current' };
        } else if (sectionId === 'assignments') {
            options = { ...options, returnTo: options.returnTo || 'classwork' };
        }
        if (!this.authDisabled && !canOpenSchoolSection(sectionId)) sectionId = 'administration';
        const scoped = this.resolveTeacherClassRoute({ view: sectionId, ...options });
        sectionId = scoped.view;
        options = { ...options, ...scoped };
        this.closeTeacherMobileMenu();
        this.beginTeacherNavigation();
        const primaryPage = teacherPageRegistry.get(sectionId);
        if (primaryPage) {
            if (primaryPage.id === VOCABULARY_PAGE.id && options.editor) {
                this.setRoute(
                    { view: 'editor', vocabularyId: this.vocabSet?.id || null },
                    { replace: options.replaceRoute === true }
                );
            } else {
                const defaultTab = primaryPage.id === DATA_PAGE.id
                    ? 'dashboard'
                    : primaryPage.id === SETTINGS_PAGE.id
                        ? 'subjects'
                        : undefined;
                this.setRoute(
                    // The route builder owns the URL field allowlist. Preserve
                    // report context here rather than dropping filters/pages.
                    { ...options, view: primaryPage.id, tab: options.tab || defaultTab },
                    { replace: options.replaceRoute === true }
                );
            }
        }
        switch (sectionId) {
            case 'platform':
                this.showPlatformAdministration(options);
                break;
            case 'administration':
                this.showSchoolAdministration(options);
                break;
            case 'classes':
                this.showClassesView(options);
                break;
            case 'assignments':
            case 'review':
                this.showAssignmentsView({ ...options, mode: sectionId });
                break;
            case OVERVIEW_PAGE.id:
                this.switchView(OVERVIEW_PAGE.viewId);
                this.loadTeacherOverview();
                break;
            case VOCABULARY_PAGE.id:
                if (options.editor) {
                    this.showEditor();
                    break;
                }
                this.showVocabularyLibrary();
                break;
            case SPARKS_PAGE.id:
                this.showSparksView();
                break;
            case STUDENTS_PAGE.id:
                this.showClassStudentsView(options);
                break;
            case GROUPS_PAGE.id:
                this.showGroupsView(options);
                break;
            case 'word-hunt-review':
                this.showWordHuntReviewView();
                break;
            case 'quizzes':
                this.showQuizzesView({ resumeEditor: true });
                break;
            case DATA_PAGE.id:
                if (['export', 'view', 'reset'].includes(options.tab)) {
                    this.showTeacherSection(SETTINGS_PAGE.id, options);
                } else {
                    this.showTeacherSection(OVERVIEW_PAGE.id);
                }
                break;
            case SETTINGS_PAGE.id:
                this.showDataManagementView({ ...options, area: SETTINGS_PAGE.id, updateRoute: false });
                break;
            case 'data-settings':
                this.showTeacherSection(options.tab === 'dashboard' ? OVERVIEW_PAGE.id : SETTINGS_PAGE.id, options);
                break;
            default:
                this.showTeacherSection(OVERVIEW_PAGE.id);
        }
    }
}

export function installTeacherShellMethods(TeacherManager) {
    for (const name of Object.getOwnPropertyNames(TeacherShellMethods.prototype)) {
        if (name === 'constructor') continue;
        Object.defineProperty(
            TeacherManager.prototype,
            name,
            Object.getOwnPropertyDescriptor(TeacherShellMethods.prototype, name)
        );
    }
}
