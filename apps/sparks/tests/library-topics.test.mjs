import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { normalizeLibraryTopics, materialTopicRecord, libraryTopicOptions, matchesLibraryTopic, libraryTopicGroups } from '../js/teacherLibraryTopicModel.js';
import { showLibraryTopicCovers } from '../js/teacherLibraryTopicView.js';
import { compareBaselines } from '../scripts/library-preservation-baseline.mjs';

test('topics filter stable material identities without grade or calendar gates', () => {
    const records = [{ vocabulary_id: 'one', topics: ['Spreadsheets', 'Data'] }, { spark_id: 'one', topics: ['Safety'] },
        { vocabulary_id: 'two', topics: ['data'] }, { vocabulary_id: 'hidden', topics: ['Other'] }];
    assert.deepEqual(normalizeLibraryTopics([' Data ', 'data', '', 'Safety']), ['Data', 'Safety']);
    assert.deepEqual(libraryTopicOptions(records, 'vocabulary', ['one', 'two']), ['Data', 'Spreadsheets']);
    assert.equal(materialTopicRecord(records, 'spark', 'one').topics[0], 'Safety');
    assert.equal(matchesLibraryTopic(materialTopicRecord(records, 'vocabulary', 'one'), 'DATA'), true);
    assert.equal(matchesLibraryTopic(undefined, '__unsorted__'), true);
    assert.equal(matchesLibraryTopic(records[0], '__unsorted__'), false);
    assert.equal(matchesLibraryTopic(undefined, ''), true);
    assert.equal(matchesLibraryTopic(undefined, '__all__'), true);
});

test('topic covers count overlapping topics once per material and keep unsorted work accessible', () => {
    const items = [{ topics: ['Data', 'data', 'Python'] }, { topics: ['DATA'] }, { topics: [] }];
    assert.deepEqual(libraryTopicGroups(items, item => item), [
        { topic: 'Data', label: 'Data', count: 2 }, { topic: 'Python', label: 'Python', count: 1 },
        { topic: '__unsorted__', label: 'Unsorted', count: 1 }, { topic: '__all__', label: 'All materials', count: 3 }
    ]);
    assert.deepEqual(libraryTopicGroups([], item => item), []);
    assert.equal(showLibraryTopicCovers({}, true, ['Data']), true);
    assert.equal(showLibraryTopicCovers({ query: 'cells' }, true, ['Data']), false);
    assert.equal(showLibraryTopicCovers({ topic: '__all__' }, true, ['Data']), false);
    assert.equal(showLibraryTopicCovers({}, false, ['Data']), false);
    assert.equal(showLibraryTopicCovers({}, true, []), false);
});

test('baseline comparison rejects lost, changed, added and incompletely captured progress', () => {
    const baseline = { complete: true, tables: { progress: { student1: 'hash1' } }, reports: [{ complete: 13, required: 17 }], displayCode: { renderer: 'same' } };
    assert.equal(compareBaselines(baseline, structuredClone(baseline)).unchanged, true);
    for (const mutation of [next => { delete next.tables.progress.student1; }, next => { next.tables.progress.student1 = 'reset'; },
        next => { next.tables.progress.student2 = 'added'; }, next => { next.reports[0].complete = 0; }, next => { next.displayCode.renderer = 'changed'; }]) {
        const next = structuredClone(baseline); mutation(next);
        assert.equal(compareBaselines(baseline, next).unchanged, false);
    }
    assert.throws(() => compareBaselines(baseline, { ...baseline, complete: false }), /incomplete/);
});

test('topic migration adds independent metadata without mutating assigned or student content', async () => {
    const sql = await readFile(new URL('../supabase/migrations/20261114220000_teacher_library_topics.sql', import.meta.url), 'utf8');
    assert.doesNotMatch(sql, /(?:update|delete from|insert into|alter table)\s+(?:public|private)\.(?:vocabularies|weekly_sparks|class_assignments|class_material_versions|student_\w+|scores)\b/i);
    assert.match(sql, /enable row level security/i);
    assert.match(sql, /material_school is distinct from p_school_id/);
    assert.match(sql, /coalesce\(result.revision,0\) <> p_expected_revision/);
    assert.match(sql, /grant select on public.library_material_topics to authenticated/);
});

test('topic persistence validates permissions, revisions and preserves foreign material rows', async context => {
    const modulePath = process.env.SPARKS_PGLITE_MODULE;
    if (!modulePath) { context.skip('Set SPARKS_PGLITE_MODULE to run isolated Postgres policy acceptance.'); return; }
    const { PGlite } = await import(modulePath);
    const db = new PGlite();
    try {
        await db.exec(`create role anon; create role authenticated; create schema private;
            create table public.schools(id uuid primary key);
            create table public.vocabularies(id text primary key,school_id uuid,words jsonb,content_revision integer);
            create table public.weekly_sparks(id text primary key,school_id uuid,questions jsonb);
            create function private.can_edit_school_library(id uuid) returns boolean language sql stable as
                $$select current_setting('test.allowed_school',true)=id::text$$;
            grant usage on schema private to authenticated;
            grant execute on function private.can_edit_school_library(uuid) to authenticated;
            insert into public.schools values('00000000-0000-0000-0000-000000000001'),('00000000-0000-0000-0000-000000000002');
            insert into public.vocabularies values('words','00000000-0000-0000-0000-000000000001','[{"word":"cell"}]',4),
                ('foreign','00000000-0000-0000-0000-000000000002','[]',1);
            insert into public.weekly_sparks values('question','00000000-0000-0000-0000-000000000001','[{"id":"q1"}]');`);
        await db.exec(await readFile(new URL('../supabase/migrations/20261114220000_teacher_library_topics.sql', import.meta.url), 'utf8'));
        const before = (await db.query('select to_jsonb(v) as content from public.vocabularies v order by id')).rows;
        await db.exec(`set role authenticated; set test.allowed_school='00000000-0000-0000-0000-000000000001';`);
        const save = (kind, id, topics, revision) => db.query(`select * from public.save_library_topics_v1($1::uuid,$2,$3,$4::text[],$5)`,
            ['00000000-0000-0000-0000-000000000001', kind, id, topics, revision]);
        const saved = await save('vocabulary', 'words', ['Data'], 0);
        assert.equal(saved.rows[0].revision, 1);
        assert.equal((await save('spark', 'question', ['Data'], 0)).rows[0].revision, 1);
        assert.equal((await save('vocabulary', 'words', ['Tables'], 1)).rows[0].revision, 2);
        await assert.rejects(save('vocabulary', 'words', ['Reset'], 1), /changed elsewhere/);
        await assert.rejects(save('vocabulary', 'foreign', ['Data'], 0), /unavailable/);
        await assert.rejects(save('vocabulary', 'words', ['Data', 'data'], 2), /duplicate/);
        await assert.rejects(save('vocabulary', 'words', [''], 2), /characters/);
        await assert.rejects(db.exec(`update public.library_material_topics set topics='{}'`), /permission denied/);
        assert.equal((await db.query('select * from public.library_material_topics')).rows.length, 2);
        await db.exec(`set test.allowed_school='00000000-0000-0000-0000-000000000002';`);
        assert.equal((await db.query('select * from public.library_material_topics')).rows.length, 0);
        await assert.rejects(save('vocabulary', 'words', ['Data'], 2), /unavailable/);
        await db.exec('reset role');
        assert.deepEqual((await db.query('select to_jsonb(v) as content from public.vocabularies v order by id')).rows, before);
    } finally { await db.close(); }
});
