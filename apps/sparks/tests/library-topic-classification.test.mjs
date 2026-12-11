import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyLibraryMaterial } from '../scripts/lib/library-topic-classification.mjs';
import { buildTopicBackfillSql } from '../scripts/library-topic-backfill.mjs';
import { readFile } from 'node:fs/promises';

const material = { kind: 'vocabulary', id: 'original-id', school_id: 'school', owner_id: 'teacher', title: 'Cells and charts', content: [{ word: 'Cell' }] };

test('topic classification uses content, not grade, class, week or date', () => {
    for (const title of ['G6 T3 W02 - Cells and charts', 'Grade 9 IT Practice: March Week 2 - Cells and charts']) {
        assert.deepEqual(classifyLibraryMaterial({ ...material, title }), ['Spreadsheets']);
    }
    assert.deepEqual(classifyLibraryMaterial({ title: 'A reusable pool', content: [{ word: 'Phishing' }] }), ['Online safety']);
    assert.deepEqual(classifyLibraryMaterial({ title: 'Microcontrollers Are Tiny Computers' }), ['Physical computing']);
    assert.deepEqual(classifyLibraryMaterial({ title: 'New Vocabulary', content: [] }), []);
    assert.deepEqual(classifyLibraryMaterial({ title: 'Unknown material', content: [] }), []);
});

test('backfill SQL preserves existing labels, source identities and content', () => {
    const sql = buildTopicBackfillSql([material]);
    assert.match(sql, /begin transaction isolation level repeatable read/);
    assert.match(sql, /Material changed since topic review/);
    assert.match(sql, /if not exists \(select 1 from public.library_material_topics/);
    assert.match(sql, /save_library_topics_v1/);
    assert.match(sql, /'original-id',array\['Spreadsheets'\]::text\[\],0/);
    assert.doesNotMatch(sql, /\b(insert into|update|delete from|alter table|drop)\b/i);
    assert.throws(() => buildTopicBackfillSql([material, material]), /Duplicate/);
    assert.throws(() => buildTopicBackfillSql([{ ...material, kind: 'student' }]), /school-owned/);
    const escaped = buildTopicBackfillSql([{ ...material, title: "Student's charts", id: "it's-an-id" }]);
    assert.match(escaped, /Student''s charts/);
    assert.match(escaped, /it''s-an-id/);
    assert.match(buildTopicBackfillSql([{ ...material, title: '$backfill$ charts' }]), /do \$backfill_\$/);
});

test('backfill executes atomically, preserves teacher labels and never rewrites source rows', async context => {
    if (!process.env.SPARKS_PGLITE_MODULE) { context.skip('Set SPARKS_PGLITE_MODULE for isolated Postgres acceptance.'); return; }
    const { PGlite } = await import(process.env.SPARKS_PGLITE_MODULE);
    const db = new PGlite();
    const school = '00000000-0000-0000-0000-000000000001';
    const owner = '00000000-0000-0000-0000-000000000002';
    const records = ['one', 'two'].map(id => ({ ...material, id, school_id: school, owner_id: owner }));
    try {
        await db.exec(`create role anon; create role authenticated; create schema private;
            create table public.schools(id uuid primary key);
            create table public.vocabularies(id text primary key,school_id uuid,owner_id uuid,name text,words jsonb);
            create table public.weekly_sparks(id text primary key,school_id uuid,owner_id uuid,title text,spark_text text,question text);
            create function private.can_edit_school_library(id uuid) returns boolean language sql stable as
                $$select current_setting('request.jwt.claim.sub',true)='${owner}'$$;
            insert into public.schools values('${school}');`);
        await db.exec(await readFile(new URL('../supabase/migrations/20261114220000_teacher_library_topics.sql', import.meta.url), 'utf8'));
        for (const row of records) await db.query('insert into public.vocabularies values($1,$2,$3,$4,$5)',
            [row.id, school, owner, row.title, JSON.stringify(row.content)]);
        const before = (await db.query('select * from public.vocabularies order by id')).rows;
        const stale = records.map(row => row.id === 'two' ? { ...row, title: 'Stale charts' } : row);
        await assert.rejects(db.exec(buildTopicBackfillSql(stale)), /Material changed/);
        await db.exec('rollback');
        assert.equal((await db.query('select count(*) as total from public.library_material_topics')).rows[0].total, 0);
        await db.exec(buildTopicBackfillSql(records));
        await db.exec("update public.library_material_topics set topics=array['Teacher choice'] where vocabulary_id='one'");
        await db.exec(buildTopicBackfillSql(records));
        assert.deepEqual((await db.query("select topics from public.library_material_topics where vocabulary_id='one'")).rows[0].topics, ['Teacher choice']);
        assert.deepEqual((await db.query('select * from public.vocabularies order by id')).rows, before);
        assert.equal((await db.query('select count(*) as total from public.library_material_topics')).rows[0].total, 2);
    } finally { await db.close(); }
});
