import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import { createLearningPostgres } from './helpers/learningPostgres.mjs';
import { bytes, canonical, extendHash, initialHash, rpcArguments, sha256 } from '../js/learningResults/contract.js';
import { makeSchedule } from '../js/learningResults/task.js';

const id = () => crypto.randomUUID();
const contractVersion = 'learning-results-v1';

for (const upgrade of [false,true]) test(upgrade ? 'existing timed grades upgrade losslessly, including unmatched historical rows' : 'versioned timed reading keeps alternate drafts, atomically freezes grading and accepts late text', async t => {
    const dir=new URL('../supabase/migrations/',import.meta.url);
    const scoreMigration=(await readdir(dir)).find(n=>n.endsWith('_link_timed_classroom_scores.sql'));
    assert.ok(scoreMigration);
    const { db } = await createLearningPostgres(upgrade?{beforeMigration:scoreMigration}:{});
    t.after(() => db.close());
    const student=id(), teacher=id(), school=id(), subject=id(), classroom=id(), assignment=id(), material=id();
    const target=id(), primary=id(), second=id(), source={kind:'assignment',id:assignment};
    const one = async (sql, params=[]) => (await db.query(sql,params)).rows[0].v;
    const user = async owner => db.query("select set_config('request.jwt.claim.sub',$1,false)",[owner]);
    const call = (name,owner,body,operation=id()) => one(`select public.${name}($1,$2,$3) v`,[owner,operation,canonical(body)]);
    const questions=[
        {id:'mc',type:'multiple_choice',prompt:'Which material conducts?',options:['Copper','Glass'],correctOption:0},
        {id:'written',type:'short_text',prompt:'Explain your answer.'}
    ];
    await db.exec(`grant usage on schema auth to authenticated;
        alter table auth.users disable trigger user;
        insert into auth.users(id) values('${student}'),('${teacher}');
        alter table auth.users enable trigger user;
        insert into public.profiles(user_id,email) values('${student}','student@example.invalid'),('${teacher}','teacher@example.invalid');
        insert into public.schools(id,name) values('${school}','Reading school');
        insert into public.school_memberships(school_id,user_id,grade) values('${school}','${student}','7'),('${school}','${teacher}',null);
        insert into public.school_member_roles(school_id,user_id,role) values('${school}','${student}','student'),('${school}','${teacher}','teacher');
        insert into public.school_academic_years(school_id,year,label) values('${school}',2026,'2026');
        insert into public.teacher_subjects(id,owner_id,school_id,name) values('${subject}','${teacher}','${school}','Science');
        insert into public.teaching_classes(id,owner_id,school_id,subject_id,name,school_year) values('${classroom}','${teacher}','${school}','${subject}','Class',2026);
        insert into public.class_memberships(class_id,student_id) values('${classroom}','${student}');`);
    await db.query("insert into public.weekly_sparks(id,school_id,teacher_subject_id,target_grades,status,scheduled_date,check_mode,questions) values('conductivity',$1,$2,array['7'],'scheduled','2020-01-01','required',$3)",[school,subject,JSON.stringify(questions)]);
    await db.query("insert into private.class_material_versions(id,school_id,owner_id,spark_id,student_content,assessment_key) values($1,$2,$3,'conductivity',$4,$5)",[material,school,teacher,{kind:'spark',title:'Conductors',sparkText:'Compare copper with glass.',checkMode:'required',questions},{questions}]);
    await db.query("insert into public.class_assignments(id,school_id,owner_id,class_id,version_id,title,kind,release_at,publication_key) values($1,$2,$3,$4,$5,'Conductors','spark','2020-01-01',$6)",[assignment,school,teacher,classroom,material,id()]);
    await user(teacher);
    const sourceInfo=await one('select private.learning_source_v1($1,7,true) v',[source]);
    await db.exec('set role authenticated');
    const settings=await call('save_teacher_learning_settings_owned_v1',teacher,{contractVersion,source,grade:7,activity:'reading-check',expectedRevision:0,sourceDigest:sourceInfo.sourceDigest,sharedTargetMilliseconds:60000,enabled:true});
    await user(student);
    const pkg=await call('prepare_student_learning_task_owned_v1',student,{contractVersion,source,grade:7,activity:'reading-check',expectedTaskId:settings.taskId});
    assert.equal(pkg.readingDraftProtocol,1);
    assert.equal(pkg.content.readingDraftProtocol,undefined);
    const schedule=makeSchedule(pkg.task,1);
    const claimPayload={contractVersion,attemptId:target,preparationId:pkg.preparationId,kind:'ranked_full',seed:1,scheduleDigest:await sha256(bytes(schedule)),startContext:pkg.startContext,predecessorAttemptId:null};
    await call('claim_student_learning_attempt_owned_v1',student,{...claimPayload,readingDraftProtocol:1});
    await assert.rejects(call('claim_student_learning_attempt_owned_v1',student,claimPayload),/ATTEMPT_CONFLICT/);
    const read=()=>one('select public.read_student_learning_reading_draft_owned_v1($1,$2) v',[student,target]);
    assert.equal((await read()).versioned,true);
    const choices={[schedule[0].id]:{optionId:pkg.task.words[0].correctOptionId}};
    const draft=text=>({multipleChoice:choices,writing:{written:text}});
    const first=draft('Copper provided a continuous path in the first experiment.');
    const alternate=draft('The lamp lit when copper connected both ends of the circuit.');
    const edit=(deviceId,deviceVersion,baseRevision,body,recordedMilliseconds)=>({attemptId:target,deviceId,deviceVersion,baseRevision,draft:body,section:'writing',recordedMilliseconds});
    const save=(payload,op)=>call('save_student_learning_reading_draft_owned_v1',student,payload,op);
    const firstOp=id(), firstEdit=edit(primary,1,0,first,500);
    assert.equal((await save(firstEdit,firstOp)).revision,1);
    assert.equal((await save(firstEdit,firstOp)).revision,1);
    await assert.rejects(save({...firstEdit,section:'reading'},firstOp),/OPERATION_CONFLICT/);
    const clockOnly=id(), viewer=id(), sameEdit=edit(viewer,1,0,first,600);
    for (const response of [await save(sameEdit,clockOnly),await save(sameEdit,clockOnly)]) {
        assert.equal(response.status,'stale');
        assert.equal(response.revision,1);
        assert.equal(response.recordedMilliseconds,600);
        assert.deepEqual(response.conflicts,[]);
    }
    const observerTick=await save({...edit(viewer,2,0,draft('An obsolete observation.'),620),navigationOnly:true},id());
    assert.equal(observerTick.status,'stale');
    assert.deepEqual(observerTick.conflicts,[]);
    const differentSection=id();
    const sectionConflict=await save({...edit(viewer,3,0,first,630),section:'multiple-choice'},differentSection);
    assert.equal(sectionConflict.status,'conflict');
    assert.equal(sectionConflict.conflicts[0].section,'multiple-choice');
    const restored=await save({...edit(viewer,4,1,first,630),resolveEditId:differentSection},id());
    assert.equal(restored.revision,2);
    assert.deepEqual(restored.conflicts,[]);
    const branchOp=id(), branchEdit=edit(second,1,0,alternate,700);
    const branch=await save(branchEdit,branchOp);
    assert.equal(branch.status,'conflict');
    assert.equal(branch.recordedMilliseconds,700);
    assert.deepEqual(branch.draft,first);
    assert.deepEqual((await read()).conflicts[0].draft,alternate);
    await user(teacher);
    await assert.rejects(read(),/OWNER_CHANGED/);
    await assert.rejects(one('select public.read_student_learning_reading_draft_owned_v1($1,$2) v',[teacher,target]),/ATTEMPT_UNAVAILABLE/);
    await user(student);
    const resolution=await save({...edit(primary,2,2,alternate,500),resolveEditId:branchOp},id());
    assert.equal(resolution.status,'resolved');
    assert.equal(resolution.recordedMilliseconds,700);
    assert.deepEqual(resolution.conflicts,[]);
    await save(branchEdit,branchOp);
    assert.equal((await save(firstEdit,firstOp)).status,'stale');
    assert.deepEqual((await read()).draft,alternate);

    const writingId=id(), checkpointId=id(), submitId=id(), clock=900, revision=resolution.revision;
    const envelope=(operation,body)=>rpcArguments(operation,{contractVersion,...body},undefined,student);
    const writing=envelope(id(),{preparationId:pkg.preparationId,writingRevisionId:writingId,expectedWritingRevisionId:null,expectedLegacyRevision:0,responses:alternate.writing});
    await assert.rejects(call('save_student_learning_writing_owned_v1',student,JSON.parse(writing.p_payload),writing.p_operation_id),/READING_VERSIONED_ATTEMPT/);
    const events=[
        {attemptId:target,eventId:id(),sequence:1,type:'resume',recordedMilliseconds:0},
        {attemptId:target,eventId:id(),sequence:2,type:'reading-submission',recordedMilliseconds:clock,responses:choices,writingRevisionId:writingId,readingDraftRevision:revision}
    ];
    const baseHash=await initialHash(target,pkg.task.id),throughHash=await extendHash(baseHash,events);
    const recoverableState={phase:'paused',crosswordPhase:'original',recordedMilliseconds:clock,evidenceThroughSequence:2,draft:{},writingRevisionId:writingId};
    const chunk={contractVersion,attemptId:target,expectedRevision:0,localCheckpointRevision:4,baseSequence:0,baseHash,throughSequence:2,throughHash,events,recoverableState};
    const checkpoint=envelope(checkpointId,{...chunk,chunkHash:await sha256(bytes({operationId:checkpointId,payload:chunk}))});
    const finishDeclaration={originalSetSubmitted:true,requiredReviewSubmitted:true};
    const submitBody={attemptId:target,expectedRevision:1,terminalSequence:2,terminalHash:throughHash,stateHash:await sha256(bytes(recoverableState)),writingRevisionId:writingId,finishDeclaration};
    const finishBody={contractVersion,attemptId:target,draftRevision:revision,writing,checkpoint,submit:envelope(submitId,submitBody)};
    const finish=payload=>call('finish_student_learning_reading_owned_v1',student,payload,submitId);
    await assert.rejects(call('save_student_learning_checkpoint_owned_v1',student,JSON.parse(checkpoint.p_payload),checkpointId),/READING_VERSIONED_ATTEMPT/);
    await assert.rejects(finish({...finishBody,draftRevision:revision-1}),/READING_DRAFT_CONFLICT/);
    await assert.rejects(finish({...finishBody,submit:envelope(submitId,{...submitBody,terminalHash:baseHash})}),/ATTEMPT_CONFLICT/);
    assert.equal(await one('select count(*)::integer v from public.class_assignment_responses where assignment_id=$1',[assignment]),0);
    const graded=await finish(finishBody);
    assert.equal(graded.submit.status,'confirmed');
    assert.equal(graded.submit.result.recordedMilliseconds,clock);
    assert.deepEqual(await finish(finishBody),graded);
    const fresh=await read();
    assert.equal(fresh.status,'finished');
    assert.deepEqual(fresh.draft,alternate);
    assert.equal(fresh.recordedMilliseconds,clock);
    const offline=draft('A late offline observation from the other device.');
    const late=await save(edit(second,2,1,offline,1500),id());
    assert.deepEqual(late.draft,alternate);
    assert.equal(late.recordedMilliseconds,clock);
    assert.deepEqual(late.conflicts.map(c=>c.draft),[offline]);
    const offlineChoice=draft('A third device picked this revision while it was offline.');
    const lateChoice=await save({...edit(id(),1,1,offlineChoice,2000),resolveEditId:branchOp},id());
    assert.deepEqual(lateChoice.draft,alternate);
    assert.equal(lateChoice.recordedMilliseconds,clock);
    assert.ok(lateChoice.conflicts.some(c=>c.draft.writing.written===offlineChoice.writing.written));
    await user(teacher);
    assert.equal(await one("select answers->>'written' v from public.class_assignment_responses where assignment_id=$1",[assignment]),alternate.writing.written);
    await user(student);
    const legacy=id();
    await call('claim_student_learning_attempt_owned_v1',student,{...claimPayload,attemptId:legacy});
    const legacyRecovery=await one('select public.get_student_learning_result_owned_v1($1,$2) v',[student,JSON.stringify({mode:'recovery',attemptId:legacy})]);
    assert.equal(legacyRecovery.recovery.readingDraftProtocol,undefined);
    await assert.rejects(save({...edit(id(),1,0,first,0),attemptId:legacy},id()),/READING_LEGACY_ATTEMPT/);
    await db.exec('reset role');
    assert.equal(await one("select count(*)::integer v from private.learning_result_evidence where attempt_id=$1",[target]),2);
    assert.equal(await one("select count(*)::integer v from private.learning_result_receipts where kind='checkpoint' and user_id=$1",[student]),1);
    assert.equal(await one("select draft is null v from private.learning_reading_drafts where attempt_id=$1",[target]),true);
    assert.equal(await one("select has_table_privilege('authenticated','private.learning_reading_conflicts','select,insert,update,delete') v"),false);

    // The grade and future retakes share the frozen body. Even if a maintenance
    // operation removes the revision and then its receipt, all surviving reads
    // still return the original answers until the last reference is removed.
    const row=()=>one('select to_jsonb(r) v from public.class_assignment_responses r where assignment_id=$1 and student_id=$2',[assignment,student]);
    const finalRow=await row();
    const replayReply = () => one(`select encode(jsonb_send(private.learning_receipt_v1(
      r.user_id,r.operation_id,r.kind,r.request_hash)),'hex') v
      from private.learning_result_receipts r where r.user_id=$1 and r.operation_id=$2`,[student,submitId]);
    const submittedReply = await replayReply();
    const unusualOperation = id();
    await db.query(`insert into private.learning_result_receipts(user_id,operation_id,kind,request_hash,accepted_revision,response,committed_at)
      values($1,$2,'submit','legacy',0,$3::jsonb,now()+interval '1 day')`,
    [student,unusualOperation,{...graded.submit,result:{...graded.submit.result,points:-1}}]);
    const unusualReceipt = () => one(`select jsonb_build_array(encode(jsonb_send(response),'hex'),response#>'{result,points}') v
      from private.learning_result_receipts where operation_id=$1`,[unusualOperation]);
    const unusualOriginal = await unusualReceipt();
    if(upgrade){
        const archived=id();
        await db.query("insert into public.class_assignments(id,school_id,owner_id,class_id,version_id,title,kind,release_at,publication_key) values($1,$2,$3,$4,$5,'Previous assessment','spark','2020-01-01',$6)",[archived,school,teacher,classroom,material,id()]);
        // An imported grade with a different assignment or a separately recorded
        // decision must never be replaced by numbers from the referenced attempt.
        await db.query(`insert into private.class_response_records(assignment_id,student_id,representation,answers,evaluation,revision,submitted_at)
          select $1,student_id,3,'{"mc":9}',evaluation||'{"points":194.00}',revision,submitted_at
          from private.class_response_records where assignment_id=$2 and student_id=$3`,[archived,assignment,student]);
        const original=async()=>one(`select encode(jsonb_send(to_jsonb(r)),'hex') v from public.class_assignment_responses r where assignment_id=$1 and student_id=$2`,[archived,student]);
        const retained=await original();
        await db.exec(await readFile(new URL(scoreMigration,dir),'utf8'));
        assert.deepEqual(await row(),finalRow);
        assert.equal(await original(),retained);
        assert.equal(await one('select scored_attempt_id is null v from private.class_response_records where assignment_id=$1',[archived]),true);
        const statusMigration=(await readdir(dir)).find(n=>n.endsWith('_type_class_reading_status.sql'));
        await db.exec(await readFile(new URL(statusMigration,dir),'utf8'));
        assert.deepEqual(await row(),finalRow);
        assert.equal(await original(),retained);
        await db.query('delete from public.class_assignment_responses where assignment_id=$1',[archived]);
        const receiptMigration=(await readdir(dir)).find(n=>n.endsWith('_compact_timed_submit_receipts.sql'));
        await db.exec(await readFile(new URL(receiptMigration,dir),'utf8'));
    }
    assert.deepEqual(await unusualReceipt(),unusualOriginal);
    assert.equal(await one('select submit_storage_version v from private.learning_result_receipts where operation_id=$1',[unusualOperation]),null);
    await db.query('delete from private.learning_result_receipts where operation_id=$1',[unusualOperation]);
    const version = () => one('select submit_storage_version v from private.learning_result_receipts where operation_id=$1',[submitId]);
    assert.equal(await version(),1);
    assert.equal(await one(`select response->'result' ?| array['points','weighted','speed','taskId'] v
      from private.learning_result_receipts where operation_id=$1`,[submitId]),false);
    assert.equal(await replayReply(),submittedReply);
    const reopened = await one('select private.learning_read_v1($1,$2) v',[student,JSON.stringify({attemptId:target})]);
    assert.deepEqual(reopened.confirmedResult,graded.submit.result);
    await assert.rejects(one(`select private.learning_receipt_v1($1,$2,'submit','different-request') v`,[student,submitId]),/OPERATION_CONFLICT/);
    assert.equal(await one("select has_function_privilege('authenticated','private.learning_expand_submit_reply_v1(uuid,jsonb,smallint)','execute') v"),false);
    const stored=await one("select jsonb_build_array(r.response,r.answers,w.responses,w.answer_id) v from private.class_response_records r join private.learning_result_writing_revisions w on w.id=r.writing_revision where r.assignment_id=$1",[assignment]);
    assert.deepEqual(stored,[null,{}, {},writing.p_operation_id]);
    assert.equal(await one('select scored_attempt_id v from private.class_response_records where assignment_id=$1 and student_id=$2',[assignment,student]),target);
    assert.equal(await one("select evaluation ?| array['points','weighted','learningAttemptId'] v from private.class_response_records where assignment_id=$1",[assignment]),false);
    assert.deepEqual(await one(`select jsonb_build_array(reading_is_complete,reading_needs_teacher_review,
      evaluation ?| array['isComplete','needsTeacherReview']) v from private.class_response_records where assignment_id=$1`,[assignment]),
    [finalRow.evaluation.isComplete, finalRow.evaluation.needsTeacherReview, false]);
    await db.exec('begin');
    try {
        await db.exec('set local role service_role');
        await db.query('update public.class_assignment_responses set revision=revision+1 where assignment_id=$1 and student_id=$2',[assignment,student]);
        assert.deepEqual(await row(), {...finalRow, revision: finalRow.revision + 1});
        assert.equal(await one('select scored_attempt_id is null v from private.class_response_records where assignment_id=$1',[assignment]),true);
    } finally { await db.exec('rollback'); }

    await db.exec('begin');
    try {
        await db.query("delete from private.learning_result_evidence where attempt_id=$1 and event_type='reading-submission'",[target]);
        assert.deepEqual(await row(),finalRow);
        assert.equal(await one('select scored_attempt_id v from private.class_response_records where assignment_id=$1',[assignment]),null);
    } finally {await db.exec('rollback');}
    for (const table of ['learning_result_results','learning_result_attempts']) {
        await db.exec('begin');
        try {
            if (table==='learning_result_attempts') {
                await db.query('delete from private.learning_result_support where user_id=$1 and assignment_id=$2',[student,assignment]);
            }
            await db.query(`delete from private.${table} where ${table==='learning_result_results'?'attempt_id':'id'}=$1`,[target]);
            assert.deepEqual(await row(),finalRow);
            assert.equal(await version(),null);
            assert.equal(await replayReply(),submittedReply);
        } finally {await db.exec('rollback');}
    }
    await db.exec('begin');
    try {
        await db.query('delete from public.class_assignment_responses where assignment_id=$1',[assignment]);
        await db.exec('truncate private.learning_result_results cascade');
        assert.equal(await version(),null);
        assert.equal(await replayReply(),submittedReply);
    } finally {await db.exec('rollback');}

    // New unrelated evidence, assignment retirement and account retirement
    // must never leave a dangling grade or block legitimate deletion.
    for (const [statement,parameters,check] of [
        [`insert into private.learning_result_evidence(attempt_id,sequence,event_id,event_type,opportunity_id,canonical_bytes,prefix_hash)
          select attempt_id,sequence+100,gen_random_uuid(),event_type,opportunity_id,canonical_bytes,prefix_hash
          from private.learning_result_evidence where attempt_id=$1 and event_type='reading-submission'`,[target],'duplicate'],
        ['update public.class_assignments set withdrawn=true where id=$1',[assignment],'preserves'],
        ['delete from auth.users where id=$1',[student],'removes'],
    ]) {
        await db.exec('begin');
        try {
            if (check==='duplicate') {
                await assert.rejects(db.query(statement,parameters),/learning_reading_original_submission/);
                continue;
            }
            if(statement.includes('auth.users')) {
                await db.query('delete from public.class_memberships where student_id=$1',[student]);
                await db.query('delete from public.school_member_roles where user_id=$1',[student]);
                await db.query('delete from public.school_memberships where user_id=$1',[student]);
                // Retirement drops the grading record before deleting the profile.
                await db.query('delete from public.class_assignment_responses where assignment_id=$1 and student_id=$2',[assignment,student]);
            }
            await db.query(statement,parameters);
            if(check==='preserves'){assert.deepEqual(await row(),finalRow);continue;}
            assert.equal(await one('select count(*)::int v from private.class_response_records where assignment_id=$1 and student_id=$2',[assignment,student]),0);
        } finally {await db.exec('rollback');}
    }
    const prepareAgain={contractVersion,source,grade:7,activity:'reading-check',expectedTaskId:settings.taskId};
    const operations=[id(),id()];
    const retakes=[];
    for (const operation of operations) {
        const retake=await call('prepare_student_learning_task_owned_v1',student,prepareAgain,operation);
        assert.deepEqual(retake.writing.responses,alternate.writing);
        assert.equal(retake.manifestHash,await sha256(bytes(retake.content)));
        assert.equal(await one("select response#>'{content,writing,responses}' is null v from private.learning_result_receipts where operation_id=$1",[operation]),true);
        retakes.push(retake);
    }
    await db.query('delete from private.learning_result_writing_heads where writing_revision_id=$1',[writingId]);
    await db.query('delete from private.learning_result_writing_revisions where id=$1',[writingId]);
    assert.deepEqual(await row(),finalRow);
    assert.deepEqual((await read()).draft,alternate);
    assert.equal(await one('select answer_id v from private.prepared_answer_archives where writing_id=$1',[writingId]),writing.p_operation_id);
    await db.query('delete from private.learning_result_receipts where user_id=$1 and operation_id=$2',[student,writing.p_operation_id]);
    assert.deepEqual(await row(),finalRow);
    assert.deepEqual((await read()).draft,alternate);
    assert.deepEqual(await one('select b.answers v from private.prepared_answer_archives a join private.submitted_timed_answers b on b.user_id=a.user_id and b.id=a.answer_id where a.writing_id=$1',[writingId]),alternate.writing);
    for (const [i,operation] of operations.entries()) {
        assert.deepEqual(await call('prepare_student_learning_task_owned_v1',student,prepareAgain,operation),retakes[i]);
        await db.query('delete from private.learning_result_preparations where id=$1',[retakes[i].preparationId]);
        await db.query('delete from private.learning_result_receipts where user_id=$1 and operation_id=$2',[student,operation]);
    }
    assert.deepEqual(await row(),finalRow);
    await db.query('delete from public.class_assignment_responses where assignment_id=$1 and student_id=$2',[assignment,student]);
    assert.equal(await one('select count(*)::integer v from private.prepared_answer_archives where writing_id=$1',[writingId]),0);
    assert.equal(await one('select count(*)::integer v from private.submitted_timed_answers where id=$1',[writing.p_operation_id]),0);

});
