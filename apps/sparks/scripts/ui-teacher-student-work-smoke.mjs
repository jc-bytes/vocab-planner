import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {chromium} from 'playwright';
import {ensureViteServer} from './lib/local-vite-server.mjs';
import {assertNoAccessibilityViolations} from './lib/accessibility-audit.mjs';

const baseUrl = 'http://127.0.0.1:8145';
let browser,server;
try {
    server = await ensureViteServer({baseUrl,probePath:'/',host:'127.0.0.1',port:8145});
    browser = await chromium.launch();
    const context = await browser.newContext({viewport:{width:1440,height:1000}});
    const page = await context.newPage();
    const errors = []; page.on('pageerror',error => errors.push(error.message));
    const html = await readFile(new URL('../teacher.html',import.meta.url),'utf8');
    const styles = [...html.matchAll(/<link[^>]+rel="stylesheet"[^>]*>/g)].map(match => match[0]).join('');
    await page.route('**/student-work-fixture',route => route.fulfill({contentType:'text/html',body:`<!doctype html><html lang="en"><head><title>Student work</title><meta name="viewport" content="width=device-width,initial-scale=1">${styles}</head><body class="teacher-site"><div class="app-container"><main class="teacher-main"><section id="teacher-assignments-view" class="view active"></section></main></div></body></html>`}));
    await page.goto(`${baseUrl}/student-work-fixture`);
    await page.evaluate(async () => {
        const {createTeacherAssignmentsWorkspace} = await import('/js/teacherAssignmentsWorkspace.js');
        const {createTeacherWorkspaceCache} = await import('/js/services/teacherWorkspaceCache.js');
        const state = window.workFixture = {owner:'teacher-a',calls:{},notes:[],routes:[]};
        const count = key => { state.calls[key] = (state.calls[key] || 0) + 1; };
        const settings = {requiredActivities:['flashcards','matching'],additionalActivities:['quiz','illustration']};
        const records = [{studentId:'a',name:'Ana',activity:'flashcards',score:80,accuracy:75,details:{evidence:{correctCount:4,totalCount:5}}},
            {studentId:'a',name:'Ana',activity:'quiz',score:75,accuracy:75,details:{evidence:{answeredCount:1,totalCount:4}}}];
        const assignment = {id:'vocab',class_id:'class-a',kind:'vocabulary',title:'Measured model review',release_at:'2026-01-01'};
        const source = state.source = {
            listClasses:async () => { count('classes'); return [{id:'class-a',name:'6A',school_year:2026,canTeach:true}]; },
            listAssignments:async () => { count('assignments'); return [assignment]; },
            getRoster:async () => { count('roster'); return [{studentId:'a',name:'Ana'},{studentId:'b',name:'Ben'},{studentId:'c',name:'Cam'}]; },
            getResults:async () => { count('results'); return records; },
            readAssignment:async () => { count('material'); return {content:{activitySettings:settings}}; },
            listVerifiedVocabularyCompletions:async () => [],
            assignmentFeedback:async () => state.notes,
            studentInsight:async studentId => { count(`insight-${studentId}`); return {assignments:[{id:'vocab',content:{activitySettings:settings},
                progress:studentId === 'a' ? [{activity_type:'flashcards',score:80,verified:false}] : [],
                replacementCredits:studentId === 'b' ? [{activityType:'matching',sourceTitle:'Replacement project'}] : []}]}; },
            studentAttempts:async (studentId,assignmentId,activity,offset) => {
                count(`attempts-${studentId}-${activity}-${offset}`);
                if (state.deferAttempts) return new Promise(resolve => { state.releaseAttempts = resolve; });
                if (studentId !== 'a' || activity !== 'quiz') return {total:0,attempts:[]};
                return {total:21,attempts:offset ? [{startedAt:'2026-10-01',captureQuality:'partial'}] : Array.from({length:20},(_,index) => ({
                    startedAt:`2026-10-${String(21-index).padStart(2,'0')}`,finishedAt:'2026-10-21',accuracy:75,captureQuality:'complete',activeSeconds:90,
                    state:{questions:[{word:'Model',correctAnswer:'A representation'}],selectedAnswers:[{selected:'A photo only',correct:'A representation',isCorrect:false}]}
                }))};
            },
            readWordHuntEvidence:async () => { count('word-hunt'); return [{work_data:{wordHunt:{Model:{definition:'A representation',exampleOne:'A model bridge'}}}}]; },
            saveStudentFeedback:async input => {
                const record = {assignment_id:input.assignmentId,student_id:input.studentId,activity_type:input.activityType,
                    note:input.note,revision:input.expectedRevision+1,review_status:input.reviewStatus,response_revision:input.responseRevision,updated_at:'2026-11-14'};
                state.notes = [...state.notes.filter(item => item.student_id !== record.student_id || item.activity_type !== record.activity_type),record]; return record;
            },
            studentFeedbackHistory:async () => state.notes
        };
        state.repository = createTeacherWorkspaceCache({repository:source,getAccountId:() => state.owner});
        state.workspace = createTeacherAssignmentsWorkspace({root:document.querySelector('#teacher-assignments-view'),repository:state.repository,
            getUserId:() => state.owner,onReturn:route => { state.returnRoute = route; },onNavigate:route => { state.routes.push(route); return state.workspace.show(route); }});
        await state.workspace.show({classId:'class-a',assignmentId:'vocab',returnTo:'classwork'});
    });
    const back = page.getByRole('button',{name:'Back to Classwork',exact:true});
    assert.equal(await back.innerText(),'');
    assert.equal(await back.locator('svg').count(),1);
    assert.equal(await page.locator('.assignment-detail-heading h3').count(),1);
    await back.click();
    assert.equal(await page.evaluate(() => window.workFixture.returnRoute.assignmentId),'vocab');
    await page.getByRole('button',{name:'Ana',exact:true}).click();
    const panel = page.locator('.student-work-detail');
    await page.getByRole('button',{name:'Cam',exact:true}).click();
    await panel.getByRole('heading',{name:'Cam',exact:true}).waitFor();
    assert.deepEqual(await page.locator('[data-student-row]').evaluateAll(rows => rows.map(row => row.dataset.studentRow)),['a','b','c'],'Clicking a visible student preserves roster order');
    assert.equal(await page.locator('[data-student-row="c"]').getAttribute('data-selected'),'true');
    await page.getByRole('button',{name:'Ana',exact:true}).click();
    await panel.getByRole('heading',{name:'Ana',exact:true}).waitFor();
    assert.equal(await panel.getByRole('heading',{name:'Ana',exact:true}).evaluate(heading => document.activeElement === heading && getComputedStyle(heading).outlineStyle === 'none'),true,'Announce the selected student without outlining the name');
    assert.equal(await panel.getByText('40%',{exact:true}).count(),1);
    assert.equal(await panel.locator('details').count(),0);
    assert.equal(await panel.getByText('Optional',{exact:true}).count(),1,'Use one legend instead of repeated optional labels');
    assert.equal(await page.locator('[data-student-row="a"]').getAttribute('data-selected'),'true');
    assert.equal(await panel.getByRole('button',{name:'Close student details',exact:true}).innerText(),'');
    assert.equal(await panel.getByRole('button',{name:'Next student',exact:true}).locator('svg').count(),1);
    assert.equal(await page.evaluate(() => Object.keys(window.workFixture.calls).filter(key => key.startsWith('attempts')).length),0,'Evidence is loaded only when selected');
    const activityTable = panel.getByRole('table',{name:'Activities for Ana',exact:true});
    assert.match(await activityTable.getByRole('row',{name:/Matching/}).innerText(),/0%.*—.*Not started/s);
    await activityTable.getByRole('button',{name:'Quiz, optional',exact:true}).click();
    await panel.getByRole('table',{name:'Captured answers',exact:true}).waitFor();
    assert.match(await panel.getByRole('table',{name:'Captured answers',exact:true}).innerText(),/A photo only.*A representation.*Incorrect/s);
    await panel.getByRole('button',{name:'More attempts',exact:true}).click();
    await panel.getByText('Partial evidence',{exact:true}).waitFor();
    await panel.getByRole('tab',{name:'Teacher notes',exact:true}).click();
    await panel.getByLabel('Note',{exact:true}).fill('Preserve this draft');
    await panel.getByRole('button',{name:'Next student',exact:true}).click();
    await panel.getByRole('heading',{name:'Ben',exact:true}).waitFor();
    await panel.getByRole('cell',{name:'Replacement credit',exact:true}).waitFor();
    assert.equal(await page.locator('[data-student-row="b"]').getAttribute('data-selected'),'true');
    assert.equal(await page.locator('[data-student-row]').first().getAttribute('data-student-row'),'b','Keep the reviewed student at the top of the roster');
    assert.equal(await page.locator('[data-student-row="b"] > th').evaluate(cell => parseFloat(getComputedStyle(cell).paddingInlineStart) >= 10),true,'Leave room between the selected edge and student name');
    assert.equal(await page.locator('[data-student-row="a"]').getAttribute('data-selected'),'false');
    assert.deepEqual(await page.locator('[data-student-row]').evaluateAll(rows => rows.map(row => row.dataset.studentRow)),['b','c','a'],'Rotate the whole roster, not only the selected row');
    await panel.getByRole('button',{name:'Next student',exact:true}).click();
    await panel.getByRole('heading',{name:'Cam',exact:true}).waitFor();
    assert.deepEqual(await page.locator('[data-student-row]').evaluateAll(rows => rows.map(row => row.dataset.studentRow)),['c','a','b']);
    await panel.getByRole('button',{name:'Next student',exact:true}).click();
    await panel.getByRole('heading',{name:'Ana',exact:true}).waitFor();
    await panel.getByRole('button',{name:'Previous student',exact:true}).click();
    await panel.getByRole('heading',{name:'Cam',exact:true}).waitFor();
    await panel.getByRole('button',{name:'Previous student',exact:true}).click();
    await panel.getByRole('heading',{name:'Ben',exact:true}).waitFor();
    await panel.getByRole('button',{name:'Previous student',exact:true}).click();
    await panel.getByRole('table',{name:'Activities for Ana',exact:true}).getByRole('button',{name:'Quiz, optional',exact:true}).click();
    await panel.getByRole('tab',{name:'Teacher notes',exact:true}).click();
    assert.equal(await panel.getByLabel('Note',{exact:true}).inputValue(),'Preserve this draft');
    await panel.getByRole('button',{name:'Save teacher note',exact:true}).click();
    await panel.getByText('Teacher note saved.',{exact:true}).waitFor();
    await panel.getByLabel('Note for',{exact:true}).selectOption('');
    await panel.getByLabel('Note',{exact:true}).fill('Assignment draft');
    await panel.getByRole('tab',{name:'Attempts',exact:true}).click();
    await panel.getByRole('table',{name:'Captured answers',exact:true}).waitFor();
    assert.equal(await page.evaluate(() => window.workFixture.calls['attempts-a-quiz-0']),1,'Switching evidence tabs reuses the scoped cache');
    await panel.getByRole('table',{name:'Activities for Ana',exact:true}).getByRole('button',{name:'Word Hunt, optional',exact:true}).click();
    await panel.getByRole('tab',{name:'Word Hunt evidence',exact:true}).click();
    await panel.getByText('A model bridge',{exact:true}).waitFor();
    await assertNoAccessibilityViolations(page,'Student work details',{include:['#teacher-assignments-view']});
    for (const width of [320,390,1440]) {
        await page.setViewportSize({width,height:900});
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),true,`Student detail fits ${width}px`);
    }
    await page.screenshot({path:'/tmp/sparks-student-work-desktop.png',fullPage:true});
    assert.equal(await page.evaluate(() => {
        const root = document.querySelector('#teacher-assignments-view');
        const heading = root.querySelector('.assignment-detail-heading');
        const tabs = root.querySelector('[role="tablist"]');
        const roster = root.querySelector('.assignment-review-results');
        const details = root.querySelector('.student-work-detail-activities');
        const studentHeading = root.querySelector('.student-work-detail-header > h3');
        const progress = root.querySelector('.student-work-detail-summary');
        const fixedElements = [heading,tabs,studentHeading,progress];
        const before = fixedElements.map(element => element.getBoundingClientRect().top);
        const spacers = [roster,details].map(container => { const spacer = document.createElement('div'); spacer.style.height = '2000px'; container.append(spacer); return spacer; });
        roster.scrollTop = 100; details.scrollTop = 200;
        const fixed = fixedElements.every((element,index) => element.getBoundingClientRect().top === before[index]);
        const separate = roster.scrollTop === 100 && details.scrollTop === 200 && root.closest('main').scrollTop === 0 && root.querySelector('#assignment-student-detail').scrollTop === 0;
        spacers.forEach(spacer => spacer.remove()); roster.scrollTop = 0; details.scrollTop = 0;
        return fixed && separate;
    }),true,'Assignment header, student name and progress stay fixed while roster and activities scroll independently');
    assert.equal(await panel.evaluate(host => {
        const heading = host.querySelector('.student-work-detail-header > h3').getBoundingClientRect();
        const controls = host.querySelector('.student-work-detail-controls').getBoundingClientRect();
        return heading.top < controls.bottom && controls.top < heading.bottom;
    }),true,'Student name and navigation share one row');
    await panel.getByRole('button',{name:'Close student details',exact:true}).click();
    assert.equal(await page.locator('[data-student-row]').first().getAttribute('data-student-row'),'a','Closing details restores the original roster order');
    await page.getByRole('button',{name:'Ana',exact:true}).click();
    await panel.getByRole('table',{name:'Activities for Ana',exact:true}).getByRole('button',{name:'Flashcards, required',exact:true}).click();
    await panel.getByRole('tab',{name:'Teacher notes',exact:true}).click();
    await panel.getByLabel('Note for',{exact:true}).selectOption('');
    assert.equal(await panel.getByLabel('Note',{exact:true}).inputValue(),'Assignment draft');
    const calls = await page.evaluate(() => window.workFixture.calls);
    assert.equal(calls.results,1); assert.equal(calls.material,1); assert.equal(calls.roster,1);
    await page.evaluate(async () => {
        const state = window.workFixture;
        await state.repository.invalidateWorkspaceCache(); state.deferAttempts = true;
    });
    await panel.getByRole('table',{name:'Activities for Ana',exact:true}).getByRole('button',{name:'Matching, required',exact:true}).click();
    await panel.getByRole('tab',{name:'Attempts',exact:true}).click();
    await page.waitForFunction(() => Boolean(window.workFixture.releaseAttempts));
    await panel.getByRole('button',{name:'Next student',exact:true}).click();
    await page.evaluate(() => window.workFixture.releaseAttempts({total:1,attempts:[{startedAt:'2026-01-01',state:{secret:'Old student evidence'}}]}));
    assert.equal(await page.getByText('Old student evidence',{exact:false}).count(),0);
    await page.evaluate(() => { window.workFixture.workspace.destroy(); });
    assert.deepEqual(errors,[]);
    console.log('Student work: selected rows, icon controls, requirement colors, partial progress, untouched tasks, credits, lazy evidence, pagination, draft retention, scoped caching, responsive layout, accessibility and late-read isolation passed.');
} finally { await browser?.close(); server?.kill(); }
