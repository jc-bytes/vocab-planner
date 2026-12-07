import { schoolContext } from './services/schoolContext.js';

// Return links are local teacher routes. The destination checks its own data
// authority again; a link never substitutes for class/school authorization.
export function safeStudentReturnRoute(hash, parseRoute) {
    if (typeof hash !== 'string' || hash.length > 4096 || !/^#\/teacher\/(classes|assignments|review|students)(?:\?|$)/.test(hash)) return null;
    try {
        const route = parseRoute(hash);
        return route && ['classes', 'assignments', 'review', 'students'].includes(route.view) ? route : null;
    } catch { return null; }
}

export function studentProfileRoute(manager, tab = manager.activeStudentProfileTab || 'overview') {
    return { ...(manager.studentProfileNavigation || {}), view: 'student-profile', studentId: manager.activeStudentId, tab };
}

export function openStudentProgress(manager, studentId, context = {}) {
    if (!studentId || !manager.ensureAuthenticated(false)) return;
    const current = manager.parseRoute();
    const origin = current?.view === 'student-profile' ? manager.studentProfileNavigation?.returnRoute : manager.buildRoute(current);
    const route = { ...context, view: 'student-profile', studentId,
        schoolId: (manager.schoolContext || schoolContext).getSchoolId() || undefined,
        tab: context.assignmentId ? 'assigned' : context.tab || 'overview', returnRoute: context.returnRoute || origin };
    manager.setRoute(route); return manager.applyRoute(route);
}

export function studentProfileContext(manager, context) {
    if (context.schoolId && context.schoolId !== (manager.schoolContext || schoolContext).getSchoolId()) {
        throw new Error('This student link belongs to a different school.');
    }
    if (context.schoolYear !== undefined && (!Number.isInteger(context.schoolYear) || context.schoolYear < 2020 || context.schoolYear > 2200)) {
        throw new Error('This student link has an invalid school year.');
    }
    const target = safeStudentReturnRoute(context.returnRoute, hash => manager.parseRoute(hash));
    const returnRoute = target && (!context.classId || !target.classId || target.classId === context.classId) ? context.returnRoute : undefined;
    return { ...context, returnRoute };
}

export function returnStudentProgress(manager) {
    const context = manager.studentProfileNavigation || {};
    const route = context.schoolId && context.schoolId !== (manager.schoolContext || schoolContext).getSchoolId() ? null
        : safeStudentReturnRoute(context.returnRoute, hash => manager.parseRoute(hash));
    const destination = route || { view: 'students' };
    manager.setRoute(destination); return manager.applyRoute(destination);
}
