import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import test from 'node:test';
import {serialize} from 'node:v8';
import {deleteDB} from 'idb';
import {ImageDB} from '../js/db.js';
import {bytes, canonical, frame, initialHash, sha256} from '../js/learningResults/contract.js';
import {LearningSession} from '../js/learningResults/session.js';
import {LearningStore} from '../js/learningResults/store.js';
import {LearningSync} from '../js/learningResults/sync.js';

test('offline reading edits survive reload and lost acknowledgement with one trailing draft to send', async t => {
    const database = new ImageDB();
    database.dbName = `reading-dedup-${crypto.randomUUID()}`;
    const owner = 'fixture';
    let active = owner, now = 1000;
    const openStore = () => new LearningStore({database, activeOwner: () => active, now: () => now});
    const task = {id: crypto.randomUUID(), contractVersion: 'learning-results-v1', activity: 'reading-check',
        sharedTargetMilliseconds: 10000, words: [{id: 'cat', word: 'What is it?', options: [{id:'yes'}, {id:'no'}],
            correctOptionId:'yes'}], writingQuestions: [{id:'q', prompt:'Explain the choice.'}]};
    const store = openStore(), receipts = new Map(), calls = [];
    const text = 'Useful example of an offline writing response. '.repeat(30);
    const answers = {q: text + '19'}, choices = {'cat:0': {optionId:'yes'}};
    try {
        const session = await LearningSession.create({task, ownerUserId:owner, preparationId:'p', seed:1,
            now:()=>0, store, owner:()=>active});
        const id = session.attempt.id, db = await database.open();
        const storedBytes = async () => {
            const rows = [...await db.getAll('learningOutbox'), ...await db.getAll('learningAttempts')];
            return rows.reduce((total, row) => total + serialize(row).byteLength, 0);
        };
        await session.resume();
        for (let i = 0; i < 20; i++) await session.draft({multipleChoice:choices, writing:{q:text+i}});
        const pending = await store.activeOperations(owner);
        assert.deepEqual(pending.map(row=>row.kind).sort(), ['checkpoint','claim']);
        assert.deepEqual(pending.find(row=>row.kind==='checkpoint').state.draft.writing, answers);
        const raw = await db.getAll('learningOutbox');
        assert.ok(raw.filter(row=>row.status==='superseded').every(row=>!row.state));
        const draftBytes = await storedBytes();
        const restored = new LearningSession({attempt:await openStore().get('learningAttempts',owner,id), store, owner:()=>active, now:()=>0});
        assert.deepEqual(restored.attempt.state.draft, {multipleChoice:choices, writing:answers});
        assert.deepEqual(restored.attempt.events, session.attempt.events);
        const writingRevisionId = await restored.stageWriting(answers);
        await restored.submitReading({responses:choices, writingRevisionId});
        const submittedBytes = await storedBytes();
        const expectedResult = restored.preview();
        let head, loseAck = true;
        const repository = {async mutate(kind, request) {
            calls.push(kind);
            const prior = receipts.get(request.p_operation_id);
            if (prior) { assert.deepEqual(request, prior.request); return prior.response; }
            const p = JSON.parse(request.p_payload);
            let response;
            if (kind === 'writing') {
                assert.deepEqual(p.responses, answers);
                response = {status:'saved', writingRevisionId, responses:p.responses, extra:'preserve me'};
            } else {
                if (kind === 'claim') head = {revision:0, acceptedThroughSequence:0, acceptedEvidenceBytes:0,
                    acceptedPrefixHash:await initialHash(id,task.id), acceptedStateHash:await sha256(bytes(null))};
                if (kind === 'checkpoint') head = {revision:head.revision+1, acceptedThroughSequence:p.throughSequence,
                    acceptedPrefixHash:p.throughHash, acceptedStateHash:await sha256(bytes(p.recoverableState)),
                    acceptedEvidenceBytes:head.acceptedEvidenceBytes+p.events.reduce((s,e)=>s+frame(e).length,0)};
                if (kind === 'submit') head = {...head, revision:head.revision+1};
                response = {...head, status:kind==='submit'?'confirmed':'accepted', result:kind==='submit'?expectedResult:null};
            }
            receipts.set(request.p_operation_id, {request:structuredClone(request), response:structuredClone(response)});
            if (kind === 'checkpoint' && loseAck) { loseAck=false; throw new Error('response lost'); }
            return response;
        }};
        const sync = () => new LearningSync({store:openStore(), repository, activeOwner:()=>active}).drain(owner);
        await assert.rejects(sync(), /response lost/);
        const frozen = (await db.getAll('learningOutbox')).find(row=>row.kind==='checkpoint'&&row.request);
        assert.equal(frozen.status,'pending');
        assert.deepEqual(frozen.request,receipts.get(frozen.id).request);
        active = 'another student';
        await assert.rejects(store.get('learningOutbox',owner,frozen.id), {code:'OWNER_CHANGED'});
        assert.deepEqual(await store.list('learningOutbox',active),[]);
        active=owner;
        await sync();
        assert.deepEqual(calls,['claim','checkpoint','checkpoint','writing','checkpoint','submit']);
        const settled = await db.getAll('learningOutbox');
        assert.ok(settled.some(row=>row.checkpointFromAttempt));
        assert.ok(settled.some(row=>row.writingFromResponse && !row.request && !row.payload));
        // Older releases validate a duplicate by comparing the raw stored reply.
        for (const [op, receipt] of receipts) assert.deepEqual(settled.find(row=>row.id===op).response,receipt.response);
        const full = await openStore().list('learningOutbox',owner);
        for (const [op, receipt] of receipts) {
            const row = full.find(row=>row.id===op);
            assert.deepEqual(row.request,receipt.request);
            assert.deepEqual(row.response,receipt.response);
            assert.deepEqual((await store.get('learningOutbox',owner,op)).response, receipt.response);
            await store.acknowledge(owner,op,receipt.response,{});
            await assert.rejects(store.acknowledge(owner,op,{...receipt.response,extra:'changed'},{}),{code:'OPERATION_CONFLICT'});
        }
        const confirmed = await store.get('learningAttempts',owner,id);
        assert.deepEqual(confirmed.result,expectedResult);
        assert.equal(confirmed.prefixHash,head.acceptedPrefixHash);
        assert.deepEqual(confirmed.writingSnapshot.responses, answers);
        const confirmedBytes=await storedBytes();
        t.diagnostic(`Serialized IndexedDB rows: edited ${draftBytes} B, submitted ${submittedBytes} B, confirmed ${confirmedBytes} B.`);
        // Restore legacy rows mixed with the new representation.
        const original = full.find(row=>row.kind==='checkpoint'&&row.status==='accepted');
        await db.put('learningOutbox', {...original,id:'legacy-checkpoint'});
        assert.equal(canonical((await store.get('learningOutbox',owner,'legacy-checkpoint')).request),canonical(original.request));
        now += 30*86400000;
        const [compacted] = await store.listAttempts(owner);
        assert.deepEqual(compacted.writingSnapshot.responses, answers);
        assert.deepEqual(compacted.result, expectedResult);
        for (const [op, {response}] of receipts) await store.acknowledge(owner,op,response,{});
    } finally { await database.close(); await deleteDB(database.dbName); }
});

