import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { ensureViteServer } from './lib/local-vite-server.mjs';
const port = Number(process.env.UI_TEACHER_CLASS_WORKSPACE_PORT || 8043);
const baseUrl = `http://127.0.0.1:${port}`;
let server, browser;
try {
    server = await ensureViteServer({ baseUrl, probePath: '/', host: '127.0.0.1', port });
    browser = await chromium.launch();
    const page = await browser.newPage();
    await page.goto(baseUrl);
    await page.addStyleTag({ url: `${baseUrl}/css/floating-action-menu.css` });
    await page.evaluate(async () => {
        document.body.replaceChildren();
        const root = document.createElement('main'); document.body.append(root);
        window.classOwner = 'teacher-a'; window.calls = [];
        const repository = {
            async listClasses() { return window.directoryClasses || [{ id: 'class-a', canTeach: true, name: '6A', school_year: 2026, subject: { name: 'Technology' } }]; },
            async listSubjects() { return [{ id: 'subject-a', name: 'Technology' }]; },
            async getRoster(id) { window.calls.push(['roster', id]); return window.classRoster || [{ studentId: 'one', name: 'Student One', email: 'one@example.org' }]; },
            async listInvitations() { return window.classInvitations || []; },
            async listClassTeachers() { return [{ user_id: 'teacher-a', active: true }]; },
            async setClassTeacher(id, userId, active) { window.calls.push(['teacher', id, userId, active]); },
            async setClassArchived(id, archived) { window.calls.push(['archive', id, archived]); },
            async removeStudent(id, studentId) { window.calls.push(['remove', id, studentId]); },
            async readAssignment(id) { window.calls.push(['read-published', id]); if (window.holdPublishedRead) return new Promise(resolve=>window.resolvePublishedRead=resolve); if (window.failPublishedOnce) {window.failPublishedOnce=false;throw new Error('Published copy request failed.');} return {content:{kind:'vocabulary',words:[{word:'Published word',definition:'Saved assignment definition.'}]}}; },
            async listAssignments(id) { window.calls.push(['assignments', id]); return window.classWork || [{ id: 'work-one', kind: 'vocabulary', title: 'Vocabulary One', release_at: '2026-09-01T00:00:00Z' }]; },
            async listReviewResponses() { return []; },
            async inviteStudents(id, emails) { window.calls.push(['invite', id, emails]); },
            async createClass(data) { window.calls.push(['create', data]); },
            async createSubject(name) { window.calls.push(['subject', name]); }
        };
        const { createTeacherClassWorkspace } = await import('/js/teacherClassWorkspace.js');
        window.workspace = createTeacherClassWorkspace({ schoolRepository: { listYears: async () => [{ year: 2026, label: '2026', archived: false }], listMembers: async () => [{ user_id: 'teacher-a', active: true, display_name: 'Teacher Alice', roles: ['teacher'] }] }, root, getUserId: () => window.classOwner, repository,
            getSchoolCalendar: async () => ({schoolYear:'2026',trimesters:{IT:{startDate:'2026-01-01',endDate:'2026-04-30'},IIT:{startDate:'2026-05-01',endDate:'2026-08-31'},IIIT:{startDate:'2026-09-01',endDate:'2026-12-31'}}}),
            onPublish: data => window.calls.push(['publish', data]), onReview: data => window.calls.push(['review', data]), onGroups: data => window.calls.push(['groups', data]),
            onStudent: data => window.calls.push(['student', data]) });
        await window.workspace.show();
    });
    assert.equal(await page.locator('form').count(), 0);
    await page.evaluate(async () => {
        window.directoryClasses = Array.from({ length: 23 }, (_, i) => ({ id: `class-${i}`, name: `Class ${String(i + 1).padStart(2, '0')}`,
            school_year: i < 12 ? 2026 : 2025, subject: { name: i % 2 ? 'Science' : 'Technology' }, archived: i > 19 }));
        await window.workspace.show();
    });
    await page.getByLabel('Statuses', { exact: true }).selectOption('');
    const cards = page.locator('.teacher-class-card');
    assert.equal(await cards.count(), 12);
    await page.getByRole('button', { name: 'Next classes page' }).click();
    await page.getByText('Classes 13–23 of 23', { exact: true }).waitFor();
    assert.equal(await cards.getByText('Class 01', { exact: true }).count(), 0);
    assert.equal(await cards.count(), 11);
    await page.getByLabel('Subjects', { exact: true }).selectOption('Science');
    await page.getByText('Classes 1–11 of 11', { exact: true }).waitFor();
    await page.getByLabel('Years', { exact: true }).selectOption('2025');
    await page.getByText('Classes 1–5 of 5', { exact: true }).waitFor();
    await page.getByLabel('Statuses', { exact: true }).selectOption('archived');
    await page.getByText('Classes 1–1 of 1', { exact: true }).waitFor();
    await page.getByRole('searchbox', { name: 'Search classes' }).fill('missing');
    await page.getByText('No classes match these filters.').waitFor();
    await page.getByText('Classes 0–0 of 0', { exact: true }).waitFor();
    await page.evaluate(async () => { window.directoryClasses = null; await window.workspace.show(); });
    await page.getByRole('searchbox',{name:'Search classes'}).fill('');
    await page.getByLabel('Subjects',{exact:true}).selectOption('');
    await page.getByLabel('Years',{exact:true}).selectOption('');
    await page.getByLabel('Statuses',{exact:true}).selectOption('active');
    for (const width of [1440, 768, 390]) {
        await page.setViewportSize({ width, height: 900 });
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `Classes overflow at ${width}px`);
    }
    await page.getByRole('button', { name: 'Create class', exact: true }).click();
    await page.getByLabel('Class name').fill('6B');
    await page.getByRole('dialog').getByRole('button', { name: 'Create class' }).click();
    await page.getByRole('dialog').waitFor({ state: 'detached' });
    assert.equal((await page.evaluate(() => window.calls.find(call => call[0] === 'create')))[1].name, '6B');
    await page.getByRole('button', { name: /^Open class / }).click();
    await page.evaluate(() => window.workspace.show({classId:'class-a',tab:'students'}));
    await page.getByText('Student One', { exact: true }).waitFor();
    assert.equal(await page.getByText('Vocabulary One', { exact: true }).count(), 0);
    assert.equal(await page.evaluate(() => window.calls.filter(call => call[0] === 'assignments').length), 1);
    await page.getByRole('button', { name: 'Invite students' }).click();
    await page.getByLabel('Student emails').fill('ONE@example.org, two@example.org ONE@example.org');
    await page.getByRole('dialog').getByRole('button', { name: 'Invite students' }).click();
    await page.getByRole('dialog').waitFor({ state: 'detached' });
    assert.deepEqual(await page.evaluate(() => window.calls.find(call => call[0] === 'invite')), ['invite', 'class-a', ['one@example.org', 'two@example.org']]);
    await page.evaluate(async () => {
        const { schoolContext } = await import('/js/services/schoolContext.js');
        const { supabaseService } = await import('/js/supabaseService.js');
        supabaseService.init=async()=>{};
        window.originalGetClient = supabaseService.getClient;
        supabaseService.getClient = () => ({rpc: () => {const q = {abortSignal(){return q;},then(resolve){return Promise.resolve({data:{schools:[{id:'school-a',roles:['school_admin'],active:true}]},error:null}).then(resolve);}};return q;}});
        await schoolContext.load('teacher-a');
        window.classRoster = Array.from({length: 53}, (_, i) => ({studentId: `student-${i}`, name: `Student ${String(i + 1).padStart(2, '0')}`, email: `student${i + 1}@example.org`}));
        window.classInvitations = [{ id: 'invite', email: 'pending@example.org', expiresAt: '2099-01-01' }];
        await window.workspace.show({classId: 'class-a', tab: 'students'});
    });
    const roster = page.getByRole('table', {name: 'Required work completion', exact: true});
    assert.equal(await roster.locator('tbody tr').count(), 25);
    assert.equal(await roster.getByRole('columnheader', {name: 'Email'}).count(), 0);
    assert.equal(await roster.getByText('@example.org').count(), 0);
    for (const width of [1440,390,320]) {
        await page.setViewportSize({width,height:900});
        for (const student of ['Student 01','Student 10']) {
            const trigger = page.getByRole('button',{name:`Actions for ${student}`,exact:true});
            await trigger.scrollIntoViewIfNeeded();
            const before = await roster.locator('tbody tr').evaluateAll(rows => rows.map(row => ({height:row.getBoundingClientRect().height,width:row.getBoundingClientRect().width})));
            await trigger.click();
            const menu = page.getByRole('menu',{name:`Actions for ${student}`,exact:true});
            await menu.waitFor();
            await trigger.click();
            assert.equal(await page.locator('.class-student-menu:popover-open').count(),0);
            await trigger.click();
            await menu.waitFor();
            assert.deepEqual(await roster.locator('tbody tr').evaluateAll(rows => rows.map(row => ({height:row.getBoundingClientRect().height,width:row.getBoundingClientRect().width}))),before);
            const bounds = await menu.boundingBox();
            assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= width && bounds.y >= 0 && bounds.y + bounds.height <= 900);
            await page.keyboard.press('ArrowDown');
            assert.equal(await page.getByRole('menuitem',{name:'Assigned work',exact:true}).evaluate(el=>el===document.activeElement),true);
            await page.keyboard.press('Escape');
            assert.equal(await page.locator('.class-student-menu:popover-open').count(),0);
            assert.equal(await trigger.evaluate(el=>el===document.activeElement),true);
            await trigger.click();
            await page.getByRole('searchbox',{name:'Search students'}).click();
            assert.equal(await page.locator('.class-student-menu:popover-open').count(),0);
        }
    }
    await page.setViewportSize({width:1440,height:900});
    await page.getByRole('button', {name: 'Next'}).click();
    await page.getByText('Students 26–50 of 53', {exact: true}).waitFor();
    await page.evaluate(async()=>{window.workspace.hide();await window.workspace.show({classId:'class-a',tab:'students'});});
    await page.getByText('Students 26–50 of 53', {exact: true}).waitFor();
    assert.equal(await roster.getByText('Student 01', {exact: true}).count(), 0);
    await page.getByRole('button', {name: 'Next'}).click();
    await page.getByText('Students 51–53 of 53', {exact: true}).waitFor();
    assert.equal(await roster.locator('tbody tr').count(), 3);
    await page.getByRole('searchbox', {name: 'Search students'}).fill('Student 01');
    await page.getByText('1 student', {exact: true}).waitFor();
    await page.getByRole('button',{name:'Student 01',exact:true}).click();
    assert.deepEqual(await page.evaluate(()=>{const [action,{progressContext,...context}]=window.calls.at(-1);return [action,context];}),['student',{classId:'class-a',studentId:'student-0',tab:'overview'}]);
    await page.evaluate(async()=>{window.workspace.hide();await window.workspace.show({classId:'class-a',tab:'students'});});
    assert.equal(await page.getByRole('searchbox',{name:'Search students'}).inputValue(),'Student 01');
    await page.getByText('1 student',{exact:true}).waitFor();
    for (const [label, tab] of [['View profile','overview'], ['Assigned work','assigned'], ['Rewards and account','account']]) {
        await page.getByRole('button', {name:'Actions for Student 01', exact:true}).click();
        await page.getByRole('menuitem', {name: label, exact: true}).click();
        assert.deepEqual(await page.evaluate(() => {const [action,{progressContext,...context}]=window.calls.at(-1);return [action,context];}), ['student', {classId:'class-a',studentId:'student-0', tab}]);
        assert.equal(await page.locator('.class-student-menu:popover-open').count(),0);
    }
    await page.getByRole('button', {name:'Actions for Student 01', exact:true}).click();
    await page.getByRole('menuitem', {name: 'Remove from class', exact: true}).click();
    await page.getByRole('dialog', {name: 'Remove student'}).getByRole('button', {name: 'Cancel'}).click();
    assert.equal(await page.evaluate(() => window.calls.some(call => call[0] === 'remove')), false);
    await page.getByRole('button', {name:'Actions for Student 01', exact:true}).click();
    await page.getByRole('menuitem', {name: 'Remove from class', exact: true}).click();
    await page.getByRole('dialog', {name: 'Remove student'}).getByRole('button', {name: 'Remove student'}).click();
    await page.getByRole('dialog').waitFor({state:'detached'});
    assert.deepEqual(await page.evaluate(() => window.calls.find(call => call[0] === 'remove')), ['remove', 'class-a', 'student-0']);
    assert.equal(await page.getByText('pending@example.org', {exact:false}).isVisible(), false);
    await page.getByText('Invitations (1)', {exact:true}).click();
    assert.equal(await page.getByText('pending@example.org', {exact:false}).isVisible(), true);
    assert.equal(await page.getByRole('tab', {name: 'Class settings', exact:true}).count(), 0);
    assert.equal(await page.getByRole('tab').count(), 0);
    await page.getByRole('button', {name: 'Class actions', exact:true}).click();
    await page.getByRole('menuitem', {name: 'Manage teachers', exact:true}).click();
    const teachers = page.getByRole('dialog', {name:'Manage teachers', exact:true});
    await teachers.getByText('Teacher Alice', {exact:true}).waitFor();
    await teachers.getByRole('button', {name:'Remove teacher Teacher Alice'}).click();
    await teachers.waitFor({state:'detached'});
    assert.deepEqual(await page.evaluate(() => window.calls.find(call => call[0] === 'teacher')), ['teacher', 'class-a', 'teacher-a', false]);
    await page.getByRole('button', {name: 'Class actions', exact:true}).click();
    await page.getByRole('menuitem', {name: 'Archive class', exact:true}).click();
    await page.getByRole('dialog', {name:'Archive class'}).getByRole('button', {name:'Archive class'}).click();
    await page.getByRole('dialog').waitFor({state:'detached'});
    assert.deepEqual(await page.evaluate(() => window.calls.find(call => call[0] === 'archive')), ['archive', 'class-a', true]);
    for (const width of [1440, 768, 390]) {
        await page.setViewportSize({width,height:900});
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `Roster overflow at ${width}px`);
    }
    await page.evaluate(async () => {
        const {schoolContext} = await import('/js/services/schoolContext.js'); schoolContext.clear(); const {supabaseService} = await import('/js/supabaseService.js'); supabaseService.getClient = window.originalGetClient;
        window.classRoster = null; window.classInvitations = null;
        await window.workspace.show({classId:'class-a'});
    });
    assert.equal(await page.getByRole('button', {name:'Class actions',exact:true}).count(), 0);
    await page.evaluate(() => window.workspace.show({classId:'class-a',tab:'settings'}));
    assert.equal(await page.getByRole('heading', {name:'Classwork',exact:true}).count(), 1);
    await page.evaluate(() => window.workspace.show({classId:'class-a',tab:'work'}));
    await page.getByText('Vocabulary One', { exact: true }).waitFor();
    assert.equal(await page.getByRole('button', { name: 'Invite students' }).count(), 0);
    const vocabulary = page.getByRole('button', {name:'Vocabulary One',exact:true});
    const vocabularyRow = page.getByRole('row').filter({has: vocabulary});
    assert.equal(await page.getByRole('columnheader', {name:'Actions',exact:true}).count(), 0);
    await vocabularyRow.getByRole('cell').last().click();
    assert.deepEqual(await page.evaluate(()=>window.calls.at(-1)), ['review', {classId:'class-a',assignmentId:'work-one',listTab:'current'}]);
    assert.equal(await page.getByRole('dialog').count(), 0);
    await vocabulary.press('Enter');
    assert.deepEqual(await page.evaluate(()=>window.calls.at(-1)), ['review', {classId:'class-a',assignmentId:'work-one',listTab:'current'}]);
    await page.evaluate(() => { window.calls = window.calls.filter(call => call[0] !== 'review'); });
    await page.getByRole('button', { name: 'Assign material' }).click();
    await vocabulary.click();
    assert.deepEqual(await page.evaluate(() => window.calls.filter(call => ['publish', 'review'].includes(call[0]))), [
        ['publish', { classId: 'class-a' }], ['review', { classId: 'class-a', assignmentId: 'work-one', listTab: 'current' }]
    ]);
    await page.evaluate(async () => {
        window.classWork = Array.from({length:23}, (_,i) => ({id:`work-${i}`,kind:i%2?'spark':'vocabulary',title:`Work ${String(i+1).padStart(2,'0')}`,release_at:i===0?'2099-01-01T00:00:00Z':'2026-09-01T00:00:00Z',due_at:i===0?null:'2026-10-20T12:00:00Z',withdrawn:i===1}));
        await window.workspace.show({classId:'class-a',tab:'work'});
    });
    const workTable = page.getByRole('table', {name:'Class work',exact:true});
    await page.setViewportSize({width:1280, height:800});
    assert.deepEqual(await workTable.getByRole('columnheader').allTextContents(), ['Title', 'Type', 'Trimester', 'When']);
    for (const [title, type] of [['Work 03', 'Vocabulary'], ['Work 04', 'Spark']]) {
        const row = workTable.getByRole('row').filter({has: page.getByRole('button', {name:title, exact:true})});
        assert.equal(await row.getByRole('cell').first().textContent(), type);
        assert.equal(await row.getAttribute('data-work-type'),type.toLowerCase());
        assert.equal(await row.getByRole('rowheader').evaluate(cell => getComputedStyle(cell).boxShadow.includes('inset') && parseFloat(getComputedStyle(cell).paddingInlineStart) >= 10),true,'Type edge leaves room for the title');
        assert.equal(await row.locator('.class-work-type').evaluate(label => getComputedStyle(label).backgroundColor !== 'rgba(0, 0, 0, 0)'),true,'Type label has a subtle tinted background');
    }
    const typeColors = await workTable.locator('[data-work-type]').evaluateAll(rows => [...new Set(rows.map(row => getComputedStyle(row).getPropertyValue('--work-type-color').trim()))]);
    assert.equal(typeColors.length,2,'Vocabulary and Spark use different type colors');
    for (const width of [320, 390, 1280]) {
        await page.setViewportSize({width, height:800});
        assert.equal(await workTable.getByRole('columnheader', {name:'Type', exact:true}).isVisible(), true);
        const row = workTable.getByRole('row').filter({has: page.getByRole('button', {name:'Work 04', exact:true})});
        assert.equal(await row.getByRole('cell', {name:'Spark', exact:true}).isVisible(), true);
        assert.equal(await workTable.evaluate(table => table.scrollWidth <= table.parentElement.clientWidth + 1), true);
    }
    assert.equal(await page.getByRole('button', {name:'Current',exact:true}).getAttribute('aria-pressed'), 'true');
    await page.getByText('Work 1–10 of 21', {exact:true}).waitFor();
    assert.equal(await workTable.getByText('Scheduled', {exact:false}).count(), 0);
    await page.getByRole('button', {name:'Upcoming',exact:true}).click();
    await page.getByText('1 assignment', {exact:true}).waitFor();
    await workTable.getByText('Work 01', {exact:true}).waitFor();
    assert.equal(await workTable.getByRole('columnheader',{name:'Available on',exact:true}).count(),1);
    assert.equal(await workTable.getByText('Scheduled',{exact:false}).count(),0);
    assert.equal(await page.getByRole('button',{name:'Next work page'}).isVisible(),false);
    const views = page.getByRole('group', {name:'Work views'});
    assert.deepEqual(await views.getByRole('button').allTextContents(), ['Current','Needs review','Upcoming','History','All work']);
    const tabStyle = await views.getByRole('button', {name:'Upcoming'}).evaluate(el => {
        const style = getComputedStyle(el);
        return {background: style.backgroundColor, radius: style.borderRadius, underline: style.borderBottomWidth};
    });
    assert.deepEqual(tabStyle, {background:'rgba(0, 0, 0, 0)', radius:'0px', underline:'2px'});
    await workTable.getByRole('button',{name:'Work 01',exact:true}).click();
    assert.deepEqual(await page.evaluate(()=>window.calls.filter(c=>c[0]==='review').at(-1)),['review',{classId:'class-a',assignmentId:'work-0',listTab:'current'}]);
    assert.equal(await page.getByLabel('Sort', {exact:true}).inputValue(), 'release-asc');
    await page.getByRole('button',{name:'Filters and sort',exact:true}).click();
    await page.locator('.class-work-filters:popover-open').waitFor();
    await page.getByRole('button', {name:'History',exact:true}).click();
    await workTable.getByText('Work 02', {exact:true}).waitFor();
    await page.getByRole('button', {name:'All work',exact:true}).click();
    assert.equal(await workTable.locator('tbody tr').count(),10);
    await workTable.getByText('Scheduled',{exact:false}).waitFor();
    assert.equal(await workTable.getByText('Withdrawn · ',{exact:true}).count(),1);
    assert.equal(await workTable.getByRole('columnheader',{name:'When',exact:true}).count(),1);
    assert.equal(await workTable.locator('tbody tr').filter({hasText:'Work 02'}).locator('td').last().textContent(),'Withdrawn · Due Oct 20');
    await page.getByLabel('Period',{exact:true}).selectOption('3');
    await page.getByText('Work 1–10 of 22',{exact:true}).waitFor();
    assert.equal(await workTable.getByText('Scheduled',{exact:false}).count(),0);
    await page.getByLabel('Period',{exact:true}).selectOption('outside');
    await page.getByText('1 assignment',{exact:true}).waitFor();
    await page.getByLabel('Period',{exact:true}).selectOption('all');

    await page.getByRole('button',{name:'Filters and sort',exact:true}).click();
    await page.getByLabel('Type',{exact:true}).selectOption('spark');
    await page.getByText('Work 1–10 of 11',{exact:true}).waitFor();
    await page.getByLabel('Sort',{exact:true}).selectOption('title-desc');
    assert.equal(await workTable.locator('tbody th').first().textContent(),'Work 22');
    await page.getByLabel('Status',{exact:true}).selectOption('Withdrawn');
    await page.getByText('1 assignment',{exact:true}).waitFor();
    await page.getByLabel('Status',{exact:true}).selectOption('all');
    await page.getByLabel('Type',{exact:true}).selectOption('all');
    await page.getByLabel('Sort',{exact:true}).selectOption('release-desc');

    await page.keyboard.press('Escape');
    await page.getByRole('button',{name:'Next work page'}).click();
    await page.getByText('Work 11–20 of 23',{exact:true}).waitFor();
    await page.evaluate(async()=>{window.workspace.hide();await window.workspace.show({classId:'class-a',tab:'work'});});
    await page.getByText('Work 11–20 of 23',{exact:true}).waitFor();
    assert.equal(await workTable.getByText('Work 01',{exact:true}).count(),0);
    await page.getByRole('button',{name:'Next work page'}).click();
    await page.getByText('Work 21–23 of 23',{exact:true}).waitFor();
    assert.equal(await workTable.locator('tbody tr').count(),3);
    await page.getByRole('searchbox',{name:'Search work'}).fill('Work 02');
    await page.getByText('1 assignment',{exact:true}).waitFor();
    await workTable.getByRole('button',{name:'Work 02',exact:true}).click();
    assert.deepEqual(await page.evaluate(()=>window.calls.filter(call=>call[0]==='review').at(-1)),['review',{classId:'class-a',assignmentId:'work-1',listTab:'current'}]);
    await page.getByRole('searchbox',{name:'Search work'}).fill('missing');
    await page.getByText('No work matches your search.').waitFor();
    await page.evaluate(() => window.workspace.show({classId:'class-a',tab:'students'}));
    await page.getByRole('table',{name:'Required work completion',exact:true}).waitFor();
    assert.equal(await page.getByRole('tab').count(),0);
    await page.evaluate(()=>{window.classWork=null;});
    await page.evaluate(() => window.workspace.show({ classId: 'missing' }));
    await page.getByText('This class is unavailable. Choose another class.').waitFor();
    await page.evaluate(() => window.workspace.show());
    await page.getByRole('button', { name: 'Add subject' }).click();
    await page.getByLabel('Subject name').fill('Do not save');
    await page.keyboard.press('Escape');
    assert.equal(await page.getByRole('dialog').count(), 0);
    assert.equal(await page.evaluate(() => window.calls.filter(call => call[0] === 'subject').length), 0);
    await page.getByRole('button', { name: 'Add subject' }).click();
    await page.evaluate(() => window.workspace.hide());
    assert.equal(await page.getByRole('dialog').count(), 0);
    assert.equal(await page.locator('main').textContent(), '');
    await page.evaluate(() => window.workspace.show({ classId: 'class-a', tab: 'work' }));
    assert.equal(await page.getByRole('searchbox',{name:'Search work'}).inputValue(),'missing');
    await page.getByRole('searchbox',{name:'Search work'}).fill('');
    await page.getByText('Vocabulary One', { exact: true }).waitFor();
    await page.evaluate(async () => {
        window.workspace.destroy();
        const root = document.querySelector('main');
        const { createTeacherClassWorkspace } = await import('/js/teacherClassWorkspace.js');
        let resolve;
        const pending = new Promise(done => { resolve = done; });
        const feature = createTeacherClassWorkspace({ schoolRepository: { listYears: async () => [{ year: 2026, label: '2026', archived: false }] }, root, getUserId: () => window.classOwner,
            repository: { listClasses: () => pending, listSubjects: async () => [] } });
        const result = feature.show(); window.classOwner = 'teacher-b';
        resolve([{ id: 'private-a', name: 'Private teacher A', subject: {} }]); await result;
        if (root.textContent.includes('Private teacher A')) throw new Error('Stale account data was rendered');
        feature.destroy();
        if (root.childNodes.length) throw new Error('Destroy retained content');
    });
    await page.evaluate(async () => {
        const {createTeacherClassWorkspace} = await import('/js/teacherClassWorkspace.js');
        const {schoolContext} = await import('/js/services/schoolContext.js');
        const {supabaseService} = await import('/js/supabaseService.js');
        window.savedClient = supabaseService.getClient;
        supabaseService.getClient = () => ({rpc: () => {const q = {abortSignal(){return q;},then(resolve){return Promise.resolve({data:{schools:[{id:'school-a',roles:['school_admin'],active:true}]},error:null}).then(resolve);}};return q;}});
        await schoolContext.load('teacher-b');
        window.loadingResolvers = {};
        const delayed = key => new Promise((resolve,reject) => {window.loadingResolvers[key] = {resolve,reject};});
        window.loadingWorkspace = createTeacherClassWorkspace({root:document.querySelector('main'),getUserId:()=>window.classOwner,
            repository:{listClasses:()=>delayed('classes'),listSubjects:async()=>[],getRoster:()=>delayed('students'),listInvitations:async()=>[],listAssignments:()=>delayed('work'),listClassTeachers:async()=>[]},
            schoolRepository:{listYears:async()=>[],listMembers:()=>delayed('settings')}});
        window.loadingWorkspace.show();
    });
    await page.locator('.class-workspace-loading[data-loading-section="classes"] .class-loading-skeleton').waitFor();
    assert.equal(await page.getByText('Loading classes…',{exact:true}).count(),0);
    assert.equal(await page.locator('main').getAttribute('aria-busy'),'true');
    await page.evaluate(()=>window.loadingResolvers.classes.resolve([{id:'loading-class',name:'Loading test',school_year:2026}]));
    await page.getByText('Classes 1–1 of 1',{exact:true}).waitFor();
    assert.equal(await page.locator('main').getAttribute('aria-busy'),'false');
    await page.evaluate(()=>{window.loadingWorkspace.show({classId:'loading-class',tab:'students'});});
    await page.locator('.class-workspace-loading[data-loading-section="students"] .class-loading-skeleton').waitFor();
    assert.equal(await page.getByText('Loading students…',{exact:true}).count(),0);
    assert.equal(await page.getByRole('heading',{name:'Students',exact:true}).count(),1);
    await page.evaluate(()=>window.loadingResolvers.classes.resolve([{id:'loading-class',name:'Loading test',school_year:2026}]));
    await page.waitForFunction(()=>Boolean(window.loadingResolvers.students));
    await page.evaluate(() => { window.loadingWorkspace.show({classId:'loading-class',tab:'work'}); });
    await page.locator('.class-workspace-loading[data-loading-section="work"] .class-loading-skeleton').waitFor();
    assert.equal(await page.getByText('Loading work…',{exact:true}).count(),0);
    await page.evaluate(()=>window.loadingResolvers.classes.resolve([{id:'loading-class',name:'Loading test',school_year:2026}]));
    await page.waitForFunction(()=>Boolean(window.loadingResolvers.work));
    await page.evaluate(()=>window.loadingResolvers.students.resolve([{studentId:'stale',name:'Stale student',email:'stale@example.org'}]));
    assert.equal(await page.getByText('Stale student',{exact:true}).count(),0);
    await page.evaluate(()=>window.loadingResolvers.work.reject(new Error('Work request failed')));
    await page.getByRole('alert').getByText('Could not load classes. Check your connection and try again.',{exact:true}).waitFor();
    assert.equal(await page.locator('.class-workspace-loading').count(),0);
    assert.equal(await page.locator('main').getAttribute('aria-busy'),'false');
    await page.getByRole('button',{name:'Try again',exact:true}).click();
    await page.locator('.class-workspace-loading[data-loading-section="work"] .class-loading-skeleton').waitFor();
    await page.evaluate(()=>window.loadingResolvers.classes.resolve([{id:'loading-class',name:'Loading test',school_year:2026}]));
    await page.locator('.class-workspace-loading[data-loading-section="work"] .class-loading-skeleton').waitFor();
    await page.evaluate(()=>window.loadingResolvers.work.resolve([]));
    await page.getByText('No work has been assigned to this class.',{exact:true}).waitFor();
    await page.getByRole('button',{name:'Class actions',exact:true}).click();
    await page.getByRole('menuitem',{name:'Manage teachers',exact:true}).click();
    await page.getByText('Loading teachers…',{exact:true}).waitFor();
    assert.equal(await page.getByRole('tab',{name:'Class settings',exact:true}).count(),0);
    await page.evaluate(()=>window.loadingWorkspace.hide());
    await page.evaluate(()=>window.loadingResolvers.settings.resolve([{user_id:'private',display_name:'Private teacher',active:true,roles:['teacher']}]));
    assert.equal(await page.locator('main').textContent(),'');
    assert.equal(await page.getByRole('dialog').count(),0);
    await page.evaluate(async()=>{const {schoolContext}=await import('/js/services/schoolContext.js');schoolContext.clear();const {supabaseService}=await import('/js/supabaseService.js');supabaseService.getClient=window.savedClient;window.loadingWorkspace.destroy();});
    await page.evaluate(async () => {
        const { createTeacherClassWorkspace } = await import('/js/teacherClassWorkspace.js');
        window.reviewResponses = ['pending-spark','closed-spark','accepted-spark'].map(assignment_id => ({assignment_id,student_id:'one',revision:assignment_id === 'accepted-spark' ? 1 : 2,evaluation:{needsTeacherReview:true}}));
        window.reviewWorkspace = createTeacherClassWorkspace({root:document.querySelector('main'),getUserId:()=>window.classOwner,
            repository:{
                listClasses:async()=>[{id:'review-class',name:'Review class',canTeach:true,school_year:2026}],
                listAssignments:async()=>[
                    {id:'pending-spark',kind:'spark',title:'Pending Spark',release_at:'2026-01-01T00:00:00Z'},
                    {id:'closed-spark',kind:'spark',title:'Closed Spark',release_at:'2026-01-01T00:00:00Z',close_at:'2026-02-01T00:00:00Z'},
                    {id:'accepted-spark',kind:'spark',title:'Accepted Spark',release_at:'2026-01-01T00:00:00Z'},
                    {id:'vocabulary',kind:'vocabulary',title:'Vocabulary',release_at:'2026-01-01T00:00:00Z'}],
                listReviewResponses:async()=>{if(window.failReviewCounts)throw new Error('Review unavailable');return window.reviewResponses;},
                assignmentFeedback:async()=>[{student_id:'one',activity_type:'',response_revision:1,review_status:'reviewed'}]
            },onReview:context=>window.reviewNavigation=context});
        await window.reviewWorkspace.show({classId:'review-class',workView:'current'});
    });
    assert.equal(await page.locator('.class-work-review-count').count(), 1);
    await page.getByRole('button',{name:'Needs review',exact:true}).click();
    await page.getByRole('button',{name:'Pending Spark',exact:true}).waitFor();
    assert.equal(await page.getByRole('button',{name:'Closed Spark',exact:true}).count(), 1);
    assert.equal(await page.getByRole('button',{name:'Accepted Spark',exact:true}).count(), 0);
    assert.equal(await page.getByRole('button',{name:'Vocabulary',exact:true}).count(), 0);
    await page.getByRole('button',{name:'Pending Spark',exact:true}).click();
    assert.equal(await page.evaluate(() => window.reviewNavigation.listTab), 'needs-review');
    for (const width of [320,390,768,1280]) {
        await page.setViewportSize({width,height:800});
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true, `Classwork review fits ${width}px`);
    }
    await page.evaluate(async () => { window.failReviewCounts = true; await window.reviewWorkspace.show({classId:'review-class',workView:'needs-review'}); });
    await page.getByRole('button',{name:'Retry review counts',exact:true}).waitFor();
    await page.getByRole('button',{name:'Current',exact:true}).click();
    await page.getByRole('button',{name:'Vocabulary',exact:true}).waitFor();
    await page.evaluate(() => { window.failReviewCounts = false; window.reviewResponses = []; });
    await page.getByRole('button',{name:'Retry review counts',exact:true}).click();
    await page.waitForFunction(() => document.querySelector('main').getAttribute('aria-busy') === 'false');
    await page.getByRole('button',{name:'Needs review',exact:true}).click();
    await page.getByText('No submissions need review.',{exact:true}).waitFor();
    console.log('Teacher class workspace smoke passed, including review counts, pending/accepted/closed submissions, review-count failure/retry, mobile layout, and assignment navigation.');
} finally { await browser?.close(); server?.kill(); }
