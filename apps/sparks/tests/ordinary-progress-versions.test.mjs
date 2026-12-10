import assert from 'node:assert/strict';
import test from 'node:test';
import { createLearningPostgres } from './helpers/learningPostgres.mjs';
import { prepareProgressVersion, activityVersionPayload, acceptedActivityProgress } from '../js/student/activityProgressVersions.js';
import { studentWriteOperations } from '../js/supabaseStudentWriteOperations.js';

// Bind the real browser's request builder to SQL in the migrated test database.
function versionedActivityWriter(request, owner) {
    const legacyAlias = {
        v2_start_activity_attempt: 'start_versioned_activity_progress_owned_v1',
        v2_save_versioned_activity_progress: 'save_versioned_activity_progress_owned_v1'
    };
    const service = {client:{rpc: async (name,args) => ({data:await request(legacyAlias[name] || name,args)})}};
    const make = (attemptId, base, payload) => {
        const p = {...payload, attemptId, observedProgressRevision:base,progressWriterId:'device'};
        prepareProgressVersion(p);
        return {p_expected_user_id:owner,p_base_revision:base,p_payload:activityVersionPayload(p)};
    };
    return {
        open:(unitKey,vocabularyId,activityType)=>studentWriteOperations.startStudentActivityAttempt.call(service,
            {unitKey,vocabularyId,activityType,versionedProgress:true},{ownerUserId:owner}),
        make,
        read: id=>request('read_versioned_activity_progress_owned_v1',{p_expected_user_id:owner,p_attempt_id:id}),
        send: envelope => studentWriteOperations.submitStudentActivityProgress.call(service,{...envelope.p_payload,progressSave:{
            base:envelope.p_base_revision,predecessor:envelope.p_predecessor}},{ownerUserId:owner})
    };
}

