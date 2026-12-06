import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const container = process.env.SPARKS_TEST_DB_CONTAINER;
assert.match(container || '', /^supabase_db_sparks_.*validation$/, 'Use an explicitly named local Sparks validation container');

async function sql(query) {
    const { stdout } = await exec('docker', ['exec', container, 'psql', '-U', 'postgres',
        '-d', 'postgres', '-XqAt', '-v', 'ON_ERROR_STOP=1', '-c', query]);
    return stdout.trim();
}

const student = randomUUID();
const email = `${student}@compact-coins.invalid`;
const token = randomUUID();
const eventId = randomUUID();
const awardId = randomUUID();
const arcade = (functionName, game = 'snake') =>
    `select public.${functionName}('${student}','${eventId}','${game}','original-device')`;

async function asStudent(query) {
    return JSON.parse(await sql(`begin; set local role authenticated;
        set local request.jwt.claim.sub='${student}'; ${query}; commit;`));
}

try {
    await sql(`select public.issue_auth_user_provisioning_ticket('${email}','${token}');
        insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data)
        values('${student}','${email}',now(),'{"provisioning_token":"${token}"}');
        select private.ensure_student_progress_summary_v3('${student}');
        select private.ensure_arcade_time_wallet_v1('${student}');
        update public.student_arcade_time set available_seconds=120 where user_id='${student}';`);
    const initial = await asStudent('select public.get_own_student_progress_v2()');
    assert.equal(initial.canClaimWelcomeBonus, true);
    assert.equal(Object.hasOwn(initial, 'coinHistory'), false);
    const claims = await Promise.all(Array.from({length: 2}, () =>
        asStudent(`select public.claim_student_welcome_bonus_v2('${awardId}','first-device')`)));
    assert.deepEqual(claims.map(reply => reply.coins), [100, 100]);

    assert.equal((await asStudent('select public.get_own_student_progress_v2()')).canClaimWelcomeBonus, false);
    await sql(`update public.student_progress_summary set coins=0 where user_id='${student}'`);
    assert.equal((await asStudent('select public.get_own_student_progress_v2()')).canClaimWelcomeBonus, false);
    await sql(`update public.student_progress_summary set coins=100 where user_id='${student}'`);

    const purchase = 'start_student_arcade_minute_owned_v1';
    const recover = 'recover_student_arcade_minute_owned_v1';
    const purchases = await Promise.all(Array.from({length: 2}, () => asStudent(arcade(purchase))));
    const cost = purchases[0].coinCost;
    assert.ok(Number.isInteger(cost) && cost > 0);
    for (const reply of purchases) {
        assert.equal(reply.coinCost, cost);
        assert.equal(reply.coinWallet.coins, 100 - cost);
        assert.equal(reply.arcadeTime.availableSeconds, 60);
    }

    await sql(`delete from private.student_progress_event_receipts where user_id='${student}' and event_id='${eventId}';`);
    const recovered = await asStudent(arcade(recover));
    assert.equal(recovered.receiptFound, true);
    assert.equal(recovered.purchase.coinCost, cost);
    assert.deepEqual(await asStudent(arcade(purchase)), recovered.purchase);
    await assert.rejects(asStudent(arcade(recover, 'pong')), /different request/);
    assert.equal(await sql(`select coins||':'||available_seconds||':'||(
        select count(*) from private.processed_coin_actions where user_id='${student}')
        from public.student_progress_summary join public.student_arcade_time using(user_id)
        where user_id='${student}';`), `${100 - cost}:60:2`);
    console.log('Concurrent award and purchase replays, expired receipt recovery and mismatched replay passed.');
} finally {
    await sql(`delete from private.student_progress_event_receipts where user_id='${student}';
        delete from auth.users where id='${student}';`);
}
