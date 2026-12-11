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

test('assignment results attach paginated evidence only after assignment authorization', async () => {
    const calls = [];
    const details = {evidence:{answeredCount:1,totalCount:4}};
    const client = {
        rpc(name, args) {
            calls.push([name, args]);
            return {data:[{studentId:'a',activity:'quiz',accuracy:100},{studentId:'b',activity:'quiz'}]};
        },
        from(table) {
            calls.push(table);
            const query = {
                select(columns) { assert.equal(columns, 'user_id,activity_type,details'); return this; },
                eq(column, value) { assert.equal(column, 'assignment_id'); assert.equal(value, 'assignment-a'); return this; },
                order() { return this; },
                range(start) { calls.push(start); return this; },
                abortSignal() { return Promise.resolve({data:[{user_id:'a',activity_type:'quiz',details}],count:1}); }
            };
            return query;
        }
    };
    const repository = createClassroomRepository(async () => client, () => 'school-a');
    const records = await repository.getResults('assignment-a');
    assert.deepEqual(records[0].details, details);
    assert.equal(records[1].details, undefined);
    assert.deepEqual(calls, [['assignment_results_v1',{p_assignment_id:'assignment-a'}],'student_activity_progress',0]);
    client.rpc = () => ({error:new Error('Assignment unavailable')});
    calls.length = 0;
    await assert.rejects(repository.getResults('assignment-a'), /Assignment unavailable/);
    assert.deepEqual(calls, []);
});
