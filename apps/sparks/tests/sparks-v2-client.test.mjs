import test from 'node:test';
import assert from 'node:assert/strict';
import { createSparksV2Client, V2_ACTIVITY_TYPES } from '../js/services/sparksV2Client.js';

function makeStubClient(responses = {}) {
    const calls = [];
    const client = {
        schema(schemaName) {
            return {
                rpc(fnName, params) {
                    const entry = { schemaName, fnName, params, aborted: false };
                    calls.push(entry);
                    const res = responses[fnName] ?? { data: { ok: true }, error: null };
                    const query = {
                        abortSignal(signal) {
                            entry.signal = signal;
                            return query;
                        },
                        then(resolve, reject) {
                            return Promise.resolve(res).then(resolve, reject);
                        }
                    };
                    return query;
                }
            };
        }
    };
    return { client, calls };
}

test('sparksV2Client binds session checkpoint and completion RPCs cleanly', async () => {
    const { client, calls } = makeStubClient({
        v2_save_session_checkpoint: { data: { status: 'saved', revision: 2 }, error: null },
        v2_complete_activity: { data: { status: 'completed', xpAwarded: 25 }, error: null },
    });
    const v2 = createSparksV2Client(async () => client);

    const cp = await v2.saveSessionCheckpoint({
        assignmentId: 'a1',
        activityType: V2_ACTIVITY_TYPES.MATCHING,
        writerId: 'w1',
        opId: 'op1',
        expectedRevision: 1,
        state: { matched: [0, 1] },
        activeSeconds: 18.7,
    });
    assert.deepEqual(cp, { status: 'saved', revision: 2 });
    assert.equal(calls[0].schemaName, 'sparks');
    assert.equal(calls[0].fnName, 'v2_save_session_checkpoint');
    assert.equal(calls[0].params.p_active_seconds, 18);

    const done = await v2.completeActivity({
        assignmentId: 'a1',
        activityType: V2_ACTIVITY_TYPES.MATCHING,
        writerId: 'w1',
        opId: 'op2',
        score: 100,
        accuracy: 100,
        correctCount: 8,
        attemptedCount: 8,
    });
    assert.equal(done.xpAwarded, 25);
    assert.equal(calls[1].params.p_is_complete, true);
});

test('sparksV2Client propagates RPC errors and supports AbortSignal', async () => {
    const boom = new Error('FEEDBACK_REVISION_CONFLICT');
    const { client, calls } = makeStubClient({
        v2_save_teacher_feedback: { data: null, error: boom },
    });
    const v2 = createSparksV2Client(async () => client);
    const ac = new AbortController();

    await assert.rejects(
        () => v2.saveTeacherFeedback({ assignmentId: 'a1', studentId: 's1', note: 'Nice!' }, { signal: ac.signal }),
        /FEEDBACK_REVISION_CONFLICT/
    );
    assert.equal(calls[0].signal, ac.signal);
});
