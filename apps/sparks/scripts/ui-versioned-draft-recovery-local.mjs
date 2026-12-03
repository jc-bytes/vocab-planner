import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { createClient } from '@supabase/supabase-js';
import { ensureViteServer } from './lib/local-vite-server.mjs';
import { AUDIT_PASSWORD, AUDIT_STUDENT_EMAIL, AUDIT_TEACHER_EMAIL, seedLocalAuditData } from './lib/local-supabase-audit.mjs';
import { seedReturningStudentGuidePreferences } from './lib/student-guide-fixture.mjs';

const fixture = await seedLocalAuditData();
const { browserConfig, classroom, users, vocabularyAssignmentId } = fixture;
const unitKey = 'assignment:' + vocabularyAssignmentId;
const unitId = 'assignment.' + vocabularyAssignmentId;
const profileDir = await mkdtemp(join(tmpdir(), 'sparks-draft-profiles-'));
const contexts = new Set();
const port = 19670, baseUrl = 'http://127.0.0.1:' + port;
const built = process.argv.includes('--built');
const keepCurrent = process.argv.includes('--keep-current');
const expectedCard = keepCurrent ? 1 : 2;
const server = await ensureViteServer({ baseUrl, host: '127.0.0.1', port, probePath: '/student.html',
    ...(built ? { args: ['vite','preview','--outDir','dist-desktop','--host','127.0.0.1','--port',String(port),'--strictPort'] } : {}) });
