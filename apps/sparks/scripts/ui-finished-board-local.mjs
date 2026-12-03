import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {chromium} from 'playwright';
import {readLocalSupabaseStatus,createLocalAdminClient,getBrowserSupabaseConfig,runLocalAuditSql} from './lib/local-supabase-audit.mjs';
import {ensureViteServer} from './lib/local-vite-server.mjs';
import {seedReturningStudentGuidePreferences} from './lib/student-guide-fixture.mjs';
// Requires a disposable local Supabase rehearsal with the actual migrated schema and built app.
assert.ok(process.env.SPARKS_TEST_SUPABASE_WORKDIR && process.env.SPARKS_TEST_DB_CONTAINER?.startsWith('supabase_db_'));
const local=await readLocalSupabaseStatus({startIfStopped:false}),admin=createLocalAdminClient(local),config=getBrowserSupabaseConfig(local);
const sql=q=>runLocalAuditSql('\\set QUIET 1\n\\pset format unaligned\n\\pset tuples_only on\n'+q).trim();
assert.equal(sql("select to_regprocedure('private.student_activity_attempt_board_v1(private.student_activity_attempts)') is not null;"),'t');
const tag=randomUUID(),school=randomUUID(),cls=randomUUID(),subject=randomUUID(),v='board-'+tag,edition=randomUUID(),assignment=randomUUID(),attempt=randomUUID();
const password='Local-'+randomUUID(), tEmail='teacher-board-'+tag+'@aid.edu.pa', sEmail='student-board-'+tag+'@aid.edu.pa';
async function account(email,role){
 const token=randomUUID(),meta={first_name:'Board',last_name:role};
 if(role==='teacher')await admin.from('teacher_allowlist').insert({email,active:true}).throwOnError();
 await admin.rpc('issue_auth_user_provisioning_ticket',{p_email:email,p_token:token}).throwOnError();
 const {data,error}=await admin.auth.admin.createUser({email,password,email_confirm:true,user_metadata:{...meta,provisioning_token:token}});if(error)throw error;
 await admin.from('profiles').update({role,must_change_password:false,first_name:'Board',last_name:role,...(role==='student'?{grade_level:6,section_letter:'A'}:{})}).eq('user_id',data.user.id).throwOnError();
 return data.user.id;
}
const teacher=await account(tEmail,'teacher'),student=await account(sEmail,'student');
await admin.rpc('provision_student_progress_v2',{p_student_id:student,p_student_profile:{firstName:'Board',lastName:'student',email:sEmail,grade:'6',group:'A'}}).throwOnError();
const words=['Sensor','Network','Storage','Display'].map((word,i)=>({word,definition:'Definition '+(i+1)})),settings={requiredActivities:['flashcards'],additionalActivities:[]};
const board={currentIndex:2,answeredCards:[0,1,2],attemptsByCard:{0:1,1:1,2:1},savedAt:1735550000000};
const date=new Date(),year=date.getFullYear(),title='Original board vocabulary',unitKey='assignment:'+assignment;
sql(`begin;
 insert into public.schools(id,name,timezone,active) values('${school}','Board rehearsal','America/Panama',true);
 insert into public.school_academic_years(school_id,year,label) values('${school}',${year},'${year}');
 insert into public.school_memberships(school_id,user_id,grade,section) values('${school}','${teacher}',null,null),('${school}','${student}','6','A');
 insert into public.school_member_roles(school_id,user_id,role) values('${school}','${teacher}','school_admin'),('${school}','${teacher}','teacher'),('${school}','${student}','student');
 insert into public.teacher_subjects(id,owner_id,school_id,name) values('${subject}','${teacher}','${school}','Board technology');
 insert into public.teaching_classes(id,school_id,owner_id,subject_id,name,school_year) values('${cls}','${school}','${teacher}','${subject}','Board class',${year});
 insert into public.class_memberships(class_id,student_id) values('${cls}','${student}');
 insert into public.vocabularies(id,owner_id,school_id,teacher_subject_id,name,words,grades,activity_settings,subject_slug)
 values('${v}','${teacher}','${school}','${subject}','${title}','${JSON.stringify(words)}',array['6'],'${JSON.stringify(settings)}','technology');
 insert into private.class_material_versions(id,owner_id,school_id,vocabulary_id,student_content) values('${edition}','${teacher}','${school}','${v}',
 '${JSON.stringify({kind:'vocabulary',name:title,words,activitySettings:settings})}');
 insert into public.class_assignments(id,owner_id,school_id,class_id,version_id,title,kind,release_at,publication_key)
 values('${assignment}','${teacher}','${school}','${cls}','${edition}','${title}','vocabulary',now()-interval '1 hour',gen_random_uuid());
 insert into public.student_unit_progress(user_id,unit_key,unit_id,assignment_id) values('${student}','${unitKey}','${v}','${assignment}');
 insert into public.student_activity_state(user_id,unit_key,activity_type,state_data,assignment_id)
 values('${student}','${unitKey}','flashcards','${JSON.stringify(board)}','${assignment}');
 insert into private.student_activity_attempts(id,user_id,vocabulary_id,unit_key,activity_type,started_at,finished_at,completed_at,score,accuracy,state_snapshot,assignment_id,correct_actions,attempted_actions)
 values('${attempt}','${student}','${v}','${unitKey}','flashcards',now()-interval '3 minutes',now()-interval '2 minutes',now()-interval '2 minutes',75,75,'${JSON.stringify(board)}','${assignment}',3,4);
 insert into public.student_activity_progress(user_id,unit_key,activity_type,is_complete,score,accuracy,plays,latest_attempt_id,best_attempt_id,finished_runs,assignment_id)
 values('${student}','${unitKey}','flashcards',true,75,75,1,'${attempt}','${attempt}',1,'${assignment}'); commit;`);
