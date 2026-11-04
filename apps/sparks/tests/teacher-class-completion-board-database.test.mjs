import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {buildStudentInsight} from '../js/teacherStudentInsightModel.js';
const db=process.env.SPARKS_SCHOOL_TEST_DATABASE,container=process.env.SPARKS_SCHOOL_TEST_CONTAINER;
const enabled=Boolean(db&&container&&/^student_insight_rehearsal_[a-f0-9]+$/.test(db)&&/^supabase_db_[a-zA-Z0-9_-]+$/.test(container));
const sql=query=>execFileSync('docker',['exec','-i',container,'psql','-U','postgres','-X','-qAt','-v','ON_ERROR_STOP=1','-d',db],{input:query,encoding:'utf8',stdio:['pipe','pipe','pipe']}).trim();
const as=(actor,query)=>sql(`begin;set local role authenticated;set local request.jwt.claim.sub='${actor}';${query};rollback;`);
test('class board pages both dimensions and preserves canonical vocabulary/reading facts and teacher scope',{skip:!enabled},()=>{
 const [teacher,coTeacher,outsider,student,untouched,school,otherSchool,subject,classId]=Array.from({length:9},randomUUID);
 for(const id of [teacher,coTeacher,outsider,student,untouched]) {
  const ticket=randomUUID(),email=`${id}@board-test.invalid`;
  sql(`select public.issue_auth_user_provisioning_ticket('${email}','${ticket}');insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data) values('${id}','${email}',now(),'{"provisioning_token":"${ticket}"}');`);
 }
 sql(`insert into public.schools(id,name) values('${school}','Board school'),('${otherSchool}','Other board school');
 insert into public.school_memberships(school_id,user_id) values('${school}','${teacher}'),('${school}','${coTeacher}'),('${otherSchool}','${outsider}'),('${school}','${student}'),('${school}','${untouched}');
 insert into public.school_member_roles(school_id,user_id,role) values('${school}','${teacher}','teacher'),('${school}','${coTeacher}','teacher'),('${otherSchool}','${outsider}','teacher'),('${school}','${student}','student'),('${school}','${untouched}','student');
 insert into public.school_academic_years(school_id,year,label) values('${school}',2026,'2026');
 insert into public.teacher_subjects(id,owner_id,school_id,name) values('${subject}','${teacher}','${school}','Technology');
 insert into public.teaching_classes(id,owner_id,school_id,subject_id,name,school_year) values('${classId}','${teacher}','${school}','${subject}','Board class',2026);
 insert into public.class_teachers(class_id,teacher_id,school_id) values('${classId}','${coTeacher}','${school}') on conflict do nothing;
 insert into public.class_memberships(class_id,student_id) values('${classId}','${student}'),('${classId}','${untouched}');
 insert into public.subjects(slug,name) values('technology','Technology') on conflict do nothing;`);
 const vocab=`board-${randomUUID()}`,spark=`board-${randomUUID()}`;
 sql(`insert into public.vocabularies(id,name,owner_id,school_id,teacher_subject_id,words,grades) values('${vocab}','Board vocabulary','${teacher}','${school}','${subject}','[{"word":"cell","definition":"hidden words"}]','{6}');
 insert into public.weekly_sparks(id,title,owner_id,school_id,teacher_subject_id,spark_text) values('${spark}','Board reading','${teacher}','${school}','${subject}','Private reading content');`);
 const add=(title,content,{kind='vocabulary',release="now()-interval '2 days'",withdrawn=false,close='null'}={})=>{
  const version=randomUUID(),id=randomUUID();
  sql(`insert into private.class_material_versions(id,owner_id,school_id,vocabulary_id,spark_id,student_content,assessment_key)
   values('${version}','${teacher}','${school}',${kind==='vocabulary'?`'${vocab}'`:'null'},${kind==='spark'?`'${spark}'`:'null'},'${JSON.stringify(content)}','{}');
   insert into public.class_assignments(id,owner_id,school_id,class_id,version_id,title,kind,release_at,close_at,withdrawn,publication_key)
   values('${id}','${teacher}','${school}','${classId}','${version}','${title}','${kind}',${release},${close},${withdrawn},gen_random_uuid());`);
  return id;
 };
 const vocabulary=add('Vocabulary 100% literal',{words:[{word:'hidden'}],activitySettings:{requiredActivities:['quiz','matching']}});
 const unknown=add('Unknown requirements',{});
 const zero=add('No requirements',{activitySettings:{requiredActivities:[]}});
 const reading=add('Required reading',{checkMode:'required',sparkText:'private content'},{kind:'spark'});
 add('Optional reading',{checkMode:'optional'},{kind:'spark'});add('Reading only',{checkMode:'reading_only'},{kind:'spark'});
 add('Missing reading mode',{}, {kind:'spark'});
 add('Scheduled vocabulary',{activitySettings:{requiredActivities:['quiz']}},{release:"now()+interval '1 day'"});
 add('Withdrawn vocabulary',{activitySettings:{requiredActivities:['quiz']}},{withdrawn:true});
 add('Retired vocabulary',{activitySettings:{requiredActivities:['quiz'],retiredWeeklySet:true}});
 const closed=add('Closed vocabulary',{activitySettings:{requiredActivities:['quiz']}},{close:"now()-interval '1 day'"});
 sql(`insert into public.student_unit_progress(user_id,unit_key,assignment_id) values('${student}','assignment:${vocabulary}','${vocabulary}');
 insert into public.student_activity_progress(user_id,unit_key,assignment_id,activity_type,score,verified,is_complete) values
 ('${student}','assignment:${vocabulary}','${vocabulary}','quiz',100,true,false),('${student}','assignment:${vocabulary}','${vocabulary}','matching',0,true,true);
 insert into public.class_assignment_responses(assignment_id,student_id,response,revision,evaluation) values('${reading}','${student}','Private student answer',2,'{"isComplete":true,"needsTeacherReview":true,"correct":1}');
 insert into private.student_assignment_feedback(school_id,assignment_id,student_id,activity_type,note,review_status,response_revision,revision,updated_by)
 values('${school}','${reading}','${student}','','Private teacher note','reviewed',1,1,'${teacher}');`);
 const read=({actor=teacher,schoolId=school,year=2026,kind='all',search='',so=0,sl=100,ao=0,al=10,from='null',to='null'}={})=>JSON.parse(as(actor,
  `select public.teacher_class_completion_board_v1('${schoolId}','${classId}',${year},'${kind}','${search}',${from},${to},${so},${sl},${ao},${al})`));
 let board=read();assert.equal(board.totalStudents,2);assert.equal(board.totalAssignments,11);assert.equal(board.columns.length,10);assert.equal(board.cells.length,20);
 assert.ok(Date.parse(board.asOf));assert.deepEqual(board.students.map(s=>s.enrolled),[true,true]);
 assert.equal(read({actor:coTeacher}).totalStudents,2);
 const tail=read({ao:10});assert.equal(tail.columns.length,1);assert.equal(tail.cells.length,2);
 assert.equal(new Set([...board.columns,...tail.columns].map(c=>c.id)).size,11);
 assert.equal(new Set([...read({sl:1}).students,...read({so:1,sl:1}).students].map(s=>s.studentId)).size,2);
 assert.equal(read({so:2}).students.length,0);assert.equal(read({ao:11}).cells.length,0);
 assert.equal(read({kind:'spark'}).totalAssignments,4);assert.equal(read({kind:'vocabulary'}).totalAssignments,7);
 assert.equal(read({search:'100%'}).totalAssignments,1);assert.equal(read({search:'100_'}).totalAssignments,0);
 assert.equal(read({from:"now()-interval '1 day'",to:"now()+interval '2 days'"}).totalAssignments,1);
 const all={...board,columns:[...board.columns,...tail.columns],cells:[...board.cells,...tail.cells]};
 const work=(id,who=student)=>{const column=all.columns.find(c=>c.id===id),cell=all.cells.find(c=>c.assignmentId===id&&c.studentId===who);return buildStudentInsight({assignments:[{...column,...cell,enrolled:true}]},Date.parse(board.asOf));};
 for (const who of [student,untouched]) {
  const canonical=JSON.parse(as(teacher,`select public.teacher_student_insight_v1('${school}','${who}',2026)`));
  for (const column of all.columns) {
   const assignment=canonical.assignments.find(item=>item.id===column.id);
   assert.ok(assignment,`Canonical student report includes ${column.title}`);
   const expected=buildStudentInsight({assignments:[assignment]},Date.parse(board.asOf));
   const actual=work(column.id,who);
   assert.deepEqual(actual.summary,expected.summary,`Board and student report agree for ${column.title}`);
   if (column.kind==='spark') assert.equal(actual.work[0].readingStatus,expected.work[0].readingStatus);
  }
 }
 assert.equal(work(vocabulary).summary.completed,1);assert.equal(work(vocabulary).summary.required,2);assert.equal(work(vocabulary,untouched).summary.notStarted,2);
 assert.equal(work(unknown).summary.unknown,1);assert.equal(work(zero).summary.required,0);assert.equal(work(closed).work[0].current,true);
 assert.equal(work(reading).work[0].readingStatus,'Needs review');
 assert.doesNotMatch(JSON.stringify(all),/Private student answer|Private teacher note|private content|hidden words/);
 assert.equal(all.columns.filter(c=>!c.current).length,3);assert.equal(all.columns.find(c=>c.id===closed).lifecycle,'Closed');
 sql(`update private.student_assignment_feedback set response_revision=2 where assignment_id='${reading}';`);
 const accepted=read({search:'Required reading'}),cell=accepted.cells.find(c=>c.studentId===student);
 assert.equal(buildStudentInsight({assignments:[{...accepted.columns[0],...cell,enrolled:true}]}).summary.completed,1);
 for(const actor of [outsider,student,untouched]) assert.throws(()=>read({actor}),/not available/);
 assert.throws(()=>read({schoolId:otherSchool}),/not available/);assert.throws(()=>read({year:2025}),/not available/);
 for(const options of [{sl:101},{al:11},{so:-1},{ao:-1},{kind:'invalid'},{from:'now()',to:'now()'}]) assert.throws(()=>read(options),/Invalid class completion page/);
 assert.throws(()=>sql(`begin;set local role anon;select public.teacher_class_completion_board_v1('${school}','${classId}',2026);rollback;`),/permission denied/);
 sql(`update public.class_teachers set active=false,removed_at=now() where class_id='${classId}' and teacher_id='${coTeacher}';`);
 assert.throws(()=>read({actor:coTeacher}),/not available/);
 sql(`update public.class_memberships set active=false,removed_at=now() where class_id='${classId}' and student_id='${untouched}';`);
 assert.equal(read().totalStudents,1);
 sql(`do $$ declare id uuid; ticket uuid; email text; begin for n in 1..99 loop
 id:=gen_random_uuid();ticket:=gen_random_uuid();email:=id::text||'@board-scale.invalid';
 perform public.issue_auth_user_provisioning_ticket(email,ticket);
 insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data) values(id,email,now(),jsonb_build_object('provisioning_token',ticket));
 insert into public.school_memberships(school_id,user_id) values('${school}',id);
 insert into public.school_member_roles(school_id,user_id,role) values('${school}',id,'student');
 insert into public.class_memberships(class_id,student_id) values('${classId}',id);
 end loop;end $$;
 insert into public.class_assignments(owner_id,school_id,class_id,version_id,title,kind,release_at,publication_key)
 select '${teacher}','${school}','${classId}',version_id,'Scale vocabulary '||n,'vocabulary',now()-interval '3 days',gen_random_uuid()
 from public.class_assignments cross join generate_series(1,232) n where id='${vocabulary}';`);
 const begin=performance.now(),large=read(),elapsed=performance.now()-begin;
 assert.equal(large.totalStudents,100);assert.equal(large.totalAssignments,243);assert.equal(large.cells.length,1000);
 assert.equal(new Set(large.cells.map(cell=>cell.studentId+':'+cell.assignmentId)).size,1000);
 const plan=JSON.parse(as(teacher,`explain(analyze,buffers,format json) select public.teacher_class_completion_board_v1('${school}','${classId}',2026,'all','',null,null,0,100,0,10)`))[0];
 console.log(`Class board benchmark: ${large.totalStudents} students × ${large.totalAssignments} assignments, bounded ${large.cells.length} cells, ${Math.round(elapsed)} ms with Docker/psql overhead; RPC EXPLAIN ${plan['Execution Time']} ms, ${plan.Plan['Shared Hit Blocks']} shared hits.`);
 sql(`update public.teaching_classes set archived=true where id='${classId}';`);
 assert.ok(read().columns.every(column=>column.current===false));
 assert.equal(sql("select not prosecdef from pg_proc where oid='public.teacher_class_completion_board_v1(uuid,uuid,integer,text,text,timestamptz,timestamptz,integer,integer,integer,integer)'::regprocedure"),'t');
});
