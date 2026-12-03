import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';
import {deleteDB} from 'idb';
import {ImageDB} from '../js/db.js';
import {LearningSession} from '../js/learningResults/session.js';
import {LearningCoordinator} from '../js/learningResults/coordinator.js';
import {LearningStore} from '../js/learningResults/store.js';
import {LearningSync} from '../js/learningResults/sync.js';
import {readingBaseRevision,buildReadingFinish} from '../js/learningResults/readingDraft.js';
import {initialHash,bytes,sha256} from '../js/learningResults/contract.js';

const student = crypto.randomUUID();
const task = {id:crypto.randomUUID(),contractVersion:'learning-results-v1',activity:'reading-check',sharedTargetMilliseconds:20000,
    words:[{id:'q',word:'Question',options:[{id:'right'},{id:'wrong'}],correctOptionId:'right'}],
    writingQuestions:[{id:'w',prompt:'Explain the answer'}]};
const choices = {'q:0':{optionId:'right'}};
const writing = {w:'A complete written answer with evidence.'};
const device = async (t, options={}) => {
    const database=new ImageDB();database.dbName='reading-draft-'+crypto.randomUUID();
    const store=new LearningStore({database,activeOwner:()=>student,now:options.now});
    t.after(async()=>{await database.close();await deleteDB(database.dbName);});
    const session=await LearningSession.create({task,preparationId:crypto.randomUUID(),ownerUserId:student,seed:1,
        store,owner:()=>student,now:options.now,versionedReading:true,writingSnapshot:options.writingSnapshot});
    return {session,store};
};
const claim = async attempt => ({revision:0,acceptedThroughSequence:0,acceptedPrefixHash:await initialHash(attempt.id,task.id),
    acceptedStateHash:await sha256(bytes(null)),acceptedEvidenceBytes:0,status:'accepted'});
const snapshot = (draft,revision,more={}) => ({status:'saved',versioned:true,draft,revision,section:'writing',recordedMilliseconds:0,conflicts:[],...more});

test('offline edits and time coalesce into one mutable draft, with one inherited graded writing revision',async t=>{
    let clock=0;
    const inherited={responses:writing,writingRevisionId:crypto.randomUUID(),legacyRevision:3};
    const {session,store}=await device(t,{now:()=>clock,writingSnapshot:inherited});
    await session.resume();clock=1200;
    await session.draft({multipleChoice:choices});
    await session.setPhase('writing');clock+=90000;
    const writingRevisionId=await session.stageWriting(writing);
    assert.equal(writingRevisionId,inherited.writingRevisionId);
    await session.submitReading({responses:choices,writingRevisionId});
    const ops=(await store.activeOperations(student)).sort((a,b)=>a.localRevision-b.localRevision);
    assert.deepEqual(ops.map(op=>op.kind),['claim','readingDraft','finishReading']);
    assert.equal(ops[1].parentVersion,0);
    assert.equal(ops[1].payload.navigationOnly,undefined);
    assert.deepEqual(ops[1].payload.draft,{multipleChoice:choices,writing});
    assert.equal(ops[1].payload.section,'writing');assert.equal(ops[1].payload.recordedMilliseconds,1200);
    assert.equal(session.attempt.events.length,0);
    const attempt={...session.attempt,serverHead:{revision:0,sequence:0,hash:await initialHash(session.attempt.id,task.id)},
        readingAck:{version:ops[1].payload.deviceVersion,revision:1}};
    const finish=JSON.parse((await buildReadingFinish(attempt,ops[2])).p_payload);
    assert.equal(finish.writing,null);assert.equal(finish.draftRevision,1);
    const checkpoint=JSON.parse(finish.checkpoint.p_payload);
    assert.deepEqual(checkpoint.events.map(ev=>ev.type),['resume','reading-submission']);
    assert.equal(checkpoint.events[1].readingDraftRevision,1);
    assert.deepEqual(checkpoint.recoverableState.draft,{});
    assert.equal(checkpoint.recoverableState.recordedMilliseconds,1200);
});