const owner = { p_expected_user_id: users.student.id, p_unit_key: unitKey };
const api = createClient(browserConfig.url, browserConfig.publishableKey, {auth:{persistSession:false,autoRefreshToken:false}});
const run = String(Date.now());
const firstWord = 'storage';
async function read() {
    return (await api.rpc('read_student_unit_draft_owned_v1', owner).throwOnError()).data;
}
async function profile(name, role = 'student') {
    // The shipped CSP permits local Supabase on port 54321. An isolated rehearsal may use
    // another loopback port, including when its service worker serves the cached HTML.
    const isolatedPort = new URL(browserConfig.url).port !== '54321';
    const ctx = await chromium.launchPersistentContext(join(profileDir,name),{
        viewport:{width:1440,height:1000}, timezoneId:'America/Panama', bypassCSP:isolatedPort
    });
    contexts.add(ctx);
    await ctx.addInitScript(config => { window.SUPABASE_CONFIG = config; },browserConfig);
    if (isolatedPort) await ctx.grantPermissions(['local-network-access'],{origin:baseUrl});
    await ctx.route('https://*.supabase.co/**',route=>route.abort());
    const page = ctx.pages()[0] || await ctx.newPage();
    page.on('pageerror',error=>console.error('Browser error:',error.stack));
    await seedReturningStudentGuidePreferences(page,users.student.id);
    page.setDefaultTimeout(30000);
    await page.goto(baseUrl+'/'+role+'.html');
    if (role==='teacher') {
        await page.locator('#teacher-email').fill(AUDIT_TEACHER_EMAIL);
        await page.locator('#teacher-password').fill(AUDIT_PASSWORD);
        await page.locator('#teacher-login-form button[type=submit]').click();
        await page.getByRole('heading',{name:'My classes',exact:true}).waitFor();
    } else {
        const loggedIn = page.locator('#student-tab-shell:not(.hidden)');
        await loggedIn.or(page.locator('#login-email:visible')).first().waitFor();
        if (!await loggedIn.isVisible() && await page.locator('#login-email').isVisible()) {
            await page.locator('#login-email').fill(AUDIT_STUDENT_EMAIL);
            await page.locator('#login-password').fill(AUDIT_PASSWORD);
            await page.locator('#student-login-form button[type=submit]').click();
        }
        await loggedIn.waitFor().catch(async error => {
            const status = await page.locator('#auth-status, #login-error').allTextContents();
            console.error('Local test login failed on device', name, status);
            throw error;
        });
        await page.waitForFunction(() => window.studentApp?.authInitialized);
        await openUnit(page);
    }
    return page;
}
async function openUnit(page) {
    await page.evaluate(unitId => window.studentApp.navigateTo({view:'unit',unitId}),unitId);
    await page.locator('#activity-menu-view.active').waitFor();
    await page.waitForFunction(k => Number.isInteger(window.studentApp.progressData.units[k]?._draftSync?.revision),unitKey);
}
// Set the two editable values together, just as the unit autosave does, so the devices
// really start from the same server revision. Verify the selected point in the activity itself.
async function edit(page, text, card) {
    await page.evaluate(({firstWord,text,card})=>{
        const app=window.studentApp;
        const unit=app.activities.progressFlow.getCurrentUnitProgress();
        unit.wordHunt ||= {};
        unit.wordHunt[firstWord]={...unit.wordHunt[firstWord],definition:text};
        unit.states ||= {};
        unit.states.flashcards={currentIndex:card,answeredCards:[],attemptsByCard:{},savedAt:Date.now()};
        app.progress.saveLocalProgress();
    },{firstWord,text,card});
}
async function until(readValue, check, message) {
    const end=Date.now()+18000;
    let value;
    do {
        value=await readValue();
        if(check(value))return value;
        await new Promise(r=>setTimeout(r,120));
    } while(Date.now()<end);
    throw new Error(message+' (latest revision '+value?.revision+')');
}
try {
    await api.auth.signInWithPassword({email:AUDIT_STUDENT_EMAIL,password:AUDIT_PASSWORD}).then(({error})=>{if(error)throw error;});
    // A previous run may have stopped at the choice screen in this local test class.
    for(const alternate of (await read()).conflicts) {
        const latest=await read();
        await api.rpc('resolve_student_unit_draft_owned_v1',{...owner,p_edit_id:alternate.editId,p_expected_revision:latest.revision,p_choice:'current'}).throwOnError();
    }
    const a=await profile('a'), b=await profile('b');
    const base=(await read()).revision;
    await b.context().setOffline(true);
    await edit(b,'Offline edit '+run,2);
    await b.waitForFunction(k=>Boolean(studentApp.progressData.units[k]?._draftSync?.pending),unitKey);
    // Wait for the real IndexedDB transaction before closing the offline device.
    await b.evaluate(async owner=>{ await studentApp.progress.cloud.syncQueue.drafts.staging.get(owner); },users.student.id);
    await b.context().close();contexts.delete(b.context());
    await edit(a,'Connected edit '+run,1);
    const newer=await until(read,v=>v.work.wordHunt?.[firstWord]?.definition==='Connected edit '+run,'Connected edit did not reach the database');
    assert.ok(newer.revision>base);
    assert.equal(newer.work.states.flashcards.currentIndex,1);
    assert.equal(newer.conflicts.length,0);
    await profile('b');
    const conflict=await until(read,v=>v.conflicts.some(x=>x.work.wordHunt?.[firstWord]?.definition==='Offline edit '+run),'Returning device did not preserve its alternate');
    assert.equal(conflict.work.states.flashcards.currentIndex,1);
    const mine=conflict.conflicts.find(x=>x.work.wordHunt?.[firstWord]?.definition==='Offline edit '+run);
    assert.equal(mine.work.states.flashcards.currentIndex,2);
    const c=await profile('c');
    const chooser=c.locator('#student-draft-recovery');
    await chooser.getByText('Offline edit '+run,{exact:true}).waitFor();
    await chooser.getByText('Connected edit '+run,{exact:true}).waitFor();
    const choice = keepCurrent ? 'Keep current version' : 'Use recovered version';
    const expectedAnswer = (keepCurrent ? 'Connected edit ' : 'Offline edit ') + run;
    await chooser.getByRole('button',{name:choice}).click();
    await until(read,v=>v.conflicts.length===0 && v.work.wordHunt?.[firstWord]?.definition===expectedAnswer,'Choosing a version did not persist');
    await a.reload();
    await a.waitForFunction(() => window.studentApp?.authInitialized);
    await openUnit(a);
    await a.waitForFunction(([key,card]) => studentApp.progressData.units[key]?.states?.flashcards?.currentIndex === card, [unitKey,expectedCard]);
    await a.locator('#activity-menu-view.active .activity-card[data-activity="flashcards"]').click();
    await a.waitForFunction(card=>studentApp.activityInstance?.currentIndex===card, expectedCard).catch(async error=>{
        console.error('Resume diagnostics',await a.evaluate(k=>({hash:location.hash,activity:studentApp.currentActivityType,
            instance:studentApp.activityInstance?.constructor.name,index:studentApp.activityInstance?.currentIndex,
            unit:studentApp.progressData.units[k]?.states?.flashcards,
            initial:studentApp.activityInstance?.initialState, activityText:document.getElementById('activity-container')?.innerText?.slice(0,600),
            dialogs:[...document.querySelectorAll('[role=dialog]')].filter(n=>n.getClientRects().length).map(n=>n.textContent.slice(0,90))}),unitKey));
        throw error;
    });
    console.log('Both drafts and checkpoints were available. After choosing “' + choice + '”, the first device reopened card index ' + expectedCard + '.');

    const teacher=await profile('teacher','teacher');
    const learningRead = mode => teacher.waitForResponse(response => {
        const req = response.request();
        if (!response.url().endsWith('/rpc/get_teacher_learning_results_owned_v1') || req.method() !== 'POST') return false;
        const args = req.postDataJSON();
        return args.p_expected_user_id === users.teacher.id && JSON.parse(args.p_payload).mode === mode;
    });
    await teacher.goto(baseUrl+'/teacher.html#/teacher/assignments?class='+classroom.id+'&assignment='+vocabularyAssignmentId+'&tab=student-work');
    const refreshResults = teacher.getByRole('button',{name:'Refresh game results',exact:true});
    await refreshResults.waitFor();
    const [resultsRead] = await Promise.all([learningRead('results'), refreshResults.click()]);
    assert.equal(resultsRead.status(), 200);
    await teacher.getByText(/No game point results have been synced|Points use the original answers/).waitFor();
    const gradesRead = learningRead('grades');
    await teacher.getByRole('tab',{name:'Details',exact:true}).click();
    assert.equal((await gradesRead).status(), 200);
    await teacher.getByLabel('Shared speed target in seconds',{exact:true}).waitFor();
    const hash='#/teacher/students?class='+classroom.id+'&display=grades&period=custom&from=2025-12-30&to=2026-12-31';
    await teacher.goto(baseUrl+'/teacher.html'+hash);
    const table=teacher.getByRole('table',{name:'Class vocabulary grades'});
    const settings=table.getByRole('button',{name:/Grading settings for Cross-browser Audit Vocabulary/i}).first();
    await settings.click().catch(async(error)=>{
        console.error('Gradebook diagnostics',await teacher.evaluate(()=>({url:location.hash,main:document.body.innerText.slice(-2500)})));
        throw error;
    });
    await teacher.getByLabel('Grade this vocabulary', {exact:true}).check();
    const points=teacher.getByLabel('Required work points',{exact:true});
    const next=Number(await points.inputValue())===43?44:43;
    await points.fill(String(next));
    await teacher.getByRole('button',{name:'Save grading',exact:true}).click();
    await teacher.getByRole('dialog').waitFor({state:'detached'});
    await settings.click();
    await teacher.getByRole('button',{name:'Publish current grades',exact:true}).click();
    await teacher.getByRole('dialog').waitFor({state:'detached'});
    const {data: studentGrades}=await api.rpc('my_class_vocabulary_grades_v1',{p_school_id:fixture.schoolId,p_class_id:classroom.id}).throwOnError();
    const published=studentGrades.grades.find(g=>g.assignmentId===vocabularyAssignmentId);
    assert.ok(published && published.maxPoints===next, 'Student can read the new grade published from the teacher screen');
    console.log('Teacher saved grading settings and published grades. The student read the published grade back.');
} finally {
    await Promise.allSettled([...contexts].map(c=>c.close()));
    server?.kill();
    await rm(profileDir,{recursive:true,force:true});
}
