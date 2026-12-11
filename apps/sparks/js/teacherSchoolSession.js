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
    document.querySelectorAll('#teacher-tabs [data-section]').forEach(button => {
        const section = button.dataset.section;
        button.hidden = section === 'platform' ? !context.getAccess().platformAdmin
            : section !== 'administration' && (!staff || (section === 'settings' && !context.hasRole('school_admin')));
    });
    document.querySelectorAll('[data-publish-material]').forEach(button => { button.hidden = !context.hasRole('teacher'); button.classList.toggle('hidden', button.hidden); });
    const label = document.getElementById('teacher-school-name');
    if (label) label.textContent = context.getSchool()?.name || 'Choose a school';
}
