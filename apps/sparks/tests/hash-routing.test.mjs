import assert from 'node:assert/strict';
import test from 'node:test';

globalThis.window = {
    location: {
        hash: '',
        pathname: '/student.html',
        search: '?preview=1'
    },
    history: {
        calls: [],
        pushState(...args) {
            this.calls.push(['pushState', ...args]);
        },
        replaceState(...args) {
            this.calls.push(['replaceState', ...args]);
        }
    }
};

const { parseHashLocation, writeHashLocation } = await import('../js/services/hashRouting.js');
const { installTeacherRoutingMethods } = await import('../js/teacherRouting.js');
const { getTeacherStartupRoute } = await import('../js/teacherStartupRoute.js');

test('shared assignment detail routes preserve student selection and Students return filters', () => {
    class Teacher {}
    installTeacherRoutingMethods(Teacher);
    const teacher = new Teacher();
    const route = {view:'assignments',classId:'6a',assignmentId:'activity',studentId:'student 1',originStudentId:'student 2',
        activity:'flashcards',tab:'student-work',returnTo:'students',progressContext:{period:'3',search:'Fernanda',offset:20,scroll:240}};
    const restored = teacher.parseRoute(teacher.buildRoute(route));
    for (const key of ['view','classId','assignmentId','studentId','originStudentId','activity','tab','returnTo']) assert.equal(restored[key],route[key]);
    assert.equal(restored.progressContext.search,'Fernanda');
    assert.equal(restored.progressContext.offset,20);
    assert.equal(restored.progressContext.scroll,240);
    assert.equal(teacher.parseRoute('#/teacher/assignments?assignment=work&returnTo=https://bad.test').returnTo,undefined);
});

test('Review links open Classwork while assignment and student links remain available', () => {
    class Teacher {}
    installTeacherRoutingMethods(Teacher);
    const teacher = new Teacher();
    assert.deepEqual(teacher.parseRoute('#/teacher/assignments?class=6a&tab=needs-review'), { view: 'classes', classId: '6a', tab: 'work', workView: 'needs-review' });
    assert.equal(teacher.parseRoute('#/teacher/review?class=6a').workView, 'needs-review');
    assert.equal(teacher.parseRoute('#/teacher/assignments?class=6a&tab=history').workView, 'history');
    const route = { view: 'classes', classId: '6a', tab: 'work', workView: 'needs-review' };
    assert.equal(teacher.parseRoute(teacher.buildRoute(route)).workView, 'needs-review');
    assert.equal(teacher.buildRoute({view:'review',classId:'6a'}), teacher.buildRoute(route));
    assert.equal(teacher.parseRoute('#/teacher/review?class=6a&assignment=work&student=one').studentId, 'one');
    assert.equal(getTeacherStartupRoute('#/teacher/review?class=6a').section, 'classes');
    assert.equal(getTeacherStartupRoute('#/teacher/assignments?class=6a&assignment=work').label, 'Classwork');
    assert.equal(getTeacherStartupRoute('#/teacher/assignments?class=6a&assignment=work&returnTo=students').section, 'students');
});

test('completion board filters and both page positions survive a teacher route round trip', () => {
    class TeacherManager {}
    installTeacherRoutingMethods(TeacherManager);
    const teacher = new TeacherManager();
    const route = { view: 'classes', classId: 'class-a', tab: 'completion', boardKind: 'spark', boardSearch: '100% & Safety',
        boardFrom: '2026-10-01T05:00:00.000Z', boardTo: '2026-11-01T05:00:00.000Z', studentOffset: 25, assignmentOffset: 5 };
    const restored = teacher.parseRoute(teacher.buildRoute(route));
    for (const key of Object.keys(route)) assert.deepEqual(restored[key], route[key], key);
});

test('student assignment links keep school, year and the exact completion board return route', () => {
    class TeacherManager {}
    installTeacherRoutingMethods(TeacherManager);
    const teacher = new TeacherManager();
    const route = { view: 'student-profile', studentId: 'student-a', tab: 'assigned', classId: 'class-a', assignmentId: 'assignment-a',
        schoolId: 'school-a', schoolYear: 2026, returnRoute: '#/teacher/classes?class=class-a&tab=completion&boardSearch=Safety&studentOffset=25' };
    const restored = teacher.parseRoute(teacher.buildRoute(route));
    assert.deepEqual(restored, route);
});

