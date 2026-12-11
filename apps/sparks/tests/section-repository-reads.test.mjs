import test from 'node:test';
import assert from 'node:assert/strict';
import { createClassroomRepository } from '../js/services/classroomRepository.js';
import { createSchoolRepository } from '../js/services/schoolRepository.js';
import { readCollection } from '../js/services/readCollection.js';

// Exercise real repository paths, not only the timeout helper in isolation.
test('classroom read RPC deadlines abort held transport without replay', async () => {
    for (const method of ['listClasses', 'classProgress', 'classGradebook']) {
        let transport, calls = 0;
        const repository = createClassroomRepository(async () => ({ rpc() {
            calls++;
            return { abortSignal(signal) { transport = signal; return new Promise(() => {}); } };
        } }), () => 'school-a');
        const pending = method === 'listClasses' ? repository[method]({ timeoutMs: 10 })
            : repository[method]('class-a', '2026-09-01', '2026-12-31', { timeoutMs: 10 });
        await assert.rejects(pending, error => error.code === 'REQUEST_TIMEOUT');
        assert.equal(calls, 1);
        assert.equal(transport.aborted, true);
    }
});

test('a held school-access read cancels even when its transport ignores abort', async () => {
    let transport;
    const controller = new AbortController();
    const entered = Promise.withResolvers();
    const repository = createSchoolRepository(async () => ({ rpc() {
        return { abortSignal(signal) { transport = signal; entered.resolve(); return new Promise(() => {}); } };
    } }));
    const pending = repository.getAccess({ signal: controller.signal });
    await entered.promise;
    controller.abort();
    await assert.rejects(pending, { name: 'AbortError' });
    assert.equal(transport.aborted, true);
});

test('a held paginated collection cancels without publishing partial rows', async () => {
    let transport;
    const controller = new AbortController(), entered = Promise.withResolvers();
    const query = { order() { return this; }, range() { return this; }, abortSignal(signal) {
        transport = signal; entered.resolve(); return new Promise(() => {});
    } };
    const pending = readCollection(async () => ({}), () => query, { order: [['id']], signal: controller.signal });
    await entered.promise;
    controller.abort();
    await assert.rejects(pending, { name: 'AbortError' });
    assert.equal(transport.aborted, true);
});

test('paginated permission failures retain HTTP status for stale-content retirement', async () => {
    const failure = { message: 'Membership changed.' };
    const query = { order() { return this; }, range() { return this; }, abortSignal() {
        return Promise.resolve({ error: failure, status: 403 });
    } };
    await assert.rejects(readCollection(async () => ({}), () => query, { order: [['id']] }), error => error === failure && error.status === 403);
});

test('assignment results read v2_assignment_results under sparks schema and fail closed on denial', async () => {
    const calls = [];
    const details = { evidence: { answeredCount: 1, totalCount: 4 } };
    const rpcClient = {
        rpc(name, args) {
            calls.push([name, args]);
            return { data: [{ studentId: 'a', activity: 'quiz', accuracy: 100, details }, { studentId: 'b', activity: 'quiz' }] };
        }
    };
    const client = {
        schema(name) {
            calls.push(['schema', name]);
            return rpcClient;
        },
        rpc: rpcClient.rpc
    };
    const repository = createClassroomRepository(async () => client, () => 'school-a');
    const records = await repository.getResults('assignment-a');
    assert.deepEqual(records[0].details, details);
    assert.equal(records[1].details, undefined);
    assert.deepEqual(calls, [['schema', 'sparks'], ['v2_assignment_results', { p_assignment_id: 'assignment-a' }]]);
    rpcClient.rpc = () => ({ error: new Error('Assignment unavailable') });
    calls.length = 0;
    await assert.rejects(repository.getResults('assignment-a'), /Assignment unavailable/);
    assert.deepEqual(calls, [['schema', 'sparks']]);
});
