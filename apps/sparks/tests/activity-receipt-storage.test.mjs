import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createLearningPostgres } from './helpers/learningPostgres.mjs';

const v2 = 'activity-progress-v2';
const v3 = 'activity-progress-v3';
const original = { activity: { score: 92, details: 'multibyte ñ '.repeat(64) }, xp: 28 };
const changed = { ...original, xp: 30 };
const hash = 'a'.repeat(64);
const oldHash = 'b'.repeat(64);
const inner = 'activity-v2:' + hash;
const batchFile = new URL('../supabase/snippets/compact_identical_activity_receipts.sql', import.meta.url);

test('activity retries reconstruct the frozen response after later saves and preserve unfamiliar shapes', async t => {
    const { db } = await createLearningPostgres();
    t.after(() => db.close());
    const owner = crypto.randomUUID();
    await db.exec('alter table auth.users disable trigger user');
    await db.query('insert into auth.users(id) values ($1)', [owner]);
    await db.exec('alter table auth.users enable trigger user');
    const stamp = '2026-12-01T10:00:00+00:00';
    const activity = { updatedAt: stamp, lastPlayed: stamp, lifetimeCorrect: 0, lifetimeAttempted: 0,
        masteredRuns: 0, finishedRuns: 0, details: { response: 'Respuesta ñ "☀"'.repeat(30), extra: [null, 1] } };
    const first = { userId: owner, coins: 14, coinData: { balance: 14 }, updatedAt: stamp, activity };
    const finished = { ...first, activity: { ...activity, finishedRuns: 1, lastPlayed: 'earlier', score: 95 } };
    const scaled = JSON.stringify(first).replace('"finishedRuns":0', '"finishedRuns":0.00');
    const save = (id, op, key, response) => db.query(
        'select private.store_student_progress_event_receipt($1,$2,$3,$4,$5::jsonb)::text = $5::jsonb::text as same',
        [owner, id, op, key, response]);
    const inspect = async (id, op, key, expected) => (await db.query(`
        select jsonb_typeof(response_data) as representation, response_event_id as reference,
               private.get_student_progress_event_receipt(user_id,event_id,$3,$4)::text = $5::jsonb::text as same
        from private.student_progress_event_receipts where user_id=$1 and event_id=$2`,
        [owner, id, op, key, expected])).rows[0];
    await db.exec('begin');
    assert.equal((await save(inner, v2, oldHash, JSON.stringify(first))).rows[0].same, true);
    await save('matching-outer', v3, hash, JSON.stringify(first));
    await save('finished-outer', v3, hash, JSON.stringify(finished));
    await save('scaled-outer', v3, hash, scaled);
    await db.exec('commit');
    assert.deepEqual(await inspect(inner, v2, oldHash, JSON.stringify(first)),
        { representation: 'string', reference: null, same: true });
    assert.deepEqual(await inspect('matching-outer', v3, hash, JSON.stringify(first)),
        { representation: 'object', reference: inner, same: true });
    assert.deepEqual(await inspect('finished-outer', v3, hash, JSON.stringify(finished)),
        { representation: 'string', reference: null, same: true });
    assert.deepEqual(await inspect('scaled-outer', v3, hash, scaled),
        { representation: 'object', reference: null, same: true });
    // Missing and null fields, mismatched owner or balance, and numeric precision can be significant.
    const { finishedRuns, ...missing } = activity;
    const fallback = [
        JSON.stringify({ ...first, activity: missing }),
        JSON.stringify({ ...first, coins: null }),
        JSON.stringify({ ...first, userId: crypto.randomUUID() })
    ];
    for (const [i, response] of fallback.entries()) {
        const id = 'fallback-' + i;
        await save(id, v3, hash, response);
        assert.deepEqual(await inspect(id, v3, hash, response),
            { representation: 'object', reference: null, same: true });
    }
    await save('other-operation', 'unit-work-v2', hash, JSON.stringify(first));
    assert.equal((await inspect('other-operation', 'unit-work-v2', hash, JSON.stringify(first))).representation, 'object');
    await assert.rejects(save('invalid-input', v2, hash, '"invalid"'), /must be an object/);
});

test('replay, backfill and expiry preserve each original activity response', async () => {
    const { db } = await createLearningPostgres();
    const owner = crypto.randomUUID(), other = crypto.randomUUID();
    const receipts = 'private.student_progress_event_receipts';
    const read = async (user, id, operation, fingerprint) =>
        (await db.query('select private.get_student_progress_event_receipt($1,$2,$3,$4) as value',
            [user, id, operation, fingerprint])).rows[0].value;
    const write = async (user, id, operation, fingerprint, response) =>
        (await db.query('select private.store_student_progress_event_receipt($1,$2,$3,$4,$5) as value',
            [user, id, operation, fingerprint, JSON.stringify(response)])).rows[0].value;
    try {
        await db.exec('alter table auth.users disable trigger user');
        await db.query('insert into auth.users(id) values ($1),($2)', [owner, other]);
        await db.exec('alter table auth.users enable trigger user');
        await db.exec('begin');
        await write(owner, inner, v2, oldHash, original);
        assert.deepEqual(await write(owner, 'outer-match', v3, hash, original), original);
        assert.deepEqual(await write(owner, 'outer-changed', v3, hash, changed), changed);
        await write(other, 'outer-other', v3, hash, original);
        await db.exec('commit');

        assert.deepEqual(await read(owner, inner, v2, oldHash), original);
        assert.deepEqual(await read(owner, 'outer-match', v3, hash), original);
        assert.deepEqual(await write(owner, 'outer-match', v3, hash, changed), original);
        assert.deepEqual(await read(owner, 'outer-changed', v3, hash), changed);
        await assert.rejects(read(owner, 'outer-match', v3, oldHash), /different request/);
        await assert.rejects(write(owner, 'outer-match', v2, oldHash, changed), /different request/);

        // A retry with the same payload but its own expiry must remain self-contained.
        await write(owner, 'outer-later', v3, hash, original);
        const shared = async () => (await db.query(`select event_id from ${receipts}
            where response_event_id is not null order by event_id`)).rows.map(r => r.event_id);
        assert.deepEqual(await shared(), ['outer-match']);
        await assert.rejects(db.query(`delete from ${receipts} where user_id=$1 and event_id=$2`, [owner, inner]),
            /foreign key constraint/);

        // Simulate the existing full-format row, then run the actual optional batch twice.
        await db.query(`update ${receipts} set response_event_id=null, response_data=$1 where event_id='outer-match'`,
            [JSON.stringify(original)]);
        const batch = await readFile(batchFile, 'utf8');
        assert.equal(Number((await db.query(batch)).rows[0].compacted_receipts), 1);
        assert.equal(Number((await db.query(batch)).rows[0].compacted_receipts), 0);
        assert.deepEqual(await read(owner, 'outer-match', v3, hash), original);
        assert.deepEqual(await read(other, 'outer-other', v3, hash), original);

        await db.exec(`update ${receipts} set created_at = now() - interval '91 days'
            where event_id in ('outer-match', 'activity-v2:${hash}');`);
        assert.equal(Number((await db.query('select private.prune_student_progress_operational_history() as n')).rows[0].n), 2);
        assert.deepEqual(await read(owner, 'outer-later', v3, hash), original);
        await db.query('delete from auth.users where id=$1', [owner]);
        assert.deepEqual(await read(other, 'outer-other', v3, hash), original);
    } finally {
        await db.close();
    }
});