const physical=()=>JSON.parse(sql(`select jsonb_build_object('linked',a.checkpoint_owner=a.user_id,'inlineBoard',a.state_snapshot,'current',s.state_data)
 from private.student_activity_attempts a join public.student_activity_state s on (s.user_id,s.unit_key,s.activity_type)=(a.user_id,a.unit_key,a.activity_type) where a.id='${attempt}';`));
assert.equal(physical().linked,true);assert.equal(physical().inlineBoard,null);assert.deepEqual(physical().current,board);
const port=19687,url='http://127.0.0.1:'+port,server=await ensureViteServer({baseUrl:url,host:'127.0.0.1',port,probePath:'/student.html',args:['vite','preview','--outDir','dist-desktop','--host','127.0.0.1','--port',String(port),'--strictPort']});
const browser=await chromium.launch();
async function login(role){
 const ctx=await browser.newContext({bypassCSP:new URL(config.url).port!=='54321',viewport:{width:1400,height:950},timezoneId:'America/Panama'});
 await ctx.route('https://*.supabase.co/**',r=>r.abort());await ctx.grantPermissions(['local-network-access'],{origin:url});await ctx.addInitScript(c=>{window.SUPABASE_CONFIG=c},config);
 const p=await ctx.newPage();p.setDefaultTimeout(30000);await seedReturningStudentGuidePreferences(p,student);await p.goto(url+'/'+role+'.html');
 const t=role==='teacher';await p.locator(t?'#teacher-email':'#login-email').fill(t?tEmail:sEmail);await p.locator(t?'#teacher-password':'#login-password').fill(password);
 for(let n=1;n<=4;n++){const [r]=await Promise.all([p.waitForResponse(r=>r.request().method()==='POST'&&r.url().includes('/auth/v1/token')),p.locator('#'+role+'-login-form button[type=submit]').click()]);
 if(r.ok())break;if(n===4||![429,502,503,504].includes(r.status()))throw Error('Local login HTTP '+r.status());await p.waitForTimeout(n*1000);}
 if(t)await p.getByRole('heading',{name:'My classes',exact:true}).waitFor();else await p.waitForFunction(()=>window.studentApp?.authInitialized && !document.querySelector('#student-tab-shell').classList.contains('hidden'));
 return p;
}
async function teacherSees(p){
 await p.goto(url+'/teacher.html#/teacher/students?class='+cls);await p.getByRole('row').filter({hasText:'Board student'}).getByRole('button',{name:/Actions for/}).click();
 await p.getByRole('menuitem',{name:'View profile',exact:true}).click();await p.locator('[data-student-profile-tab="assigned"]').click();
 const box=p.locator('#student-profile-assigned-work details').filter({has:p.locator('[data-insight-assignment="'+assignment+'"]')}).first();await box.locator('summary').click();
 await box.locator('[data-insight-activity="flashcards"]').click();
 const record=p.locator('.student-insight-attempt').filter({hasText:'Score 75'}).first();await record.locator('summary').click();
 const evidence=JSON.parse(await record.locator('.student-insight-evidence').innerText());assert.deepEqual(evidence.state,board);assert.deepEqual(evidence.actions,{correct:3,attempted:4});
}
async function openGame(p){
 await p.evaluate(id=>window.studentApp.navigateTo({view:'unit',unitId:'assignment.'+id}),assignment);
 await p.locator('#activity-menu-view.active .activity-card[data-activity="flashcards"]').click();await p.locator('#prev-card').waitFor();
}
try{
 const t=await login('teacher');await teacherSees(t);console.log('Teacher opened the full original saved evidence while the board was physically shared.');
 const s=await login('student');await openGame(s);await s.waitForFunction(()=>studentApp.activityInstance?.currentIndex===2);
 assert.match(await s.locator('#activity-container .progress').first().innerText(),/3\s*\/\s*4/);
 await s.locator('#prev-card').click();await s.waitForFunction(()=>studentApp.activityInstance?.currentIndex===1);
 for(let i=0;i<100&&physical().current.currentIndex!==1;i++)await s.waitForTimeout(150);
 const changed=physical();assert.equal(changed.current.currentIndex,1);assert.notEqual(changed.linked,true);assert.deepEqual(changed.inlineBoard,board);
 await s.context().close();const fresh=await login('student');await openGame(fresh);await fresh.waitForFunction(()=>studentApp.activityInstance?.currentIndex===1);
 assert.match(await fresh.locator('#activity-container .progress').first().innerText(),/2\s*\/\s*4/);
 await teacherSees(t);console.log(JSON.stringify({physicallySharedBefore:true,teacherSawOriginalBefore:true,resumedCard:3,clickedPrevious:true,newBrowserResumedCard:2,originalAttemptPreserved:true,teacherReopenedExactOriginalAfter:true,originalScore:75}));
} catch(e){
 for(const ctx of browser.contexts())for(const p of ctx.pages())console.error('Local page',new URL(p.url()).pathname,(await p.locator('body').innerText()).slice(-1300));
 throw e;
} finally {await browser.close();server?.kill();}
