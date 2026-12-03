import assert from 'node:assert/strict';
import test from 'node:test';
import 'fake-indexeddb/auto';
import { deleteDB } from 'idb';
import { ImageDB } from '../js/db.js';
import { prepareProgressVersion, rememberProgressDelivery, startProgressWriter, observedProgressVersion,
    activityVersionPayload, acceptedActivityProgress } from '../js/student/activityProgressVersions.js';
import { classifySyncError } from '../js/services/syncQueuePolicy.js';

test('a queued edit carries its observed version across reload, and its successor requires the exact parent', async t => {
    const local = new ImageDB();
    local.dbName = 'ordinary-version-test-' + crypto.randomUUID();
    t.after(async () => { await local.close(); await deleteDB(local.dbName); });
    const attempt = startProgressWriter({ attemptId: crypto.randomUUID(), progressProtocol: 1, progressRevision: 4 });
    const edit = summary => ({ ...observedProgressVersion(attempt), attemptId: attempt.attemptId, unitKey:'unit',
        activityType:'matching',score:40,details:{summary}, eventId:crypto.randomUUID() });
    const first = edit('first'), second = edit('second');
    prepareProgressVersion(first,attempt);
    await local.enqueueSyncAction('student-activity-progress',first,{ownerUserId:'student'});
    rememberProgressDelivery(first,attempt,true);
    prepareProgressVersion(second,attempt);
    await local.enqueueSyncAction('student-activity-progress',second,{ownerUserId:'student'});
    assert.equal(first.progressSave.base,4);
    assert.equal(second.progressSave.base,5);
    assert.deepEqual(second.progressSave.predecessor, activityVersionPayload(first));
    assert.equal(second.progressSave.queueAfterParent,true);
    await local.close();
    const saved=await local.getPendingSyncActions({ownerUserId:'student'});
    assert.equal(saved.length,2);
    assert.equal((await local.getPendingSyncActions({ownerUserId:'classmate'})).length,0);
    const receiver=startProgressWriter({...attempt,progressRevision:9,progressTail:null});
    for (const row of saved) {
        const before = structuredClone(row.payload.progressSave);
        prepareProgressVersion(row.payload,receiver);
        assert.deepEqual(row.payload.progressSave,before);
        let rejected;
        try { acceptedActivityProgress({status:'stale',revision:9,progress:{activity:{score:90}}},row.payload); }
        catch (error) { rejected = error; }
        const {retryable,reason}=classifySyncError(rejected,{online:true});
        assert.equal(retryable,false);
        await local.markSyncActionFailed(row,rejected,{ownerUserId:'student',reason,terminal:true});
    }
    await local.close();
    const copies=await local.getFailedSyncActions({ownerUserId:'student'});
    assert.deepEqual(copies.map(row=>row.payload.details.summary).sort(),['first','second']);
    assert.ok(copies.every(row=>row.failureReason==='activity-progress-conflict'));
    assert.equal((await local.getFailedSyncActions({ownerUserId:'classmate'})).length,0);
    assert.equal(receiver.progressRevision,9);
    assert.equal(attempt.progressRevision,4);
});

test('a retained duplicate observed on a later revision only confirms the originally sent revision', () => {
    const attempt=startProgressWriter({attemptId:'id',progressProtocol:1,progressRevision:2});
    const p={...observedProgressVersion(attempt),attemptId:'id',score:40};
    prepareProgressVersion(p,attempt);
    const current={activity:{score:90}};
    assert.equal(acceptedActivityProgress({status:'duplicate',acceptedRevision:3,revision:8,progress:current},p),current);
    rememberProgressDelivery(p,attempt);
    assert.equal(attempt.progressRevision,3);
    assert.throws(()=>acceptedActivityProgress({status:'duplicate',revision:8,progress:current},p),{code:'EMPTY_ACTIVITY_RESPONSE'});
});