test('ordinary progress versions preserve legacy grading, prevent stale writes and avoid ordinary receipts', async t => {
    const {db}=await createLearningPostgres();
    t.after(()=>db.close());
    const [owner, other, school, subject, classroom, version, assignment] =
        Array.from({ length: 7 }, () => crypto.randomUUID());
    const unit = 'assignment:' + assignment;
    const vocab = 'activity-marker-fixture';
    const receipts = 'private.student_progress_event_receipts';
    const markers = 'private.activity_confirmation_markers';
    const value = async (sql, params = []) => Object.values((await db.query(sql, params)).rows[0])[0];
    const auth = async (id, task) => {
        await db.query("select set_config('request.jwt.claim.sub',$1,false)", [id]);
        await db.exec('set role authenticated');
        try { return await task(); } finally { await db.exec('reset role'); }
    };
    await db.exec(`
        grant usage on schema auth to authenticated;
        alter table auth.users disable trigger user;
        insert into auth.users(id) values ('${owner}'),('${other}');
        alter table auth.users enable trigger user;
        insert into public.profiles(user_id,email) values ('${owner}','student@example.invalid'),('${other}','teacher@example.invalid');
        insert into public.schools(id,name) values ('${school}','Activity retry test');
        insert into public.school_memberships(school_id,user_id) values ('${school}','${owner}'),('${school}','${other}');
        insert into public.school_member_roles(school_id,user_id,role) values ('${school}','${owner}','student'),('${school}','${other}','teacher');
        insert into public.school_academic_years(school_id,year,label) values ('${school}',2026,'2026');
        insert into public.teacher_subjects(id,owner_id,school_id,name) values ('${subject}','${other}','${school}','Technology');
        insert into public.teaching_classes(id,owner_id,school_id,subject_id,name,school_year)
            values ('${classroom}','${other}','${school}','${subject}','Class',2026);
        insert into public.class_memberships(class_id,student_id,active) values ('${classroom}','${owner}',true);
        insert into public.subjects(slug,name) values ('activity-marker','Technology') on conflict do nothing;
        insert into public.vocabularies(id,name,owner_id,school_id,teacher_subject_id,subject_slug,words,grades)
            values ('${vocab}','Words','${other}','${school}','${subject}','activity-marker','[{"word":"Cell","definition":"Grid location"}]','{6}');
        insert into private.class_material_versions(id,owner_id,school_id,vocabulary_id,student_content,assessment_key)
            values ('${version}','${other}','${school}','${vocab}','{"words":[{"word":"Cell","definition":"Grid location","example":"Choose a cell."}],"activitySettings":{"requiredActivities":["flashcards"]}}','{}');
        insert into public.class_assignments(id,owner_id,school_id,class_id,version_id,title,kind,release_at,publication_key)
            values ('${assignment}','${other}','${school}','${classroom}','${version}','Words','vocabulary',now()-interval '1 hour',gen_random_uuid());
    `);
    const request = (name,args,actor=owner) => auth(actor,()=>value(
       'select public.'+name+'('+Object.keys(args).map((k,i)=>k+' => $'+(i+1)).join(',')+')',
       Object.values(args).map(v=>typeof v==='object'&&v!==null?JSON.stringify(v):v)));
    const deviceA=versionedActivityWriter(request,owner),deviceB=versionedActivityWriter(request,owner);
    const native=(name,args)=>request(name,args);
    const counts=async()=>value(`select jsonb_build_object('receipts',(select count(*) from ${receipts}),
       'markers',(select count(*) from ${markers}),'xp',(select count(*) from public.student_xp_events),'coins',(select count(*) from private.processed_coin_actions))`);
    const startLegacy=()=>auth(owner,()=>value("select public.start_student_activity_attempt($1,$2,'flashcards')",[unit,vocab]));
    const makePayload=(id,detail,score=20,accuracy=75)=>({attemptId:id,unitKey:unit,unitContext:{unitId:vocab},activityType:'flashcards',score,
       isComplete:false,isFinished:false,details:{summary:detail,evidence:{attemptedCount:4,firstAttemptCorrectCount:3},accuracy},
       stateSnapshot:{currentQuestionIndex:detail.length},metrics:{attemptedCount:4},clientId:'fixture-device'});
    const oldSave=(p,event='activity-progress:'+crypto.randomUUID())=>request('submit_student_activity_progress_owned_v1',{
       p_expected_user_id:owner,p_event_id:event,p_unit_key:unit,p_unit_context:p.unitContext,p_activity_type:'flashcards',p_score:p.score,
       p_is_complete:!!p.isComplete,p_is_finished:!!p.isFinished,p_details:p.details,p_metrics:p.metrics,p_state_snapshot:p.stateSnapshot,
       p_activity_settings:{},p_client_id:p.clientId,p_is_required:false,p_attempt_id:p.attemptId});
    const state=async id=>(await deviceB.read(id)).progress.activity;
    const current=async id=>value(`select jsonb_build_object('score',p.score,'complete',p.is_complete,'plays',p.plays,'earned',p.total_earned,
       'accuracy',p.accuracy,'details',p.details,'verified',p.verified,'finished',p.finished_runs,'mastered',p.mastered_runs,'xp',s.total_xp,
       'coins',s.coins,'snapshot',private.student_activity_attempt_board_v1(a)) from public.student_activity_progress p join public.student_progress_summary s using(user_id)
       join private.student_activity_attempts a on a.id=$1 and p.unit_key=a.unit_key and p.activity_type=a.activity_type where p.user_id=$2`,[id,owner]);
    // Record one original flow on this exact school fixture for a matched comparison.
    await db.exec('begin');
    const legacy=(await startLegacy()).attemptId;
    assert.equal((await deviceA.open(unit,vocab,'flashcards')).progressProtocol,0);
    const makeFinal=(id)=>({...makePayload(id,'Final',100,100),isComplete:true,isFinished:true,
       details:{summary:'Final',accuracy:100,evidence:{totalCount:1,correctCount:1,attemptedCount:1,firstAttemptCorrectCount:1}}});
    const directFinal=makeFinal(legacy);
    await oldSave(makePayload(legacy,'initial'));
    assert.equal((await counts()).receipts,2);
    const legacyInitialReceiptBytes=await value(`select sum(pg_column_size(r))::int from ${receipts} r`);
    await oldSave(makePayload(legacy,'current'));
    const oldMid=await current(legacy);
    await db.query("update private.student_activity_attempts set started_at=now()-interval '2 minutes' where id=$1",[legacy]);
    await oldSave({...makePayload(legacy,'scored',65,81)});
    await oldSave(directFinal);
    const oldFinal=await current(legacy);
    await db.exec('rollback');
    const opened=await deviceA.open(unit,vocab,'flashcards');const id=opened.attemptId;
    assert.equal(opened.progressProtocol,1);assert.equal(opened.progressRevision,0);
    assert.equal((await deviceB.open(unit,vocab,'flashcards')).attemptId,id);
    await assert.rejects(startLegacy(),/PROGRESS_VERSION_REQUIRED/);
    const first=deviceA.make(id,0,makePayload(id,'initial'));const accepted=await deviceA.send(first);
    assert.equal(accepted.status,'retained');assert.equal(accepted.revision,1);
    const countFirst=await counts();assert.equal(countFirst.receipts,1);assert.equal(countFirst.coins,1);
    const versionedInitialReceiptBytes=await value(`select sum(pg_column_size(r))::int from ${receipts} r`);
    assert.ok(versionedInitialReceiptBytes < legacyInitialReceiptBytes);
    t.diagnostic(`First retained save receipt row bytes: ${legacyInitialReceiptBytes} legacy, ${versionedInitialReceiptBytes} versioned`);
    const reservedConflict=deviceB.make(id,0,makePayload(id,'competing for first slot'));
    assert.equal((await deviceB.send(reservedConflict)).status,'stale');
    const one=deviceA.make(id,1,makePayload(id,'current'));
    const competing=deviceB.make(id,1,makePayload(id,'stale device'));
    assert.equal((await deviceA.send(one)).status,'saved');
    assert.deepEqual(await current(id),oldMid);
    assert.deepEqual(await counts(),countFirst);
    assert.equal((await deviceA.send(one)).status,'duplicate');
    assert.equal((await deviceB.send(competing)).status,'stale');
    assert.equal((await state(id)).details.summary,'current');
    const oldQueued=deviceA.make(id,2,makePayload(id,'earlier unsent on this device'));
    const newest=deviceA.make(id,2,makePayload(id,'latest local changes'));
    assert.equal((await deviceA.send(newest)).status,'saved');
    assert.equal((await deviceA.send(oldQueued)).status,'stale');
    assert.equal((await deviceA.send(one)).status,'stale');
    const agedProto=(await deviceA.send(first));assert.equal(agedProto.status,'duplicate');
    assert.equal(agedProto.progress.activity.details.summary,'latest local changes');
    assert.equal(agedProto.acceptedProgress.activity.details.summary,'initial');
    const savePosition=(base,position)=>native('save_student_unit_draft_owned_v1',{p_expected_user_id:owner,p_unit_key:unit,
          p_expected_revision:base,p_edit_id:crypto.randomUUID(),p_work:{states:{flashcards:{currentQuestionIndex:position}}}});
    const firstPosition=await savePosition(0,4);
    const nextPosition=await savePosition(firstPosition.revision,5);
    assert.equal(nextPosition.work.states.flashcards.currentQuestionIndex,5);
    const conflictPosition=await savePosition(firstPosition.revision,3);
    assert.equal(conflictPosition.status,'conflict');
    const position=()=>native('read_student_unit_draft_owned_v1',{p_expected_user_id:owner,p_unit_key:unit});
    assert.equal((await position()).work.states.flashcards.currentQuestionIndex,5);
    assert.equal((await position()).conflicts[0].work.states.flashcards.currentQuestionIndex,3);
    const stableSnapshot=await current(id);
    await assert.rejects(oldSave(makePayload(id,'stale old API',5)),/PROGRESS_VERSION_REQUIRED/);
    await assert.rejects(oldSave(makeFinal(id)),/PROGRESS_VERSION_REQUIRED/);
    await assert.rejects(oldSave(makePayload(id,'forged fallback',65),one.p_payload.eventId),/PROGRESS_VERSION_REQUIRED/);
    await assert.rejects(request('save_versioned_activity_progress_owned_v1',newest,other),/OWNER_CHANGED/);
    assert.deepEqual(await current(id),stableSnapshot);
    const staleScored=deviceB.make(id,1,makePayload(id,'stale scored',90));
    const staleFinish=deviceB.make(id,1,makeFinal(id));
    assert.equal((await deviceB.send(staleScored)).status,'stale');assert.equal((await deviceB.send(staleFinish)).status,'stale');
    assert.deepEqual(await counts(),countFirst);
    const sameSlot=deviceA.make(id,3,makePayload(id,'fixed accuracy changed',20,76));const change=await deviceA.send(sameSlot);
    assert.equal(change.status,'retained');assert.equal((await counts()).receipts,countFirst.receipts+1);
    const scored=deviceA.make(id,4,makePayload(id,'scored',65,81)),earned=await deviceA.send(scored);
    assert.equal(earned.status,'retained');assert.ok((await counts()).coins>countFirst.coins);
    let base=5;
    const startLoop=await counts();
    for(let i=0;i<30;i++) {
        const p=makePayload(id,'observation '+i,65,81);p.stateSnapshot={currentQuestionIndex:i};
        const s=await deviceA.send(deviceA.make(id,base,p));assert.equal(s.status,'saved');base=s.revision;
    }
    assert.deepEqual(await counts(),startLoop);
    assert.equal((await current(id)).snapshot,null);
    assert.equal((await position()).work.states.flashcards.currentQuestionIndex,5);
    const unsent = deviceA.make(id,base,makePayload(id,'offline saved later',65,81));
    const alternative = deviceB.make(id,base,makePayload(id,'offline alternate',65,81));
    assert.equal((await deviceA.send(unsent)).status,'saved');
    assert.equal((await deviceA.send(unsent)).status,'duplicate');
    assert.equal((await deviceB.send(alternative)).status,'stale');
    const staleChild = deviceB.make(id,base+1,makePayload(id,'child of losing edit',65,81));
    staleChild.p_predecessor=alternative.p_payload;
    const reply=await deviceB.send(staleChild);
    assert.equal(reply.status,'stale');
    assert.throws(()=>acceptedActivityProgress(reply,{progressSave:{base:base+1}}),{code:'ACTIVITY_PROGRESS_CONFLICT'});
    assert.equal((await state(id)).details.summary,'offline saved later');
    base++;
    await db.query("update private.student_activity_attempts set started_at=now()-interval '2 minutes' where id=$1",[id]);
    const fin=deviceA.make(id,base,makeFinal(id)),final=await deviceA.send(fin);
    assert.equal(final.status,'retained');
    const total=await counts();
    assert.deepEqual(await current(id),oldFinal);assert.equal(total.xp,1);
    const reviewed=await request('teacher_student_attempts_v1',{p_school_id:school,p_student_id:owner,
        p_assignment_id:assignment,p_activity_type:'flashcards'},other);
    assert.equal(reviewed.total,1);
    assert.deepEqual(reviewed.attempts[0].state,oldFinal.snapshot);
    assert.equal(reviewed.attempts[0].score,100);
    assert.equal((await deviceB.send(deviceB.make(id,base,{...makeFinal(id),details:{summary:'wrong'}}))).status,'stale');
    assert.equal((await deviceA.send(fin)).status,'duplicate');
    assert.equal((await deviceA.send(oldQueued)).status,'finished');
    await assert.rejects(oldSave(makePayload(id,'late legacy score',99)),/PROGRESS_VERSION_REQUIRED/);
    assert.deepEqual(await counts(),total);
    await db.query(`update ${receipts} set created_at=now()-interval '8 days'`);
    await db.query('select * from private.maintain_aged_activity_confirmations(1000)');
    await db.query('select * from private.maintain_aged_activity_confirmations(1000)');
    const aged=await counts();assert.equal(aged.markers,total.receipts);assert.equal(aged.receipts,0);
    const oldFinalReply=await deviceA.send(fin);assert.equal(oldFinalReply.status,'duplicate');
    assert.equal(oldFinalReply.progress.activity.isComplete,true);
    assert.equal((await deviceB.send(reservedConflict)).status,'stale');
    assert.deepEqual(await counts(),aged);
    await db.query(`update ${markers} set created_at=now()-interval '91 days'`);
    await db.query('select * from private.maintain_aged_activity_confirmations(1000)');
    assert.equal((await counts()).markers,0);
    assert.equal((await deviceA.send(fin)).status,'finished');
    assert.equal((await counts()).xp,1);
    assert.equal((await counts()).coins,total.coins);
    assert.deepEqual(await current(id),oldFinal);
    const sizes=await value(`select jsonb_build_object('sameRowCompactBytes',pg_column_size(a),
       'sameRowWithNullMetadataBytes',pg_column_size(jsonb_populate_record(null::private.student_activity_attempts,to_jsonb(a)||
         '{"progress_revision":null,"progress_digest":null}')),
       'digestBytes',octet_length(a.progress_digest),'storedHeadCount',(select count(*) from private.student_activity_attempts where progress_revision is not null))
       from private.student_activity_attempts a where id=$1`,[id]);
    assert.equal(sizes.digestBytes,32);
    assert.equal(sizes.storedHeadCount,1);

    const retry = await deviceA.open(unit,vocab,'flashcards');
    assert.notEqual(retry.attemptId,id);
    const cardEvidence = { attemptsByCard:{0:2}, firstAttemptCorrectCards:[] };
    const board = { ...cardEvidence, _attemptId:retry.attemptId, masteryVersion:3, currentIndex:0,
        answeredCards:[0], questionReadyCards:[], savedAt:100, score:100 };
    const saveBoard = (revision, draft) => native('save_student_unit_draft_owned_v1',{
        p_expected_user_id:owner,p_unit_key:unit,p_expected_revision:revision,p_edit_id:crypto.randomUUID(),
        p_work:{states:{flashcards:draft}}
    });
    const savedBoard = await saveBoard((await position()).revision,board);
    assert.deepEqual(savedBoard.work.states.flashcards,board);
    assert.equal(await value("select checkpoint_parts is distinct from null from private.student_activity_state where user_id=$1 and unit_key=$2 and activity_type='flashcards'",[owner,unit]),true);
    await db.query("update private.student_activity_attempts set started_at=now()-interval '2 minutes' where id=$1",[retry.attemptId]);
    const finishPayload = deviceA.make(retry.attemptId,retry.progressRevision,{...makeFinal(retry.attemptId),stateSnapshot:board});
    const finishReply = await deviceA.send(finishPayload);
    assert.deepEqual(finishReply.progress.activity.latestAttempt.state,cardEvidence);
    const cleared = await position();
    assert.equal(cleared.work.states.flashcards,undefined);
    assert.equal(cleared.revision,savedBoard.revision+1);
    const delayed = await saveBoard(cleared.revision,board);
    assert.equal(delayed.work.states.flashcards,undefined);
    assert.equal((await deviceA.send(finishPayload)).status,'duplicate');
    const following = await deviceB.open(unit,vocab,'flashcards');
    assert.notEqual(following.attemptId,retry.attemptId);
    const followingBoard = {...board,_attemptId:following.attemptId,score:25};
    assert.deepEqual((await saveBoard(delayed.revision,followingBoard)).work.states.flashcards,followingBoard);
    const beforeReplay = await counts();
    assert.equal((await deviceA.send(finishPayload)).status,'duplicate');
    assert.deepEqual((await position()).work.states.flashcards,followingBoard);
    assert.deepEqual(await counts(),beforeReplay);
    await db.query("update private.student_activity_attempts set started_at=now()-interval '2 minutes' where id=$1",[following.attemptId]);
    const alternateFinish=deviceB.make(following.attemptId,following.progressRevision,{
        ...makeFinal(following.attemptId),stateSnapshot:{ ...followingBoard,score:100 }
    });
    assert.equal((await deviceB.send(alternateFinish)).status,'retained');
    assert.deepEqual((await position()).work.states.flashcards,followingBoard,
        'a different checkpoint from the same attempt remains available');
});
