import test from 'node:test';
import assert from 'node:assert/strict';
import { QueryClient } from '@tanstack/query-core';
import { createServerStateQuery } from '../js/services/serverStateQuery.js';
import { createTeacherWorkspaceCache, teacherWorkspaceRepository } from '../js/services/teacherWorkspaceCache.js';
import { schoolContext } from '../js/services/schoolContext.js';

function harness(repository, options = {}) {
    let account = 'teacher-one';
    const queryService = createServerStateQuery({ queryClient: new QueryClient(), gcTime: Infinity });
    const cached = createTeacherWorkspaceCache({ repository, queryService, getAccountId: () => account, ...options });
    return { cached, queryService, account: value => { account = value; } };
}

test('assignment and profile views share one facade for the same manager and repository', () => {
    const manager = {currentUser:{uid:'teacher-one'},classroomRepository:{}};
    assert.equal(teacherWorkspaceRepository(manager),teacherWorkspaceRepository(manager));
    const previous = teacherWorkspaceRepository(manager);
    manager.classroomRepository = {};
    assert.notEqual(teacherWorkspaceRepository(manager),previous);
});

test('student evidence keys isolate assignment, activity, student and page and notes invalidate insight only', async () => {
    let attempts = 0, insights = 0, material = 0;
    const {cached,queryService} = harness({studentAttempts:async () => ++attempts, studentInsight:async () => ++insights,
        readAssignment:async () => ++material,saveStudentFeedback:async () => ({})});
    try {
        assert.equal(await cached.studentAttempts('s','a','quiz',0),1);
        assert.equal(await cached.studentAttempts('s','a','quiz',0),1);
        assert.equal(await cached.studentAttempts('s','a','quiz',20),2);
        assert.equal(await cached.studentAttempts('s','b','quiz',0),3);
        assert.equal(await cached.studentAttempts('t','a','quiz',0),4);
        assert.equal(await cached.studentAttempts('s','a','matching',0),5);
        await cached.studentInsight('s',2026); await cached.studentInsight('t',2026); await cached.readAssignment('a');
        await cached.saveStudentFeedback({studentId:'s',assignmentId:'a'});
        assert.equal(await cached.studentInsight('s',2026),3);
        assert.equal(await cached.studentInsight('t',2026),2);
        assert.equal(await cached.readAssignment('a'),1);
        assert.equal(await cached.studentAttempts('s','a','quiz',0),1);
    } finally { queryService.clear(); }
});

test('workspace reads deduplicate, survive navigation cancellation and isolate mutable results', async () => {
    let reads = 0, release;
    const { cached, queryService } = harness({ getResults: async () => {
        reads++;
        return new Promise(resolve => { release = resolve; });
    } });
    const controller = new AbortController();
    const cancelled = cached.getResults('assignment-one', { signal: controller.signal });
    const next = cached.getResults('assignment-one');
    controller.abort();
    release([{ studentId: 'one', score: 10 }]);
    await assert.rejects(cancelled, { name: 'AbortError' });
    const result = await next;
    result[0].score = 99;
    assert.equal((await cached.getResults('assignment-one'))[0].score, 10);
    assert.equal(reads, 1);
    queryService.clear();
});

test('class, assignment, filter and account keys stay separate', async () => {
    let reads = 0;
    const { cached, queryService, account } = harness({ classProgress: async () => ++reads });
    assert.equal(await cached.classProgress('a', 'from', 'to', { activity: 'matching' }), 1);
    assert.equal(await cached.classProgress('a', 'from', 'to', { activity: 'matching' }), 1);
    await cached.classProgress('b', 'from', 'to', { activity: 'matching' });
    await cached.classProgress('a', 'from', 'to', { activity: 'quiz' });
    account('teacher-two');
    await cached.classProgress('a', 'from', 'to', { activity: 'matching' });
    assert.equal(reads, 4);
    queryService.clear();
});

