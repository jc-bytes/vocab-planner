import test from 'node:test';
import assert from 'node:assert/strict';
import { createSchoolContext } from '../js/services/schoolContext.js';
import { bindTeacherSchoolSession } from '../js/teacherSchoolSession.js';

globalThis.document = { querySelectorAll: () => [], getElementById: () => null };

for (const scenario of [
    { roles: ['teacher'], expected: 'overview' },
    { roles: ['school_admin'], expected: 'overview' },
    { roles: [], expected: 'administration' },
    { roles: ['teacher'], route: 'platform', platformAdmin: true, expected: 'platform' },
    { roles: ['teacher'], route: 'platform', platformAdmin: false, expected: 'overview' }
]) {
    test(`school change opens ${scenario.expected} for ${JSON.stringify(scenario)}`, async () => {
        const context = createSchoolContext({ repository: {
            getAccess: async () => ({ platformAdmin: scenario.platformAdmin, schools: [
                { id: 'one', name: 'One', roles: scenario.roles },
                { id: 'two', name: 'Two', roles: scenario.roles }
            ] })
        } });
        await context.load('teacher-one');
        const calls = [];
        const manager = {
            isAuthenticated: true,
            currentUser: { uid: 'teacher-one' },
            parseRoute: () => ({ view: scenario.route || 'overview' }),
            setRoute: route => calls.push(['route', route.view]),
            showPlatformAdministration: () => calls.push(['show', 'platform']),
            showSchoolAdministration: () => calls.push(['show', 'administration']),
            applyRoute: route => calls.push(['show', route.view]),
            loadSubjectSettings: async () => {},
            loadSchoolCalendarSettings: async () => {}
        };
        bindTeacherSchoolSession(manager, context);
        try {
            context.select('two');
            assert.deepEqual(calls, [['route', scenario.expected], ['show', scenario.expected]]);
        } finally {
            manager.schoolContextUnsubscribe();
        }
    });
}
