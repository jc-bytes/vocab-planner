import { schoolContext } from './services/schoolContext.js';
import { serverStateQuery } from './services/serverStateQuery.js';

export function clearTeacherSchoolState(manager) {
    manager.disposeLoadedTeacherFeatures?.({ preserveAdministration: true });
    manager.clearStudentProgressSessionState?.();
    manager.clearTeacherSettingsSessionState?.();
    manager.clearTeacherVocabularySessionState?.();
    manager.overviewAnalytics = null;
    void serverStateQuery.clearAccount(manager.currentUser?.uid || manager.currentUser?.id || 'signed-out');
}

export function bindTeacherSchoolSession(manager, context = schoolContext) {
    manager.schoolContextUnsubscribe?.();
    let scope = `${context.getSchoolId()}:${context.getGeneration()}`;
    manager.schoolContextUnsubscribe = context.subscribe(() => {
        const next = `${context.getSchoolId()}:${context.getGeneration()}`;
        if (scope === next) return;
        scope = next;
        clearTeacherSchoolState(manager);
        updateSchoolNavigation(manager, context);
        if (manager.isAuthenticated) {
            const platform = manager.parseRoute()?.view === 'platform' && context.getAccess().platformAdmin;
            const staff = context.hasRole('teacher') || context.hasRole('school_admin');
            const route = { view: platform ? 'platform' : staff ? 'overview' : 'administration' };
            manager.setRoute(route, { replace: true });
            if (platform) void manager.showPlatformAdministration();
            else if (staff) void manager.applyRoute(route);
            else void manager.showSchoolAdministration();
            const generation = context.getGeneration();
            const isCurrent = () => generation === context.getGeneration();
            if (staff) {
                void Promise.allSettled([manager.loadSubjectSettings({ isCurrent }), manager.loadSchoolCalendarSettings({ isCurrent })]);
            }
        }
    });
    updateSchoolNavigation(manager, context);
}

export function updateSchoolNavigation(manager, context = schoolContext) {
    const staff = context.hasRole('teacher') || context.hasRole('school_admin');
    const schoolAdmin = context.hasRole('school_admin');
    const platformAdmin = Boolean(context.getAccess().platformAdmin);
    const canManageSchool = Boolean(context.getSchool() && (platformAdmin || schoolAdmin));
    document.querySelectorAll('#teacher-tabs [data-section]').forEach(el => {
        const button = /** @type {HTMLElement} */ (el);
        const section = button.dataset.section;
        button.hidden = section !== 'settings' && !staff;
    });
    const rail = document.getElementById('teacher-settings-rail');
    if (rail) {
        const backBtn = document.getElementById('teacher-settings-back-btn');
        if (backBtn) backBtn.hidden = !staff;
        const learningGroup = /** @type {HTMLElement | null} */ (rail.querySelector('[data-settings-group="learning"]'));
        if (learningGroup) learningGroup.hidden = !schoolAdmin;
        const platformGroup = /** @type {HTMLElement | null} */ (rail.querySelector('[data-settings-group="platform"]'));
        if (platformGroup) platformGroup.hidden = !platformAdmin;
        rail.querySelectorAll('[data-settings-role]').forEach(el => {
            const btn = /** @type {HTMLElement} */ (el);
            btn.hidden = btn.dataset.settingsRole === 'school_admin' ? !schoolAdmin : !canManageSchool;
        });
    }
    document.querySelectorAll('[data-publish-material]').forEach(el => { const button = /** @type {HTMLElement} */ (el); button.hidden = !context.hasRole('teacher'); button.classList.toggle('hidden', button.hidden); });
    const label = document.getElementById('teacher-school-name');
    if (label) label.textContent = context.getSchool()?.name || 'Choose a school';
}