test('shared hash parsing safely decodes path parts and exposes query parameters', () => {
    const location = parseHashLocation('#/unit/week%201/activity/illustration?word=3');

    assert.deepEqual(location.parts, ['unit', 'week 1', 'activity', 'illustration']);
    assert.equal(location.params.get('word'), '3');
    assert.equal(parseHashLocation('#'), null);
    assert.deepEqual(parseHashLocation('#/unit/%E0%A4%A').parts, ['unit', '%E0%A4%A']);
});

test('shared hash writing preserves the page URL and chooses history mode', () => {
    window.history.calls.length = 0;
    window.location.hash = '';

    assert.equal(writeHashLocation('#/menu'), true);
    assert.equal(writeHashLocation('#/units', { replace: true }), true);
    assert.deepEqual(window.history.calls, [
        ['pushState', null, '', '/student.html?preview=1#/menu'],
        ['replaceState', null, '', '/student.html?preview=1#/units']
    ]);

    window.location.hash = '#/units';
    assert.equal(writeHashLocation('#/units'), false);
    assert.equal(window.history.calls.length, 2);
});

test('teacher routes keep their public URL contract through the shared parser', () => {
    class TeacherManager {}
    installTeacherRoutingMethods(TeacherManager);
    const teacher = new TeacherManager();
    assert.deepEqual(teacher.parseRoute('#/teacher/platform'), { view: 'platform' });
    assert.equal(teacher.buildRoute({ view: 'platform' }), '#/teacher/platform');

    assert.deepEqual(teacher.parseRoute('#/teacher/vocabulary/editor/week%201'), {
        view: 'editor',
        vocabularyId: 'week 1'
    });
    assert.deepEqual(teacher.parseRoute('#/teacher/data?tab=export'), {
        view: 'classes', tab: 'work', workView: 'needs-review'
    });
    assert.equal(teacher.buildRoute({ view: 'data', tab: 'export' }), '#/teacher/settings?tab=export');
    assert.deepEqual(teacher.parseRoute('#/teacher/data-settings?tab=dashboard'), {
        view: 'overview'
    });
    assert.deepEqual(teacher.parseRoute('#/teacher/data-settings?tab=calendar'), {
        view: 'administration', tab: 'years'
    });
    assert.deepEqual(teacher.parseRoute('#/teacher/settings?tab=calendar'), {view:'administration',tab:'years'});
    assert.equal(teacher.buildRoute({view:'administration',tab:'years'}),'#/teacher/administration?tab=years');
    assert.equal(teacher.parseRoute('#/teacher/assignments?class=6a&assignment=work&returnTo=classwork').returnTo,'classwork');
    assert.deepEqual(teacher.parseRoute('#/teacher/settings?tab=gamification'), {
        view: 'settings', tab: 'gamification'
    });
    assert.equal(
        teacher.buildRoute({ view: 'settings', tab: 'gamification' }),
        '#/teacher/settings?tab=gamification'
    );
    assert.equal(
        teacher.buildRoute({ view: 'vocabulary', grade: '7', mode: 'review' }),
        '#/teacher/vocabulary?grade=7&mode=review'
    );
    assert.deepEqual(teacher.parseRoute('#/teacher/vocabulary?subject=technology&grade=6&trimester=1&month=March&mode=quizzes'), {
        view: 'quizzes',
        subject: 'technology',
        grade: '6',
        trimester: '1',
        month: 'March'
    });
    assert.deepEqual(teacher.parseRoute('#/teacher/quizzes'), { view: 'quizzes' });
    assert.deepEqual(teacher.parseRoute('#/teacher/quizzes/editor'), { view: 'quiz-editor' });
    assert.deepEqual(teacher.parseRoute('#/teacher/word-hunt'), { view: 'vocabulary', mode: 'review' });
    assert.equal(teacher.buildRoute({ view: 'word-hunt-review' }), '#/teacher/vocabulary?mode=review');
    assert.deepEqual(teacher.parseRoute('#/teacher/sparks'), { view: 'sparks' });
    assert.equal(teacher.buildRoute({ view: 'sparks' }), '#/teacher/sparks');
    assert.deepEqual(teacher.currentTeacherRouteForView('teacher-overview-view'), { view: 'overview' });
    assert.deepEqual(teacher.currentTeacherRouteForView('teacher-sparks-view'), { view: 'sparks' });
    assert.deepEqual(teacher.parseRoute('#/teacher/students'), { view: 'students' });
    assert.equal(teacher.buildRoute({ view: 'students' }), '#/teacher/students');
    assert.deepEqual(teacher.currentTeacherRouteForView('teacher-progress-view'), { view: 'students' });
    assert.deepEqual(teacher.parseRoute('#/teacher/students/student%201?tab=activity'), {
        view: 'student-profile', studentId: 'student 1', tab: 'activity'
    });
    assert.deepEqual(teacher.parseRoute('#/teacher/students/student%201?tab=unknown'), {
        view: 'student-profile', studentId: 'student 1', tab: 'overview'
    });
    assert.equal(
        teacher.buildRoute({ view: 'student-profile', studentId: 'student 1', tab: 'account' }),
        '#/teacher/students/student%201?tab=account'
    );
    teacher.activeStudentId = 'student 1';
    teacher.activeStudentProfileTab = 'activity';
    assert.deepEqual(teacher.currentTeacherRouteForView('teacher-student-profile-view'), {
        view: 'student-profile', studentId: 'student 1', tab: 'activity'
    });
    assert.deepEqual(teacher.parseRoute('#/teacher/groups'), { view: 'groups' });
    assert.equal(teacher.buildRoute({ view: 'groups' }), '#/teacher/groups');
    assert.deepEqual(teacher.currentTeacherRouteForView('teacher-groups-view'), { view: 'groups' });
    assert.equal(teacher.buildRoute({ view: 'quizzes' }), '#/teacher/quizzes');
    assert.equal(teacher.buildRoute({ view: 'quiz-editor' }), '#/teacher/quizzes/editor');
    const ownedQuiz = { view: 'quiz-editor', vocabularyId: 'words-one', quizId: 'quiz-one', localCopy: true };
    assert.equal(teacher.buildRoute(ownedQuiz), '#/teacher/vocabulary/editor/words-one/quiz?copy=local&draft=quiz-one');
    assert.deepEqual(teacher.parseRoute(teacher.buildRoute(ownedQuiz)), ownedQuiz);

    teacher.vocabularyMode = 'quizzes';
    teacher.libraryDrilldown = { subject: 'science', grade: '9', trimester: '3', month: 'October' };
    window.location.hash = '#/teacher/vocabulary?subject=technology&grade=6&trimester=1&month=March&mode=quizzes';
    assert.deepEqual(teacher.currentTeacherRouteForView('teacher-quizzes-view'), {
        view: 'quizzes',
        subject: 'technology',
        grade: '6',
        trimester: '1',
        month: 'March'
    });
    assert.deepEqual(teacher.libraryDrilldown, {
        subject: 'science', grade: '9', trimester: '3', month: 'October'
    });

    window.location.hash = '#/teacher/settings?tab=view';
    assert.deepEqual(teacher.currentTeacherRouteForView('teacher-data-management-view'), {
        view: 'settings', tab: 'subjects'
    });
    window.location.hash = '#/teacher/settings?tab=calendar';
    assert.deepEqual(teacher.currentTeacherRouteForView('teacher-data-management-view'), {
        view: 'administration', tab: 'years'
    });
    assert.deepEqual(teacher.currentTeacherRouteForView('unknown-view'), { view: 'overview' });

    teacher.currentUser = { uid: 'teacher-a' };
    const firstNavigation = teacher.beginTeacherNavigation();
    assert.equal(teacher.isTeacherNavigationCurrent(firstNavigation), true);
    teacher.beginTeacherNavigation();
    assert.equal(teacher.isTeacherNavigationCurrent(firstNavigation), false);
    const secondNavigation = teacher.captureTeacherNavigation();
    teacher.currentUser = { uid: 'teacher-b' };
    assert.equal(teacher.isTeacherNavigationCurrent(secondNavigation), false);
});

test('teacher route queue applies only the newest navigation generation', async () => {
    class TeacherManager {
        constructor() {
            this.currentUser = { uid: 'teacher-route' };
            this.isAuthenticated = true;
            this.isApplyingRoute = false;
            this.pendingTeacherRoute = null;
            this.pendingTeacherNavigation = null;
            this.teacherNavigationGeneration = 0;
            this.calls = [];
        }

        showGroupsView() {
            this.calls.push('groups');
            return new Promise(resolve => { this.releaseGroups = resolve; });
        }

        async showSparksView() {
            this.calls.push('sparks');
        }
    }
    installTeacherRoutingMethods(TeacherManager);
    const teacher = new TeacherManager();
    teacher.authDisabled = true;
    const firstRoute = teacher.applyRoute({ view: 'groups' });
    await Promise.resolve();
    await teacher.applyRoute({ view: 'sparks' });
    teacher.releaseGroups();
    await firstRoute;

    assert.deepEqual(teacher.calls, ['groups', 'sparks']);
    assert.equal(teacher.isApplyingRoute, false);
    assert.equal(teacher.pendingTeacherRoute, null);
    assert.equal(teacher.pendingTeacherNavigation, null);
});
