import test from 'node:test';
import assert from 'node:assert/strict';
import 'fake-indexeddb/auto';
import { deleteDB } from 'idb';
import { randomUUID } from 'node:crypto';
import { ImageDB, imageDB } from '../js/db.js';
import { unitDraftType } from '../js/student/persistence/unitDraftQueue.js';
import { StudentUnitDrafts, editableUnit, checkDraftReply } from '../js/student/studentUnitDrafts.js';
import { supabaseService } from '../js/supabaseService.js';

const key = 'assignment:00000000-0000-4000-8000-000000000001';
const owner = 'student';
const work = step => ({wordHunt:{one:{definition:'answer ' + step}},states:{quiz:{question:step,answers:[step]}}});
const reply = (status,revision,step,conflicts=[]) => ({status,revision,work:work(step),context:{unitName:'Unit'},conflicts});
const payload = (n,base = 2,parent = null) => {
    const editId = randomUUID();
    return {unitKey:key,editId,eventId:editId,snapshotOrder:n,expectedRevision:base,parentEditId:parent?.editId ?? null,workPatch:work(n)};
};
async function dbFor(t) {
    const db = new ImageDB();
    db.dbName = randomUUID();
    t.after(async () => {await db.close();await deleteDB(db.dbName);});
    return db;
}
const enqueue = (db,p,who=owner) => db.enqueueSyncAction(unitDraftType,p,{ownerUserId:who});
const pending = (db,who=owner) => db.getPendingSyncActions({ownerUserId:who,includeDeferred:true});
test('a lost acknowledgement keeps the parent and latest local successor across a closed connection',async t=>{
    const db = await dbFor(t);
    const a=payload(1), b=payload(2,2,a), c=payload(3,2,b);
    await enqueue(db,a); await db.claimUnitDraft(owner,a);
    await enqueue(db,b); await enqueue(db,c);
    await db.close();
    assert.deepEqual((await pending(db)).map(row=>row.payload.editId),[a.editId,c.editId]);
    assert.equal((await db.claimUnitDraft(owner,c)).waiting,true);
    await db.acknowledgeUnitDraft(owner,a,reply('unchanged',3,1));
    const queued = (await db.claimUnitDraft(owner,c)).row.payload;
    assert.equal(queued.expectedRevision,3);
    assert.deepEqual(queued.workPatch,work(3));
    await db.acknowledgeUnitDraft(owner,queued,reply('saved',4,3));
    assert.equal((await pending(db)).length,0);
});
test('only a proven parent rebases its child, and concurrent tabs and the old queue keep their independent work',async t=>{
    const db=await dbFor(t), parent=payload(1), sibling=payload(2), child=payload(3,2,parent);
    await enqueue(db,parent);await db.claimUnitDraft(owner,parent);
    await enqueue(db,sibling);await enqueue(db,child);
    const previous = {eventId:'legacy-event',unitKey:key,snapshotOrder:5,workPatch:{states:{}}};
    await db.enqueueSyncAction('student-unit-work',previous,{ownerUserId:owner});
    const conn=await db.open();
    assert.deepEqual((await conn.getAllFromIndex(db.syncStoreName,'ownerStatus',[owner,'pending'])).map(row=>row.type),['student-unit-work']);
    await db.retireUnitSyncActions(previous,{ownerUserId:owner});
    await db.acknowledgeUnitDraft(owner,parent,reply('conflict',7,7));
    const rows = await pending(db);
    assert.equal(rows.find(row=>row.payload.editId===sibling.editId).payload.expectedRevision,2);
    assert.equal(rows.find(row=>row.payload.editId===child.editId).payload.expectedRevision,null);
    assert.equal((await pending(db,'other')).length,0);
    assert.equal((await db.claimUnitDraft('other',child)).row,undefined);
});
test('a child queued after its parent acknowledgement can use that exact revision; a different parent cannot',async t=>{
    const db=await dbFor(t),parent=payload(1);
    await enqueue(db,parent); await db.acknowledgeUnitDraft(owner,parent,reply('saved',3,1));
    const child=payload(2,2,parent),other=payload(3,2,payload(0));
    await enqueue(db,child); await enqueue(db,other);
    assert.equal((await db.claimUnitDraft(owner,child)).row.payload.expectedRevision,3);
    assert.equal((await db.claimUnitDraft(owner,other)).row.payload.expectedRevision,2);
});
function client() {
    const sm={currentUser:{uid:owner},currentVocab:{},activities:{getUnitProgressKey:()=>key},progressData:{units:{[key]:{scores:{quiz:{score:42}}}}}};
    const cloud={sm,cloudGeneration:1,isCurrentOwner:id=>id === sm.currentUser.uid,progress:{saveLocalProgress(){}}};
    const queue={sm,cloud,snapshotClock:0,scheduleRetry(){},setQueueStatus(){}};
    return {sm,drafts:new StudentUnitDrafts(queue)};
}
test('assignment reads and conflict acknowledgements keep the editor base tied to the displayed work',async t=>{
    const {sm,drafts}=client();
    t.mock.method(supabaseService,'readStudentUnitDraft',()=>reply('ready',9,1));
    await drafts.open(key);
    assert.equal(sm.progressData.units[key]._draftSync.revision,9);
    assert.equal(sm.progressData.units[key].scores.quiz.score,42);
    const a=payload(2,9);
    sm.progressData.units[key]={...sm.progressData.units[key],...work(2),_draftSync:{revision:9,pending:a}};
    drafts.publish(key,reply('ready',12,6),{sequence:3});
    assert.deepEqual(editableUnit(sm.progressData.units[key]),work(2));
    assert.equal(sm.progressData.units[key]._draftSync.revision,9);
    sm.currentActivityType='quiz';
    drafts.publish(key,reply('conflict',12,6,[{editId:a.editId,work:work(2)}]),{sequence:4,editId:a.editId});
    assert.equal(sm.progressData.units[key]._draftSync.revision,null);
    assert.deepEqual(editableUnit(sm.progressData.units[key]),work(2));
    assert.equal(checkDraftReply(reply('ready',0,0),new Set(['ready'])).revision,0);
    assert.throws(()=>checkDraftReply({status:'saved'},new Set(['saved'])));
});
test('account changes during a read discard the reply and recovery choices',async t=>{
    const {sm,drafts}=client(); let answer;
    t.mock.method(supabaseService,'readStudentUnitDraft',()=>new Promise(resolve=>{answer=resolve;}));
    const read=drafts.open(key); sm.currentUser={uid:'other'};
    answer(reply('ready',7,7)); await read;
    assert.equal(drafts.views.size,0); assert.equal(sm.progressData.units[key]._draftSync,undefined);
});