test('after a lost acknowledgment a later edit stays based on its own saved version, even if someone else edited first',async t=>{
    const {session,store}=await device(t);
    let delivery=0;const sent=[];
    const repository={async mutate(kind,args){
        if(kind==='claim'){
            assert.equal(JSON.parse(args.p_payload).readingDraftProtocol,1);
            return claim(session.attempt);
        }
        const p=JSON.parse(args.p_payload);sent.push({args,p});
        if(++delivery===1)throw new Error('connection interrupted');
        return delivery===2 ? snapshot({writing:{w:'Different remote answer'}},2)
            : snapshot({writing:{w:'Different remote answer'}},2,{status:'conflict',conflicts:[{editId:args.p_operation_id,draft:p.draft}]});
    }};
    const sync=new LearningSync({store,activeOwner:()=>student,repository});
    await session.draft({writing:{w:'First saved text'}});
    await assert.rejects(sync.drain(student),/connection interrupted/);
    await session.draft({writing});
    await sync.drain(student);
    assert.deepEqual(sent[0].args,sent[1].args);
    assert.equal(sent[2].p.baseRevision,1);
    assert.deepEqual(sent[2].p.draft,{writing});
    const saved=await store.get('learningAttempts',student,session.attempt.id);
    assert.equal(saved.readingRemote.conflicts.length,1);
    assert.deepEqual(saved.readingRemote.conflicts[0].draft,{writing});
    assert.deepEqual(saved.readingRemote.draft,{writing:{w:'Different remote answer'}});
    assert.equal((await store.list('learningOutbox',student)).filter(op=>op.kind==='readingDraft').length,0);
});

test('choosing the other draft uses the displayed revision and restores that section without rolling back scored time',async t=>{
    const {session,store}=await device(t,{now:()=>0});
    const branch={editId:crypto.randomUUID(),section:'multiple-choice',draft:{multipleChoice:choices,writing},recordedMilliseconds:10};
    session.attempt.readingRemote=snapshot({writing:{w:'Other work'}},8,{conflicts:[branch],recordedMilliseconds:100});
    session.timer.restore(100);
    await session.resolveReadingDraft(branch.editId,true);
    const [{payload,parentVersion}]=(await store.activeOperations(student)).filter(op=>op.kind==='readingDraft');
    assert.equal(payload.baseRevision,8);
    assert.deepEqual(payload.draft,branch.draft);
    assert.equal(payload.recordedMilliseconds,100);
    assert.equal(payload.section,'multiple-choice');
    assert.equal(readingBaseRevision({readingAck:{version:parentVersion,revision:9}},{parentVersion,payload}),8);
});

test('compacting a confirmed timed reading attempt preserves recoverable late text on the student device',async t=>{
    let now=100;
    const {session,store}=await device(t,{now:()=>now});
    const [intent]=await store.activeOperations(student);
    const branch={editId:crypto.randomUUID(),draft:{writing},section:'writing'};
    const remote=snapshot({writing:{w:'Graded answer'}},2,{status:'finished',conflicts:[branch]});
    await store.acknowledge(student,intent.id,{status:'accepted'},{confirmed:true,result:{points:750},serverHead:{sequence:2},readingRemote:remote});
    now+=31*86400000;
    const [saved]=await store.listAttempts(student);
    assert.ok(saved.deliveryCompactedAt);
    assert.deepEqual(saved.readingRemote,remote);
    const coordinator=new LearningCoordinator({owner:()=>student,store,online:()=>false,repository:{readReadingDraft:()=>assert.fail('offline read')}});
    assert.deepEqual((await coordinator.resume(saved.id)).attempt.readingRemote,remote);
});

test('a cached reading package from an older server keeps its original save protocol',async t=>{
    const {store}=await device(t);
    const coordinator=new LearningCoordinator({owner:()=>student,store,repository:{readReadingDraft:()=>assert.fail('old schema has no draft read')}});
    const content={task},pkg={ownerUserId:student,preparationId:crypto.randomUUID(),ready:true,content,task,manifestHash:await sha256(bytes(content))};
    const legacy=await coordinator.start(pkg);await legacy.resume();await legacy.draft({multipleChoice:choices});
    assert.equal(legacy.attempt.readingDevice,undefined);
    assert.deepEqual(legacy.attempt.events.map(e=>e.type),['resume','draft']);
    assert.equal((await coordinator.resume(legacy.attempt.id)).attempt.readingDevice,undefined);
    assert.ok((await coordinator.start({...pkg,readingDraftProtocol:1})).attempt.readingDevice);
});
