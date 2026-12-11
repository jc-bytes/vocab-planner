import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { QuizDraftCloudStore } from '../js/teacherQuizCloudStore.js';
import { readOwnedQuizDrafts, saveOwnedQuizDraft, makeQuizVersion } from '../js/teacherQuizDraftStore.js';

const draft = (id = 'one') => ({ quizId: id, vocabKey: 'technology:one', updatedAt: 1,
    vocabSet: { id: 'one', name: 'Vocabulary', words: [{ word: 'Model', definition: 'A representation.' }] },
    state: { meta: { title: 'Quiz' }, quizSections: [], questions: [{ id: 'q1', prompt: 'Original' }] } });

function fixture(rows = []) {
    const memory = new Map(), statuses = [], saves = [];
    const storage = { getItem: key => memory.get(key) || null, setItem: (key, value) => memory.set(key, value) };
    const key = value => `${value}:teacher:school`;
    const repository = { list: async () => structuredClone(rows), save: async (value, revision) => {
        saves.push({ draft: structuredClone(value), revision });
        return { revision: revision + 1 };
    } };
    let current = true;
    const store = new QuizDraftCloudStore({ storage, getOwnedStorageKey: key, repository,
        isCurrent: () => current, onStatus: (...status) => statuses.push(status) });
    return { store, storage, key, repository, statuses, saves,
        records: () => readOwnedQuizDrafts(storage, key), put: value => saveOwnedQuizDraft(storage, key, value),
        dispose() { current = false; store.dispose(); } };
}

test('account load restores drafts and versions into an empty browser', async () => {
    const original = draft();
    const copy = makeQuizVersion(original, [original], 'two');
    const harness = fixture([{ quiz_id: 'one', draft: original, revision: 4 }, { quiz_id: 'two', draft: copy, revision: 2 }]);
    try {
        await harness.store.load();
        assert.equal(harness.records().length, 2);
        assert.equal(harness.records().find(record => record.quizId === 'two').versionName, 'Version B');
        assert.equal(harness.records()[0].pendingSync, false);
        assert.equal(harness.saves.length, 0);
    } finally { harness.dispose(); }
});

test('existing browser drafts migrate to account storage without changing questions', async () => {
    const harness = fixture();
    try {
        harness.put(draft());
        await harness.store.load();
        await harness.store.flush();
        assert.equal(harness.saves[0].revision, 0);
        assert.deepEqual(harness.saves[0].draft.state, draft().state);
        assert.equal(harness.records()[0].cloudRevision, 1);
        assert.equal(harness.records()[0].pendingSync, false);
    } finally { harness.dispose(); }
});

test('offline edits stay local and retry saves them after reconnection', async () => {
    const harness = fixture();
    try {
        harness.repository.list = async () => { throw new Error('Offline'); };
        const local = { ...draft(), pendingSync: true };
        harness.put(local);
        harness.store.queue(local);
        await harness.store.flush();
        assert.equal(harness.saves.length, 0);
        assert.deepEqual(harness.records()[0].state, local.state);
        harness.repository.list = async () => [];
        await harness.store.retry();
        assert.equal(harness.saves.length, 1);
        assert.equal(harness.records()[0].pendingSync, false);
    } finally { harness.dispose(); }
});

test('remote conflicts preserve local changes without overwriting account data', async () => {
    const harness = fixture([{ quiz_id: 'one', draft: draft(), revision: 3 }]);
    try {
        const local = { ...draft(), cloudRevision: 2, pendingSync: true };
        local.state.meta.title = 'Offline changes';
        harness.put(local);
        await harness.store.load();
        await harness.store.flush();
        assert.equal(harness.saves.length, 0);
        assert.equal(harness.records()[0].state.meta.title, 'Offline changes');
        assert.ok(harness.statuses.some(([status]) => status === 'conflict'));
        const copy = makeQuizVersion(harness.records()[0], harness.records(), 'new-version');
        harness.put({ ...copy, pendingSync: true });
        harness.store.queue(copy);
        await harness.store.flush();
        assert.equal(harness.saves[0].draft.quizId, 'new-version');
        assert.equal(harness.saves[0].revision, 0);
    } finally { harness.dispose(); }
});

