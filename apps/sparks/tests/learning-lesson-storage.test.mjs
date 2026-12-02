import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {createLearningPostgres} from './helpers/learningPostgres.mjs';
import {canonical,bytes,sha256} from '../js/learningResults/contract.js';

const migrations = new URL('../supabase/migrations/',import.meta.url);
const migration = '20261202123115_share_learning_lesson_snapshots.sql';
const id = () => crypto.randomUUID();

test('one class shares its frozen lesson while old and new preparations retain exact owner-specific packages',async t=>{
 const {db}=await createLearningPostgres({beforeMigration:migration});
 try {
  const catalog=await readFile(new URL('20260916180000_weekly_vocabulary_pools.sql',migrations),'utf8');
  const lesson=JSON.parse(catalog.split('$catalog$')[1]).find(entry=>entry.id==='grade6_t3_2026_w02_weekly_v1');
  const school=id(),teacher=id(),subject=id(),group=id(),version=id(),assignment=id();
  const snapshot={kind:'vocabulary',name:lesson.name,description:lesson.description,words:lesson.words,grades:lesson.grades,activitySettings:lesson.activitySettings};
  await db.exec(`create temp table cohort as select n,md5('student/'||n)::uuid as owner,md5('old/'||n)::uuid as old_op,md5('new/'||n)::uuid as new_op from generate_series(1,30)n;
   alter table auth.users disable trigger user;
   insert into auth.users(id) select owner from cohort union all select '${teacher}'::uuid;
   alter table auth.users enable trigger user;
   insert into public.schools(id,name) values('${school}','Storage fixture');
   insert into public.profiles(user_id,email) select id,id::text||'@example.invalid' from auth.users;
   insert into public.school_memberships(school_id,user_id,grade) select '${school}',owner,'6' from cohort;
   insert into public.school_memberships(school_id,user_id) values('${school}','${teacher}');
   insert into public.school_member_roles(school_id,user_id,role) select '${school}',owner,'student' from cohort;
   insert into public.school_member_roles(school_id,user_id,role) values('${school}','${teacher}','teacher');
   select set_config('request.jwt.claim.sub','${teacher}',false);
   insert into public.teacher_subjects(id,school_id,owner_id,name) values('${subject}','${school}','${teacher}','Computing');
   insert into public.school_academic_years(school_id,year,label) values('${school}',2026,'2026');
   insert into public.teaching_classes(id,owner_id,subject_id,name,school_year,school_id) values('${group}','${teacher}','${subject}','Storage fixture',2026,'${school}');
   insert into public.class_teachers(class_id,school_id,teacher_id) values('${group}','${school}','${teacher}') on conflict do nothing;
   insert into public.class_memberships(class_id,student_id) select '${group}',owner from cohort;`);
  await db.query("insert into public.vocabularies(id,school_id,teacher_subject_id,grades,words) values('snapshot-fixture',$1,$2,array['6'],$3)",[school,subject,JSON.stringify(lesson.words)]);
  await db.query("insert into private.class_material_versions(id,school_id,owner_id,vocabulary_id,student_content) values($1,$2,$3,'snapshot-fixture',$4)",[version,school,teacher,snapshot]);
  await db.query("insert into public.class_assignments(id,school_id,owner_id,class_id,version_id,title,kind,release_at,publication_key) values($1,$2,$3,$4,$5,'Cells and charts','vocabulary','2020-01-01',$6)",[assignment,school,teacher,group,version,id()]);
  const source={kind:'assignment',id:assignment}, activity='flashcards';
  const scope=(await db.query('select private.learning_source_v1($1,6,true) as source',[source])).rows[0].source;
  const settings={contractVersion:'learning-results-v1',source,grade:6,activity,sourceDigest:scope.sourceDigest,expectedRevision:0,sharedTargetMilliseconds:48000,appearances:5,enabled:true};
  const task=(await db.query('select private.learning_publish_v1($1,$2,$3) as value',[teacher,id(),canonical(settings)])).rows[0].value;
  await db.query(`insert into private.learning_result_target_overrides(user_id,assignment_id,context_key,activity_type,target,actor_id,revision)
   select owner,$1::uuid,'assignment:'||($1::uuid)::text,$2,70+n%15,$3,1 from cohort where n%2=0`,[assignment,activity,teacher]);
  const request=canonical({contractVersion:'learning-results-v1',source,grade:6,activity,expectedTaskId:task.taskId});
  const owners=(await db.query('select * from cohort order by n')).rows;
  const prepare=async(owner,op)=>{
   await db.query("select set_config('request.jwt.claim.sub',$1,false)",[owner]);
   return (await db.query('select public.prepare_student_learning_task_owned_v1($1,$2,$3) as result',[owner,op,request])).rows[0].result;
  };
  const responses={before:[],after:[]};
  for(const [phase,op] of [['before','old_op'],['after','new_op']]){
   if(phase==='after'){
    await db.exec(await readFile(new URL(migration,migrations),'utf8'));
    // A digest identifies a candidate only. Even a colliding row cannot
    // substitute other content or prevent this owner's preparation.
    await db.exec('begin');
    try{
     await db.query(`insert into private.learning_lesson_snapshots(key,content)
      values(sha256(uuid_send($1::uuid)||decode($2,'hex')),'{"task":{},"source":{"title":"Different source"}}')`,[task.taskId,scope.sourceDigest]);
     const operation=id(),fallback=await prepare(owners[0].owner,operation);
     assert.deepEqual(fallback.content,responses.before[0].content);
     assert.deepEqual((await db.query("select lesson_key,response->>'_receiptFormat' as format from private.learning_result_receipts where operation_id=$1",[operation])).rows[0],{lesson_key:null,format:'prepare-content-v1'});
    } finally { await db.exec('rollback'); }
   }
   for(const student of owners){
    const response=await prepare(student.owner,student[op]);
    assert.equal(response.status,'prepared');
    assert.equal(response.passingTarget,student.n%2===0?70+student.n%15:80);
    assert.equal(response.ownerUserId,student.owner);
    assert.equal(await sha256(bytes(response.content)),response.manifestHash);
    responses[phase].push(response);
   }
   // Copy the actual RPC writes into fresh relations with their real row and
   // index definitions. This isolates quota-relevant page allocation per cohort.
   await db.exec(`create temp table ${phase}_receipts (like private.learning_result_receipts including all);
    insert into ${phase}_receipts select r.* from private.learning_result_receipts r join cohort c on c.${op}=r.operation_id order by c.n;
    create temp table ${phase}_preparations (like private.learning_result_preparations including all);
    insert into ${phase}_preparations select p.* from private.learning_result_preparations p join cohort c on c.${op}=p.receipt_operation_id order by c.n`);
  }
  const rows=async(sql,params)=>(await db.query(sql,params)).rows;
  const size=async(table)=>Number((await rows('select pg_total_relation_size($1::regclass) bytes',[table]))[0].bytes);
  await db.exec('create temp table lesson_allocation (like private.learning_lesson_snapshots including all);insert into lesson_allocation select * from private.learning_lesson_snapshots');
  const original=await size('before_receipts'), compact=await size('after_receipts'), shared=await size('lesson_allocation');
  const oldPreparations=await size('before_preparations'), newPreparations=await size('after_preparations');
  t.diagnostic(`30 owners, five-word Cells and charts lesson. Receipts ${original} -> ${compact}; shared table ${shared}; preparations ${oldPreparations} -> ${newPreparations}; combined ${original+oldPreparations} -> ${compact+shared+newPreparations} bytes, including TOAST and indexes.`);
  assert.ok(compact+shared+newPreparations<original+oldPreparations);
  await db.exec(`create temp table singleton_before (like before_receipts including all);
   insert into singleton_before select * from before_receipts limit 1;
   create temp table singleton_after (like after_receipts including all);
   insert into singleton_after select * from after_receipts limit 1`);
  t.diagnostic(`With only one preparation in a fresh database, receipt and lesson allocation is ${await size('singleton_before')} -> ${await size('singleton_after')+shared} bytes. The class calculation above includes this initial overhead.`);
  const [frozen]=await rows('select content,key from private.learning_lesson_snapshots');
  assert.deepEqual(frozen.content,{source:snapshot,task:task.task});
  assert.equal((await rows('select count(*)::int n from private.learning_lesson_snapshots'))[0].n,1);
  assert.equal((await rows("select count(*)::int n from after_receipts where lesson_key is not null and not (response->'content' ?| array['source','task'])"))[0].n,30);
  assert.equal((await rows("select has_table_privilege('authenticated','private.learning_lesson_snapshots','select,insert,update,delete') granted"))[0].granted,false);
  await assert.rejects(db.query(`insert into private.learning_result_receipts(user_id,operation_id,kind,request_hash,accepted_revision,response)
   select user_id,gen_random_uuid(),kind,request_hash,accepted_revision,response from after_receipts limit 1`),/learning_prepare_lesson_format/);
  await assert.rejects(db.query(`insert into private.learning_result_receipts(user_id,operation_id,kind,request_hash,accepted_revision,response,lesson_key)
   select user_id,gen_random_uuid(),'writing',request_hash,accepted_revision,response,lesson_key from after_receipts limit 1`),/learning_prepare_lesson_format/);
  await assert.rejects(db.query('update private.learning_lesson_snapshots set content=content'),/IMMUTABLE_LEARNING_RECORD/);
  for(const [i,student] of owners.entries()){
   assert.deepEqual(responses.before[i].content,responses.after[i].content);
   assert.deepEqual(await prepare(student.owner,student.old_op),responses.before[i]);
   assert.deepEqual(await prepare(student.owner,student.new_op),responses.after[i]);
  }
  // Two real reading preparations share the lesson despite different saved
  // writing. Both the first response and a lost-acknowledgement retry remain private.
  const readingSource={kind:'spark',id:'shared-reading-fixture'};
  const questions=[
   {id:'device',type:'multiple_choice',prompt:'Which device accepts typed input?',options:['Keyboard','Display','Speaker'],correctOption:0},
   {id:'output',type:'multiple_choice',prompt:'Which part displays the result?',options:['Processor','Monitor','Keyboard'],correctOption:1},
   {id:'written',type:'short_text',prompt:'Explain the path from input to output.'}
  ];
  await db.query("select set_config('request.jwt.claim.sub',$1,false)",[teacher]);
  await db.query("insert into public.weekly_sparks(id,school_id,teacher_subject_id,title,spark_text,target_grades,status,scheduled_date,check_mode,questions) values($1,$2,$3,'Parts work together','A keyboard accepts the input. A monitor displays the output.',array['6'],'scheduled','2020-01-01','required',$4)",[readingSource.id,school,subject,JSON.stringify(questions)]);
  const readingScope=(await rows('select private.learning_source_v1($1,6,true) as source',[readingSource]))[0].source;
  const readingSettings={...settings,activity:'reading-check',source:readingSource,sourceDigest:readingScope.sourceDigest};
  const readingTask=(await rows('select private.learning_publish_v1($1,$2,$3) as result',[teacher,id(),canonical(readingSettings)]))[0].result;
  const readingRequest=canonical({contractVersion:'learning-results-v1',source:readingSource,grade:6,activity:'reading-check',expectedTaskId:readingTask.taskId});
  const readingKeys=[];
  for(const student of owners.slice(2,4)){
   const writing={written:'This is the earlier explanation of synthetic writer '+student.n+'.'};
   await db.query('insert into public.student_spark_responses(user_id,spark_id,answers) values($1,$2,$3)',[student.owner,readingSource.id,writing]);
   await db.query("select set_config('request.jwt.claim.sub',$1,false)",[student.owner]);
   const op=id(),read=async()=>(await rows('select public.prepare_student_learning_task_owned_v1($1,$2,$3) as result',[student.owner,op,readingRequest]))[0].result;
   const prepared=await read();
   assert.deepEqual(prepared.writing.responses,writing);
   assert.deepEqual(await read(),prepared);
   const [stored]=await rows("select encode(r.lesson_key,'hex') as key,r.response#>'{content,writing,responses}' as writing,s.content from private.learning_result_receipts r join private.learning_lesson_snapshots s on s.key=r.lesson_key where r.user_id=$1 and r.operation_id=$2",[student.owner,op]);
   assert.deepEqual(stored.writing,writing);
   assert.deepEqual(stored.content,{source:readingScope.content,task:readingTask.task});
   readingKeys.push(stored.key);
  }
  assert.equal(readingKeys[0],readingKeys[1]);
  // The source, assignment and task can go away in their original order;
  // each receipt still replays even after its preparation has cascaded away.
  await db.query('delete from public.class_assignments where id=$1',[assignment]);
  await db.query('delete from private.class_material_versions where id=$1',[version]);
  await db.query("delete from public.vocabularies where id='snapshot-fixture'");
  await db.query('delete from private.learning_results_settings where published_task_id=$1',[task.taskId]);
  await db.query('delete from private.learning_result_tasks where id=$1',[task.taskId]);
  for(const [i,student] of owners.entries()){
   assert.deepEqual(await prepare(student.owner,student.old_op),responses.before[i]);
   assert.deepEqual(await prepare(student.owner,student.new_op),responses.after[i]);
  }
  // The pre-existing school membership restricts Auth deletion. Remove that
  // synthetic enrollment first so the normal account cascade can run.
  await db.query('delete from public.class_memberships where student_id=$1',[owners[0].owner]);
  await db.query('delete from public.school_member_roles where user_id=$1',[owners[0].owner]);
  await db.query('delete from public.school_memberships where user_id=$1',[owners[0].owner]);
  await db.query('delete from auth.users where id=$1',[owners[0].owner]);
  assert.deepEqual(await prepare(owners[1].owner,owners[1].new_op),responses.after[1]);
  await db.exec('begin');
  try {
   await db.exec('truncate private.learning_result_receipts cascade');
   assert.equal((await rows('select count(*)::int n from private.learning_lesson_snapshots'))[0].n,0);
  } finally { await db.exec('rollback'); }
  await db.query('delete from private.learning_result_preparations where spark_id=$1',[readingSource.id]);
  await db.exec('delete from private.learning_result_receipts where lesson_key is not null');
  assert.equal((await rows('select count(*)::int n from private.learning_lesson_snapshots'))[0].n,0);
 } finally { await db.close(); }
});