test('successful saves and explicit refresh invalidate cached reads', async () => {
    let reads = 0, writes = 0;
    const { cached, queryService } = harness({ assignmentFeedback: async () => ++reads,
        saveStudentFeedback: async () => ++writes });
    assert.equal(await cached.assignmentFeedback('a'), 1);
    await cached.saveStudentFeedback({ assignmentId: 'a' });
    assert.equal(writes, 1);
    assert.equal(await cached.assignmentFeedback('a'), 2);
    await cached.invalidateWorkspaceCache();
    assert.equal(await cached.assignmentFeedback('a'), 3);
    queryService.clear();
});

test('expired results refresh and failed reads are not cached as empty work', async () => {
    let reads = 0;
    const { cached, queryService } = harness({ getResults: async () => {
        if (++reads === 1) throw new Error('offline');
        return reads;
    } }, { staleTime: 0 });
    await assert.rejects(cached.getResults('a'), /offline/);
    assert.equal(await cached.getResults('a'), 2);
    assert.equal(await cached.getResults('a'), 3);
    queryService.clear();
});

test('stable metadata and details outlive results and note saves but invalidate on refresh', async context => {
    context.mock.timers.enable({apis:['Date'], now:Date.now()});
    const reads = {getResults:0, getRoster:0, listAssignments:0, readAssignment:0};
    const repository = Object.fromEntries(Object.keys(reads).map(name => [name, async () => ++reads[name]]));
    repository.saveStudentFeedback = async () => ({revision:2});
    const {cached, queryService} = harness(repository);
    try {
        const read = () => Promise.all(Object.keys(reads).map(name => cached[name]('a')));
        await read();
        assert.deepEqual(reads, {getResults:1,getRoster:1,listAssignments:1,readAssignment:1});
        context.mock.timers.tick(31_000);
        await read();
        assert.deepEqual(reads, {getResults:2,getRoster:1,listAssignments:1,readAssignment:1});
        context.mock.timers.tick(270_000);
        await read();
        assert.deepEqual(reads, {getResults:3,getRoster:2,listAssignments:2,readAssignment:1});
        context.mock.timers.tick(600_000);
        await read();
        assert.deepEqual(reads, {getResults:4,getRoster:3,listAssignments:3,readAssignment:2});
        await cached.saveStudentFeedback({assignmentId:'a'});
        await read();
        assert.deepEqual(reads, {getResults:4,getRoster:3,listAssignments:3,readAssignment:2});
        await cached.invalidateWorkspaceCache();
        await read();
        assert.deepEqual(reads, {getResults:5,getRoster:4,listAssignments:4,readAssignment:3});
    } finally { queryService.clear(); }
});

test('stable details remain retained throughout their longer freshness window', async () => {
    const requests = [];
    const cached = createTeacherWorkspaceCache({repository:{readAssignment:async () => ({})},getAccountId:() => 'teacher-one',
        queryService:{ensure:async options => { requests.push(options); return {}; }}});
    await cached.readAssignment('a');
    assert.equal(requests[0].staleTime, 15 * 60_000);
    assert.ok(requests[0].gcTime >= requests[0].staleTime);
});

test('late account or school results cannot be delivered to a new session', async () => {
    for (const change of ['account', 'school']) {
        let release;
        const { cached, queryService, account } = harness({ getRoster: async () => new Promise(resolve => { release = resolve; }) });
        const pending = cached.getRoster('a');
        if (change === 'account') account('teacher-two');
        else schoolContext.clear();
        release([{ studentId: 'private' }]);
        await assert.rejects(pending);
        queryService.clear();
    }
});

test('a save cancels older in-flight feedback reads before reloading current notes', async () => {
    let release, reads = 0;
    const { cached, queryService } = harness({
        assignmentFeedback: async () => ++reads === 1 ? new Promise(resolve => { release = resolve; }) : ['updated'],
        saveStudentFeedback: async () => ({ revision: 2 })
    });
    const pending = cached.assignmentFeedback('a');
    const rejected = assert.rejects(pending);
    await cached.saveStudentFeedback({ assignmentId: 'a' });
    release(['old']);
    await rejected;
    assert.deepEqual(await cached.assignmentFeedback('a'), ['updated']);
    queryService.clear();
});