test('queued edits during an account save use its new revision and preserve latest content', async () => {
    const harness = fixture();
    try {
        await harness.store.load();
        let release;
        harness.repository.save = async (value, revision) => {
            harness.saves.push({ draft: structuredClone(value), revision });
            if (harness.saves.length === 1) await new Promise(resolve => { release = resolve; });
            return { revision: revision + 1 };
        };
        const first = { ...draft(), pendingSync: true };
        harness.put(first);
        harness.store.queue(first);
        const saving = harness.store.flush();
        await new Promise(resolve => setImmediate(resolve));
        const second = structuredClone(first);
        second.state.meta.title = 'Latest edit';
        harness.put(second);
        harness.store.queue(second);
        release();
        await saving;
        assert.deepEqual(harness.saves.map(save => save.revision), [0, 1]);
        assert.equal(harness.records()[0].state.meta.title, 'Latest edit');
        assert.equal(harness.records()[0].cloudRevision, 2);
    } finally { harness.dispose(); }
});

test('late account loads cannot copy data into a changed account or school', async () => {
    const harness = fixture();
    let release;
    harness.repository.list = () => new Promise(resolve => { release = resolve; });
    const loading = harness.store.load();
    harness.dispose();
    release([{ quiz_id: 'one', draft: draft(), revision: 1 }]);
    await loading;
    assert.deepEqual(harness.records(), []);
});

test('versions are deep independent copies with unique family labels', () => {
    const original = draft();
    const second = makeQuizVersion(original, [original], 'two');
    const third = makeQuizVersion(second, [original, second], 'three');
    assert.equal(second.versionName, 'Version B');
    assert.equal(third.versionName, 'Version C');
    assert.equal(third.rootQuizId, original.quizId);
    assert.equal(third.state.meta.title, 'Quiz · Version C');
    second.state.questions[0].prompt = 'Changed';
    assert.equal(original.state.questions[0].prompt, 'Original');
    assert.equal(third.state.questions[0].prompt, 'Original');
});

test('Postgres quiz storage enforces teacher ownership, school access and optimistic revisions', async context => {
    const modulePath = process.env.SPARKS_PGLITE_MODULE;
    if (!modulePath) { context.skip('Set SPARKS_PGLITE_MODULE for isolated Postgres acceptance.'); return; }
    const { PGlite } = await import(modulePath);
    const db = new PGlite();
    const school = '00000000-0000-0000-0000-000000000001';
    const actor = '00000000-0000-0000-0000-000000000002';
    try {
        await db.exec(`create role anon; create role authenticated; create schema private; create schema auth;
            create table public.schools(id uuid primary key); create table auth.users(id uuid primary key);
            create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('test.actor',true),'')::uuid$$;
            create function private.can_edit_school_library(id uuid) returns boolean language sql stable as $$select current_setting('test.school',true)=id::text$$;
            grant usage on schema auth,private to authenticated;
            grant execute on function auth.uid(),private.can_edit_school_library(uuid) to authenticated;
            insert into public.schools values('${school}'); insert into auth.users values('${actor}'),('00000000-0000-0000-0000-000000000003');`);
        await db.exec(await readFile(new URL('../supabase/migrations/20261116010000_teacher_quiz_versions.sql', import.meta.url), 'utf8'));
        await db.exec(`set role authenticated; set test.actor='${actor}'; set test.school='${school}';`);
        const save = (record, revision = 0, schoolId = school) => db.query('select * from public.save_teacher_quiz_draft_v1($1::uuid,$2,$3::jsonb,$4)', [schoolId, record.quizId, JSON.stringify(record), revision]);
        assert.equal((await save(draft())).rows[0].revision, 1);
        assert.equal((await save(draft(), 1)).rows[0].revision, 2);
        await assert.rejects(save(draft(), 1), /changed on another device/);
        await assert.rejects(save({ ...draft('bad'), state: {} }), /Invalid quiz/);
        await assert.rejects(db.exec(`update public.teacher_quiz_drafts set revision=99`), /permission denied/);
        await assert.rejects(db.exec(`insert into public.teacher_quiz_drafts select * from public.teacher_quiz_drafts`), /permission denied/);
        assert.equal((await db.query('select * from public.teacher_quiz_drafts')).rows.length, 1);
        await db.exec(`set test.actor='00000000-0000-0000-0000-000000000003';`);
        assert.equal((await db.query('select * from public.teacher_quiz_drafts')).rows.length, 0);
        assert.equal((await save(draft())).rows[0].revision, 1);
        await db.exec(`set test.school='00000000-0000-0000-0000-000000000004';`);
        assert.equal((await db.query('select * from public.teacher_quiz_drafts')).rows.length, 0);
        await assert.rejects(save(draft(), 1), /unavailable/);
        await db.exec(`set test.school='${school}'; set test.actor='';`);
        await assert.rejects(save(draft('anonymous')), /unavailable/);
    } finally { await db.close(); }
});
