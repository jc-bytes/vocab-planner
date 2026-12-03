import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createLearningPostgres } from './helpers/learningPostgres.mjs';

test('capacity report runs read-only on the migrated schema and accounts for every bucket', async () => {
    const { db } = await createLearningPostgres();
    try {
        const owner = crypto.randomUUID();
        await db.exec('alter table auth.users disable trigger user');
        await db.query('insert into auth.users(id) values ($1)', [owner]);
        await db.exec("alter table auth.users enable trigger user; insert into public.vocabularies(id) values ('audit-vocab')");
        await db.query("insert into public.student_unit_progress(user_id,unit_key) values ($1,'audit-vocab')", [owner]);
        const frozen = (await db.query(`insert into private.student_activity_attempts
            (user_id,vocabulary_id,unit_key,activity_type,state_snapshot,details,finished_at)
            values ($1,'audit-vocab','audit-vocab','quiz','{"answer":1}','{"score":80}',now()),
                   ($1,'audit-vocab','audit-vocab','quiz','{"answer":2}','{"score":90}',now()) returning id`, [owner])).rows;
        await db.query(`insert into public.student_activity_state(user_id,unit_key,activity_type,state_data)
            values ($1,'audit-vocab','quiz','{"answer":2}')`, [owner]);
        await db.query(`insert into public.student_activity_progress(user_id,unit_key,activity_type,best_attempt_id,details)
            values ($1,'audit-vocab','quiz',$2,'{"score":90}')`, [owner, frozen[1].id]);
        await db.exec(`
            insert into storage.buckets(id, name) values ('audit-used', 'used'), ('audit-empty', 'empty');
            insert into storage.objects(bucket_id, name, metadata) values
                ('audit-used', 'one', '{"size":240}'), ('audit-used', 'two', '{"size":"10"}'),
                ('audit-used', 'unknown', '{}'), ('audit-used', 'invalid', '{"size":"?"}');
            begin read only;
        `);
        const sql = await readFile(new URL('../supabase/snippets/db_space_audit.sql', import.meta.url), 'utf8');
        const sections = await db.exec(sql);
        const [database, tables, buckets] = sections;
        assert.ok(Number(database.rows[0].database_bytes) > 0);
        assert.ok(tables.rows.some(row => row.schemaname === 'private' && row.relname === 'learning_result_receipts'));
        assert.ok(tables.rows.some(row => row.schemaname === 'private' && row.relname === 'student_activity_state'));
        const rows = sections.flatMap(section => section.rows);
        const scores = rows.find(row => Object.hasOwn(row, 'timed_results_linked_to_original_attempt'));
        assert.equal(Number(scores?.timed_results_linked_to_original_attempt), 0);
        const checkpoint = rows.find(row => row.item === 'activity states');
        const physical = (await db.query(`select count(*) as rows, coalesce(sum(pg_column_size(state_data)
            + coalesce(pg_column_size(checkpoint_parts),0) + coalesce(pg_column_size(checkpoint_edition),0)),0) as column_bytes
            from private.student_activity_state`)).rows[0];
        assert.deepEqual([checkpoint?.rows, checkpoint?.column_bytes], [physical.rows, physical.column_bytes]);
        const counts = new Map(buckets.rows.map(row => [row.bucket_id,
            [row.object_count, row.known_file_bytes, row.files_without_size].map(Number)]));
        assert.deepEqual(counts.get('audit-used'), [4, 250, 2]);
        assert.deepEqual(counts.get('audit-empty'), [0, 0, 0]);
        const overlaps = sections.at(-1).rows;
        assert.equal(overlaps.length, 2);
        assert.ok(overlaps.every(row => Number(row.matches) === 1 && Number(row.matching_column_bytes) > 0));
        await db.exec('rollback');
    } finally {
        await db.close();
    }
});