test('a failed replacement leaves the original queued checkpoint and draft available', async () => {
    const database = new ImageDB();
    database.dbName = `checkpoint-rollback-${crypto.randomUUID()}`;
    const owner = 'student', store = new LearningStore({database, activeOwner:()=>owner});
    const attempt = {id:'attempt',ownerUserId:owner,localRevision:1};
    const prior = {id:'first',attemptId:attempt.id,kind:'checkpoint',status:'pending',ownerUserId:owner,
        localRevision:1,state:{draft:{answer:'unfinished'}}};
    try {
        await store.commit(attempt,[prior]);
        await assert.rejects(store.commit({...attempt,localRevision:2},[{...prior,localRevision:2}],1),
            {name:'ConstraintError'});
        assert.deepEqual(await store.activeOperations(owner),[prior]);
        assert.equal((await store.get('learningAttempts',owner,attempt.id)).localRevision,1);
        await store.saveRequest(owner,prior.id,{frozen:'request'});
        await store.commit({...attempt,localRevision:2},[{...prior,id:'next',localRevision:2}],1);
        assert.deepEqual((await store.get('learningOutbox',owner,prior.id)).request,{frozen:'request'});
        assert.equal((await store.activeOperations(owner)).length,2);
    } finally { await database.close(); await deleteDB(database.dbName); }
});
