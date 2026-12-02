import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createLearningPostgres } from './helpers/learningPostgres.mjs';

test('frozen activity metrics survive migration, score corrections and nonstandard clients', async t => {
    const migration = '20261202054855_store_derived_attempt_metrics_once.sql';
    const { db } = await createLearningPostgres({ beforeMigration: migration });
    t.after(() => db.close());
    const owner = crypto.randomUUID();
    await db.exec('alter table auth.users disable trigger user');
    await db.query('insert into auth.users(id) values ($1)', [owner]);
    await db.exec("alter table auth.users enable trigger user; insert into public.vocabularies(id) values ('metric-test')");
    const insert = async (metrics, correct = 2, attempted = 3, label = 'Selection accuracy') =>
        (await db.query(`insert into private.student_activity_attempts(user_id, vocabulary_id, unit_key, activity_type,
            correct_actions, attempted_actions, metric_label, metrics, state_snapshot, details, finished_at)
            values ($1,'metric-test','metric-test','matching',$2,$3,$4,$5::jsonb,'{"round":2}','{"evidence":{"pairs":2}}',now()) returning id`,
        [owner, correct, attempted, label, metrics])).rows[0].id;
    const read = async id => (await db.query(`select metrics is null as shared,
        private.student_activity_attempt_json(a)::text as attempt from private.student_activity_attempts a where id=$1`,
    [id])).rows[0];
    const counts = '{"correctActions":2,"attemptedActions":3}';
    const original = await insert(counts);
    const before = await read(original);
    await db.exec(await readFile(new URL('../supabase/migrations/' + migration, import.meta.url), 'utf8'));
    assert.deepEqual(await read(original), before);

    for (const [json, correct, attempted, share] of [
        [counts, 2, 3, true], ['{"metricLabel":"Selection accuracy"}', null, null, true],
        ['{"attemptedActions":3,"correctActions":2.00}', 2, 3, false],
        ['{"correctActions":"2","attemptedActions":3}', 2, 3, false],
        ['{"correctActions":1,"attemptedActions":3}', 2, 3, false],
        ['{"correctActions":2,"attemptedActions":3,"source":"device"}', 2, 3, false],
        ['{"metricLabel":"Another label"}', null, null, false], ['{}', 2, 3, false]
    ]) {
        const id = await insert(json, correct, attempted);
        const {shared, attempt} = await read(id);
        assert.equal(shared, share, json);
        const {rows: [check]} = await db.query("select ($1::jsonb->'metrics')::text=$2::jsonb::text as exact", [attempt, json]);
        assert.equal(check.exact, true, json);
        assert.deepEqual(JSON.parse(attempt).state, {round: 2});
        assert.deepEqual(JSON.parse(attempt).details, {evidence: {pairs: 2}});
        await db.query('update private.student_activity_attempts set correct_actions=1, attempted_actions=4,metric_label=$1 where id=$2', ['Corrected', id]);
        const corrected = JSON.parse((await read(id)).attempt);
        assert.equal(corrected.correctActions, 1);
        assert.deepEqual(corrected.metrics, JSON.parse(json));
    }
    // Ordinary runs start without counts and receive all fields in the finishing update.
    const pending = await insert('{}', null, null, null);
    await db.query(`update private.student_activity_attempts set correct_actions=2,attempted_actions=3,
        metric_label='Accuracy',metrics=$1::jsonb where id=$2`, [counts, pending]);
    assert.equal((await read(pending)).shared, true);
});
