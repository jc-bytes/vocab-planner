import assert from 'node:assert/strict';
import test from 'node:test';
import { createLearningPostgres } from './helpers/learningPostgres.mjs';

test('only current wallet and XP updates reach the private progress topic', async t => {
    const { db } = await createLearningPostgres();
    t.after(() => db.close());
    const owner = crypto.randomUUID();
    await db.exec(`
        create table messages_sent(payload jsonb, event text, topic text, private boolean);
        create or replace function realtime.send(jsonb,text,text,boolean) returns void
        language sql as $$ insert into public.messages_sent values ($1,$2,$3,$4); $$;
        alter table auth.users disable trigger user;
    `);
    await db.query('insert into auth.users(id) values ($1)', [owner]);
    await db.query('insert into public.student_progress_summary(user_id) values ($1)', [owner]);
    await db.query('update public.student_progress_summary set version=version+1, updated_at=now() where user_id=$1', [owner]);
    await db.query('update public.student_progress_summary set total_xp=1 where user_id=$1', [owner]);
    await db.query('update public.student_progress_summary set coins=2 where user_id=$1', [owner]);
    await db.query('update public.student_progress_summary set gift_coins=3 where user_id=$1', [owner]);
    const { user_id, coins, total_xp, version, created_at, updated_at } = (await db.query(
        'select to_jsonb(s) as record from public.student_progress_summary s where user_id=$1', [owner]
    )).rows[0].record;
    const latest = {
        user_id, coins, total_xp, version, created_at, updated_at,
        coin_data: { balance: 2, giftCoins: 3, totalEarned: 0, totalSpent: 0, totalGifted: 0 },
    };
    await db.query('delete from public.student_progress_summary where user_id=$1', [owner]);
    const messages = (await db.query('select * from messages_sent order by ctid')).rows;
    assert.deepEqual(messages.map(row => row.event), ['INSERT','UPDATE','UPDATE','UPDATE','DELETE']);
    for (const row of messages) {
        assert.equal(row.topic, 'student-progress:' + owner);
        assert.equal(row.private, true);
        assert.deepEqual(Object.keys(row.payload), ['record']);
    }
    assert.deepEqual(messages.at(-2).payload.record, latest);
    assert.equal(messages.at(-1).payload.record, null);
});
