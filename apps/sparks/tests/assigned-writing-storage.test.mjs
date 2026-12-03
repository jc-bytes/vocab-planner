import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { canonical } from '../js/learningResults/contract.js';
import { createLearningPostgres } from './helpers/learningPostgres.mjs';

const schema = '20261203045608_share_assigned_writing_bodies.sql';
const backfill = '20261203045920_compact_existing_assigned_writing.sql';
const migrations = new URL('../supabase/migrations/', import.meta.url);
const id = () => crypto.randomUUID();

test('old and new assigned answers retain their exact grading rows, access and maintenance contracts', async t => {
    const { db } = await createLearningPostgres({ beforeMigration: schema });
    t.after(() => db.close());
    const [school, teacher, student, peer, otherTeacher, subject, classroom] = Array.from({ length: 7 }, id);
    const questions = [
        { id: 'material', type: 'multiple_choice', prompt: 'Which material conducts?', options: ['Copper', 'Glass'], correctOption: 0 },
        { id: 'reason', type: 'short_text', prompt: 'Give the evidence from your experiment.' }
    ];
    const actors = [teacher, student, peer, otherTeacher];
    const one = async (sql, params = []) => (await db.query(sql, params)).rows[0]?.value;
    const act = async owner => {
        await db.exec('set role authenticated');
        await db.query("select set_config('request.jwt.claim.sub',$1,false)", [owner]);
    };
    const get = assignment => one('select to_jsonb(r) value from public.class_assignment_responses r where assignment_id=$1 and student_id=$2', [assignment, student]);
    const storage = assignment => one('select representation value from private.class_response_records where assignment_id=$1 and student_id=$2', [assignment, student]);
    const check = (assignment, answers, revision) => one('select public.check_class_spark_owned_v1($1,$2,$3,$4) value', [student,assignment,answers,revision]);
    const apply = async name => db.exec(await readFile(new URL(name,migrations),'utf8'));

    await db.exec(`grant usage on schema auth to authenticated;
        alter table auth.users disable trigger user;
        insert into auth.users(id) values ${actors.map(owner => `('${owner}')`).join(',')};
        alter table auth.users enable trigger user;
        insert into public.profiles(user_id,email) select id,id::text||'@example.invalid' from auth.users;
        insert into public.schools(id,name) values('${school}','Writing fixture');
        insert into public.school_memberships(school_id,user_id,grade) values
          ('${school}','${teacher}',null),('${school}','${student}','7'),('${school}','${peer}','7'),('${school}','${otherTeacher}',null);
        insert into public.school_member_roles(school_id,user_id,role) values
          ('${school}','${teacher}','teacher'),('${school}','${student}','student'),('${school}','${peer}','student'),('${school}','${otherTeacher}','teacher');
        insert into public.school_academic_years(school_id,year,label) values('${school}',2026,'2026');
        insert into public.teacher_subjects(id,owner_id,school_id,name) values('${subject}','${teacher}','${school}','Science');
        insert into public.teaching_classes(id,owner_id,school_id,subject_id,name,school_year)
            values('${classroom}','${teacher}','${school}','${subject}','Class',2026);
        insert into public.class_memberships(class_id,student_id) values('${classroom}','${student}'),('${classroom}','${peer}');`);
    await db.query("insert into public.weekly_sparks(id,school_id,teacher_subject_id,target_grades,status,scheduled_date,check_mode,questions) values('conductor',$1,$2,array['7'],'scheduled','2020-01-01','required',$3)",[school,subject,JSON.stringify(questions)]);
    const [material, structured, raw, unusual, staged] = Array.from({length: 5}, id);
    await db.query("insert into private.class_material_versions(id,school_id,owner_id,spark_id,student_content,assessment_key) values($1,$2,$3,'conductor',$4,$5)",[material,school,teacher,{kind:'spark',title:'Conductivity',sparkText:'Compare copper with glass.',checkMode:'required',questions},{questions}]);
    for (const assignment of [structured,raw,unusual,staged]) {
        await db.query("insert into public.class_assignments(id,school_id,owner_id,class_id,version_id,title,kind,release_at,publication_key) values($1,$2,$3,$4,$5,'Conductors','spark','2020-01-01',$6)",[assignment,school,teacher,classroom,material,id()]);
    }

    await act(student);
    const answers = {material: 0, reason: 'Our copper sample conducted.\n' + 'We repeated the observation at 25°C. '.repeat(18).trim()};
    const original = await check(structured,answers,0);
    const rawOriginal = await one('select public.save_class_response_owned_v1($1,$2,$3,0) value',[student,raw,'A plain-text submission has exactly one field.']);
    await db.exec('reset role');
    await db.query('insert into public.class_assignment_responses(assignment_id,student_id,response,answers,evaluation) values($1,$2,$3,$4,$5)',[unusual,student,'Historical custom format',answers,original.evaluation]);
    const unusualOriginal = await get(unusual);

    // A legacy timed client has written its short answer but has not sent a score.
    const source = {kind:'assignment',id:staged};
    await db.query("select set_config('request.jwt.claim.sub',$1,false)",[teacher]);
    const scope = await one('select private.learning_source_v1($1,7,true) value',[source]);
    const request = async (name, owner, payload, operation=id()) => one(`select public.${name}($1,$2,$3) value`,[owner,operation,canonical({contractVersion:'learning-results-v1',...payload})]);
    const activity = {source,grade:7,activity:'reading-check'};
    await act(teacher);
    const task = await request('save_teacher_learning_settings_owned_v1',teacher,{...activity,sourceDigest:scope.sourceDigest,expectedRevision:0,sharedTargetMilliseconds:60000,enabled:true});
    await act(student);
    const prepared = await request('prepare_student_learning_task_owned_v1',student,{...activity,expectedTaskId:task.taskId});
    const op=id(), revision=id(), short={reason:'Copper completed our circuit.'};
    await request('save_student_learning_writing_owned_v1',student,{preparationId:prepared.preparationId,writingRevisionId:revision,expectedWritingRevisionId:null,expectedLegacyRevision:0,responses:short},op);
    const stagedOriginal = await get(staged);
    const replayId=id(), retake=()=>request('prepare_student_learning_task_owned_v1',student,{...activity,expectedTaskId:task.taskId},replayId);
    const retakeOriginal=await retake();

    await db.exec('reset role');
    await apply(schema);
    assert.equal(await one(`select count(*)::integer value from pg_publication_tables
        where tablename in ('class_response_records','prepare_writing_references','prepared_answer_archives')`),0);
    for (const [assignment,previous] of [[structured,original],[raw,rawOriginal],[unusual,unusualOriginal],[staged,stagedOriginal]]) {
        assert.deepEqual(await get(assignment),previous);
    }
    await apply(backfill);
    await apply(backfill);
    assert.deepEqual(await get(structured),original);
    assert.deepEqual(await get(raw),rawOriginal);
    assert.deepEqual(await get(unusual),unusualOriginal);
    assert.deepEqual(await get(staged),stagedOriginal);
    assert.deepEqual(await Promise.all([structured,raw,unusual,staged].map(storage)),[1,0,0,2]);
    assert.equal(await one('select response is null value from private.class_response_records where assignment_id=$1',[structured]),true);
    assert.deepEqual(await one('select jsonb_build_array(responses,receipt_operation_id) value from private.learning_result_writing_revisions where id=$1',[revision]),[{},op]);
    assert.equal(await one("select response#>'{content,writing,responses}' is null value from private.learning_result_receipts where operation_id=$1",[replayId]),true);
    await act(student);
    assert.deepEqual(await retake(),retakeOriginal);
    assert.deepEqual(await check(structured,answers,0),original);
    const correction={...answers,reason:'The second sample confirmed that temperature changed our measurements.'};
    const corrected=await check(structured,correction,1);
    assert.equal(corrected.revision,2);
    assert.deepEqual(corrected.answers,correction);
    await assert.rejects(check(structured,answers,1),/changed/);
    await act(teacher);
    assert.deepEqual(await get(structured),corrected);
    for (const other of [peer,otherTeacher]) {
        await act(other);
        assert.equal(await get(structured),undefined);
        assert.equal(await one('select count(*)::int value from private.class_response_display_v1($1,$2)',[staged,student]),0);
        await assert.rejects(db.query('update public.class_assignment_responses set revision=3 where assignment_id=$1',[structured]),/permission denied/);
    }

    await db.exec('set role service_role');
    await db.query('update public.class_assignment_responses set revision=3 where assignment_id=$1',[structured]);
    assert.equal(await storage(structured),1);
    assert.deepEqual((await get(structured)).answers,correction);
    await db.query("update public.class_assignment_responses set response='A direct maintenance correction.' where assignment_id=$1",[structured]);
    assert.equal(await storage(structured),0);
    assert.equal((await get(structured)).answers,null);
    assert.equal((await get(structured)).evaluation,null);
    await db.query('delete from public.class_assignment_responses where assignment_id=$1',[structured]);
    await db.query("insert into public.class_assignment_responses(assignment_id,student_id,response) values($1,$2,'Restored from a maintenance export.')",[structured,student]);
    assert.equal((await get(structured)).revision,1);
    assert.equal(await storage(structured),0);
});
