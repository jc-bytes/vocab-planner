import { classroomRepository } from './services/classroomRepository.js';
import { schoolSessionKey } from './services/schoolScope.js';
import { createTeacherClassWorkspace } from './teacherClassWorkspace.js';
import { createTeacherAssignmentsWorkspace } from './teacherAssignmentsWorkspace.js';
import { createTeacherAssignmentPublisher } from './teacherAssignmentPublisher.js';
import { openStudentProgress } from './teacherStudentNavigation.js';
import { teacherWorkspaceRepository } from './services/teacherWorkspaceCache.js';

// This adapter is the only workspace module that knows about the teacher shell.
export function createTeacherWorkspaceFeature(manager) {
    const getUserId = () => manager.currentUser?.uid || manager.currentUser?.id || null;
    const getSessionKey = () => manager.currentUser ? schoolSessionKey(getUserId()) : null;
    const repository = teacherWorkspaceRepository(manager, manager.classroomRepository || classroomRepository);
    const navigate = (view, context = {}) => manager.showTeacherSection(view, context);
    const publisher = createTeacherAssignmentPublisher({
        getUserId: getSessionKey, repository,
        onPublished: ({ classIds, releaseAt }) => {
            const selected = manager.getSelectedTeacherClassId();
            navigate('classes', { classId: classIds.includes(selected) ? selected : classIds[0],
                workView: new Date(releaseAt).getTime() > Date.now() ? 'upcoming' : 'current', resetWork: true });
        }
    });
    const publish = (context = {}) => {
        if (!manager.ensureAuthenticated()) return;
        return publisher.open({ classId: manager.getSelectedTeacherClassId(), ...context });
    };
    /** @param {{ signal?: AbortSignal }} [options] */
    const getSchoolCalendar = async ({ signal } = {}) => {
        await manager.loadSchoolCalendarSettings({ signal });
        return manager.schoolCalendarSettingsLoaded ? manager.schoolCalendar : null;
    };
    const home = createTeacherClassWorkspace({
        root: document.getElementById('teacher-overview-view'), getUserId: getSessionKey, repository,
        onNavigate: context => navigate('classes', context),
        onClassesLoaded: classes => manager.updateTeacherClassOptions(classes)
    });
    const classOptions = {
        getUserId: getSessionKey, repository,
        headerRoot: document.getElementById('teacher-class-controls'),
        getSchoolCalendar,
        onProgressState: context => manager.setRoute({ view: 'students', ...context }, { replace: true }),
        onGradebookState: context => manager.setRoute({ view: 'students', ...context }, { replace: true }),
        onWorkState: context => manager.setRoute({ view: 'classes', ...context }, { replace: true }),
        onClassesLoaded: classes => manager.updateTeacherClassOptions(classes),
        onNavigate: context => navigate(context.classId ? context.tab === 'students' ? 'students' : 'classes' : 'overview', context),
        onPublish: publish,
        onReview: context => navigate('assignments', { ...context, returnTo: 'classwork' }),
        onGroups: context => navigate('groups', context),
        onStudent: context => {
            return openStudentProgress(manager, context.studentId, context);
        }
    };
    const classes = createTeacherClassWorkspace({ ...classOptions, root: document.getElementById('teacher-classes-view') });
    const students = createTeacherClassWorkspace({ ...classOptions, root: document.getElementById('teacher-class-students-view') });
    let assignments;
    function assignmentWorkspace() {
        assignments ||= createTeacherAssignmentsWorkspace({
            root: document.getElementById('teacher-assignments-view'), getUserId, getSessionKey, repository, getSchoolCalendar,
            onNavigate: ({ mode, ...context }) => navigate('assignments', context),
            onReturn: context => {
                if (context.returnTo === 'students') {
                    const route = {view:'student-profile',studentId:context.originStudentId || context.studentId,classId:context.classId,
                        tab:'assigned',progressContext:context.progressContext,gradebookContext:context.gradebookContext};
                    manager.setRoute(route); return manager.applyRoute(route);
                }
                return navigate('classes', {classId:context.classId, ...(context.listTab === 'needs-review' ? {workView:'needs-review'} : {})});
            },
            reviewOnly: false
        });
        return assignments;
    }
    let selectorRequest, selectorLoadedAt = 0, selectorOwner, destroyed = false;
    return {
        showHome({ forceRefresh = false } = {}) {
            if (!manager.ensureAuthenticated()) return;
            return home.show({ refresh: forceRefresh });
        },
        async refreshClassSelector() {
            const owner = getSessionKey();
            if (selectorOwner === owner && Date.now() - selectorLoadedAt < 60000) return;
            if (!selectorRequest || selectorOwner !== owner) {
                selectorOwner = owner;
                selectorRequest = repository.listClasses();
            }
            const request = selectorRequest;
            try {
                const classes = await request;
                if (!destroyed && owner === getSessionKey()) { manager.updateTeacherClassOptions(classes); selectorLoadedAt = Date.now(); }
            } finally { if (selectorRequest === request) selectorRequest = null; }
        },
        showClasses(context = {}) {
            if (!manager.ensureAuthenticated()) return;
            const root = document.getElementById('teacher-classes-view');
            if (!root.classList.contains('active') || root.classList.contains('hidden')) {
                manager.switchView('teacher-classes-view', { updateRoute: false });
            }
            return classes.show(context);
        },
        showStudents(context = {}) {
            if (!manager.ensureAuthenticated()) return;
            manager.switchView('teacher-class-students-view', { updateRoute: false });
            return students.show({ ...context, tab: 'students' });
        },
        /** @param {Record<string, any>} [options] */
        showAssignments({ mode = 'assignments', ...context } = {}) {
            if (!manager.ensureAuthenticated()) return;
            if (!context.assignmentId) return navigate('classes', { classId: context.classId,
                workView: ({ 'needs-review': 'needs-review', history: 'history', scheduled: 'upcoming' })[context.tab || context.listTab || (mode === 'review' ? 'needs-review' : 'current')] || 'current' });
            context.returnTo ||= 'classwork';
            context.listTab ||= 'current';
            manager.switchView('teacher-assignments-view', { updateRoute: false });
            manager.assignmentWorkspaceOrigin = context.returnTo;
            manager.setActiveTeacherTab(context.returnTo === 'students' ? 'students' : 'classes');
            return assignmentWorkspace().show({ ...context, mode: 'assignments',
                tab: context.tab || (mode === 'review' && !context.assignmentId ? 'needs-review' : undefined) });
        },
        publish,
        deactivate(viewId) {
            publisher.hide();
            classes.hide();
            students.hide();
            home.hide();
            if (viewId !== 'teacher-assignments-view') assignments?.hide();
        },
        destroy() {
            destroyed = true;
            publisher.destroy();
            classes.destroy();
            students.destroy();
            home.destroy();
            assignments?.destroy();
        }
    };
}
