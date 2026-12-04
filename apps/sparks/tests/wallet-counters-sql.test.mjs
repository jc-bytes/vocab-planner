import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import test from 'node:test';
import { createLearningPostgres } from './helpers/learningPostgres.mjs';

const migrations = new URL('../supabase/migrations/', import.meta.url);
const migration = (await readdir(migrations)).find(name => name.endsWith('_type_student_wallet_counters.sql'));
const students = {
    owner: '64000000-0000-4000-8000-000000000011',
    other: '64000000-0000-4000-8000-000000000022',
};
const teacher = '64000000-0000-4000-8000-000000000033';

test('wallet counters migrate existing balances and preserve wallet operations and old replies', async t => {
    const { db } = await createLearningPostgres({ beforeMigration: migration });
    t.after(() => db.close());
    const query = async (sql, args = []) => (await db.query(sql, args)).rows;
    const rpc = async (sql, args) => (await query(sql, args))[0].result;
    const signIn = async id => {
        await db.exec('reset role');
        await query("select set_config('request.jwt.claim.sub', $1, false)", [id]);
        await db.exec('set role authenticated');
    };
    const spend = (event, amount) => rpc(
        "select public.spend_student_coins_v2($1,$2,'game','Local test','wallet-device') as result", [event, amount]
    );
    const snapshot = () => rpc('select public.get_own_student_progress_summary_v2() as result');

    await db.exec(`
        grant usage on schema auth to authenticated;
        alter table auth.users disable trigger user;
        create table public.wallet_test_broadcast(event text);
        create or replace function realtime.send(jsonb,text,text,boolean) returns void
        language sql as $$ insert into public.wallet_test_broadcast values ($2); $$;
    `);
    for (const [label, id] of Object.entries(students)) {
        const email = `wallet-${label}@example.invalid`;
        await query('insert into auth.users(id,email) values ($1,$2)', [id, email]);
        await query("insert into public.profiles(user_id,email,role) values ($1,$2,'student')", [id, email]);
    }
    const teacherEmail = 'wallet-teacher@example.invalid';
    await query('insert into auth.users(id,email) values ($1,$2)', [teacher, teacherEmail]);
    await query('insert into public.teacher_allowlist(email,active) values ($1,true)', [teacherEmail]);
    await query("insert into public.profiles(user_id,email,role) values ($1,$2,'teacher') on conflict (user_id) do update set role=excluded.role, email=excluded.email", [teacher, teacherEmail]);
    await query('update public.student_progress_summary set coins=45, coin_data=$2 where user_id=$1', [
        students.owner, { balance: 45, giftCoins: 11, totalEarned: 55, totalSpent: 16, totalGifted: 6 },
    ]);
    await signIn(students.owner);
    const receipt = await spend('pre-upgrade-spend', 5);
    const before = await snapshot();
    assert.deepEqual(before.coinData, { balance: 40, giftCoins: 11, totalEarned: 55, totalSpent: 21, totalGifted: 6 });
    await db.exec('reset role');
    const historyBefore = await query('select * from public.student_coin_ledger order by id');
    await db.exec('truncate public.wallet_test_broadcast');
    await db.exec(await readFile(new URL(migration, migrations), 'utf8'));

    assert.deepEqual(await query('select * from public.wallet_test_broadcast'), []);
    assert.deepEqual(await query('select * from public.student_coin_ledger order by id'), historyBefore);
    assert.deepEqual(await query(`
        select coins, gift_coins, total_coins_earned, total_coins_spent, total_coins_gifted
        from public.student_progress_summary where user_id=$1
    `, [students.owner]), [{
        coins: 40, gift_coins: 11, total_coins_earned: 55, total_coins_spent: 21, total_coins_gifted: 6,
    }]);
    assert.deepEqual(await query(`
        select column_name from information_schema.columns
        where table_schema='public' and table_name='student_progress_summary' and column_name='coin_data'
    `), []);

    await signIn(students.owner);
    assert.deepEqual(await snapshot(), before);
    assert.deepEqual(await spend('pre-upgrade-spend', 5), receipt);
    assert.equal((await spend('post-upgrade-spend', 3)).coins, 37);
    const acceptance = "select public.accept_student_gift_coins_v2('accept-existing-gift','wallet-device') as result";
    const accepted = await rpc(acceptance);
    assert.deepEqual(await rpc(acceptance), accepted);
    assert.deepEqual(accepted.coinData, { balance: 48, giftCoins: 0, totalEarned: 55, totalSpent: 24, totalGifted: 17 });

    await db.exec('reset role');
    await query("insert into public.app_settings(key,value) values ('gamification','{\"exchangeRate\":10}') on conflict (key) do update set value=excluded.value");
    await query('select private.ensure_arcade_time_wallet_v1($1)', [students.owner]);
    await query('update public.student_arcade_time set available_seconds=120 where user_id=$1', [students.owner]);
    await signIn(students.owner);
    const purchase = "select public.start_student_arcade_minute_owned_v1($1,'wallet-arcade','snake','wallet-device') as result";
    const paid = await rpc(purchase, [students.owner]);
    assert.equal(paid.coinCost, 10);
    assert.equal(paid.coinWallet.coins, 38);
    assert.equal(paid.arcadeTime.availableSeconds, 60);
    assert.deepEqual(await rpc(purchase, [students.owner]), paid);
    assert.equal((await snapshot()).coinData.totalSpent, 34);
    const recovered = await rpc(
        "select public.recover_student_arcade_minute_owned_v1($1,'wallet-arcade','snake','wallet-device') as result",
        [students.owner]
    );
    assert.equal(recovered.receiptFound, true);
    assert.deepEqual(recovered.purchase, paid);
    assert.deepEqual(await query('select user_id from public.student_progress_summary'), [{ user_id: students.owner }]);

    await signIn(students.other);
    const welcome = "select public.claim_student_welcome_bonus_v2('post-upgrade-welcome','wallet-device') as result";
    const welcomed = await rpc(welcome);
    assert.deepEqual(welcomed.coinData, { balance: 100, giftCoins: 0, totalEarned: 100, totalSpent: 0, totalGifted: 0 });
    assert.deepEqual(await rpc(welcome), welcomed);
    await signIn(teacher);
    const gift = "select private.gift_student_coins_v2('post-upgrade-gift',$1,13,'Local gift') as result";
    await assert.rejects(rpc(gift, [students.other]), error => error.code === '42501');
    await db.exec('reset role');
    const sent = await rpc(gift, [students.other]);
    assert.equal(sent.coins, 100);
    assert.equal(sent.coinData.giftCoins, 13);
    assert.deepEqual(await rpc(gift, [students.other]), sent);
    assert.deepEqual(await query('select event_type, amount from public.student_coin_ledger order by id'), [
        { event_type: 'spend', amount: -5 },
        { event_type: 'spend', amount: -3 },
        { event_type: 'accept_gift', amount: 11 },
        { event_type: 'spend', amount: -10 },
        { event_type: 'welcome', amount: 100 },
        { event_type: 'gift', amount: 13 },
    ]);
});
