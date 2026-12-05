import assert from 'node:assert/strict';
import test from 'node:test';
import { createLearningPostgres } from './helpers/learningPostgres.mjs';

test('aged activity retries acknowledge current progress without rerunning an old game', async t => {
    const { db } = await createLearningPostgres();
    t.after(() => db.close());
    const [owner, other, school, subject, classroom, version, assignment] =
        Array.from({ length: 7 }, () => crypto.randomUUID());
    const unit = 'assignment:' + assignment;
    const vocab = 'activity-marker-fixture';
    const receipts = 'private.student_progress_event_receipts';
    const markers = 'private.activity_confirmation_markers';
    const value = async (sql, params = []) => Object.values((await db.query(sql, params)).rows[0])[0];
    const auth = async (id, task) => {
        await db.query("select set_config('request.jwt.claim.sub',$1,false)", [id]);
        await db.exec('set role authenticated');
        try { return await task(); } finally { await db.exec('reset role'); }
    };
    await db.exec(`
        grant usage on schema auth to authenticated;
        alter table auth.users disable trigger user;
        insert into auth.users(id) values ('${owner}'),('${other}');
        alter table auth.users enable trigger user;
        insert into public.profiles(user_id,email) values ('${owner}','student@example.invalid'),('${other}','teacher@example.invalid');
        insert into public.schools(id,name) values ('${school}','Activity retry test');
        insert into public.school_memberships(school_id,user_id) values ('${school}','${owner}'),('${school}','${other}');
        insert into public.school_member_roles(school_id,user_id,role) values ('${school}','${owner}','student'),('${school}','${other}','teacher');
        insert into public.school_academic_years(school_id,year,label) values ('${school}',2026,'2026');
        insert into public.teacher_subjects(id,owner_id,school_id,name) values ('${subject}','${other}','${school}','Technology');
        insert into public.teaching_classes(id,owner_id,school_id,subject_id,name,school_year)
            values ('${classroom}','${other}','${school}','${subject}','Class',2026);
        insert into public.class_memberships(class_id,student_id,active) values ('${classroom}','${owner}',true);
        insert into public.subjects(slug,name) values ('activity-marker','Technology') on conflict do nothing;
        insert into public.vocabularies(id,name,owner_id,school_id,teacher_subject_id,subject_slug,words,grades)
            values ('${vocab}','Words','${other}','${school}','${subject}','activity-marker','[{"word":"Cell","definition":"Grid location"}]','{6}');
        insert into private.class_material_versions(id,owner_id,school_id,vocabulary_id,student_content,assessment_key)
            values ('${version}','${other}','${school}','${vocab}','{"words":[{"word":"Cell","definition":"Grid location","example":"Choose a cell."}],"activitySettings":{"requiredActivities":["flashcards"]}}','{}');
        insert into public.class_assignments(id,owner_id,school_id,class_id,version_id,title,kind,release_at,publication_key)
            values ('${assignment}','${other}','${school}','${classroom}','${version}','Words','vocabulary',now()-interval '1 hour',gen_random_uuid());
    `);
    const start = () => auth(owner, () => value("select public.start_student_activity_attempt($1,$2,'flashcards')", [unit, vocab]));
    const attempt = (await start()).attemptId;
    const save = (event, score, actor = owner, attemptId = attempt, finished = false) => auth(actor, () => value(`
        select public.submit_student_activity_progress_owned_v1($1,$2,$3,'{}','flashcards',$4,$5,$5,
            $6,'{}',$7,'{}','device',false,$8)`, [owner,event,unit,score,finished,JSON.stringify(finished
            ? {evidence:{totalCount:1,correctCount:1,attemptedCount:1,firstAttemptCorrectCount:1}} : {summary:'draft'}),
            JSON.stringify({resume:score}),attemptId]));
    const old = 'old-progress-event', newer = 'later-progress-event';
    const accepted = await save(old,20);
    assert.equal(accepted.activity.score,20);
    const nested = await value(`select 'activity-v2:'||request_hash from ${receipts} where user_id=$1 and event_id=$2`, [owner,old]);
    assert.equal((await save(newer,65)).activity.score,65);
    assert.deepEqual(await save(old,20),accepted);
    const untouched = await value(`select count(*) from ${receipts}`);
    const compact = async (n = 2000) => (await db.query('select * from private.maintain_aged_activity_confirmations($1)',[n])).rows[0];
    assert.equal(Number((await compact()).compacted),0);
    await db.query(`update ${receipts} set created_at=now()-interval '8 days' where user_id=$1 and event_id in ($2,$3)`,[owner,old,nested]);
    assert.equal(Number(await value("select private.prune_student_progress_operational_history(interval '7 days')")),0);
    assert.equal(Number((await compact(1)).compacted),1);
    assert.equal(Number(await value(`select count(*) from ${receipts} where user_id=$1 and event_id in ($2,$3)`,[owner,old,nested])),1);
    assert.equal(Number((await compact(1)).compacted),1);
    assert.equal(Number((await compact(1)).compacted),0);
    assert.equal(Number(await value(`select count(*) from ${receipts}`)),Number(untouched)-2);
    assert.equal(Number(await value(`select count(*) from ${markers}`)),2);

    const durable = () => value(`select jsonb_build_array(
        (select to_jsonb(s) from public.student_progress_summary s where user_id=$1),
        (select to_jsonb(p) from public.student_activity_progress p where user_id=$1 and unit_key=$2),
        (select jsonb_agg(to_jsonb(s) order by activity_type) from public.student_activity_state s where user_id=$1 and unit_key=$2),
        (select jsonb_agg(to_jsonb(a) order by id) from private.student_activity_attempts a where user_id=$1),
        (select count(*) from public.student_xp_events where user_id=$1),(select count(*) from private.processed_coin_actions where user_id=$1))`,[owner,unit]);
    let before = await durable();
    assert.equal((await save(old,20)).activity.score,65);
    await assert.rejects(save(old,21),/different request/);
    await assert.rejects(save(old,20,other),/owner does not match/);
    await assert.rejects(auth(owner, () => db.query(`select * from ${markers}`)),/permission denied/);
    await assert.rejects(auth(owner, () => compact()),/permission denied/);
    await assert.rejects(value('select private.get_student_progress_event_receipt($1,$2,$3,$4)',[owner,old,'arcade-minute-v1','0'.repeat(64)]),/different request/);
    assert.equal(await value('select private.get_student_progress_event_receipt($1,$2,$3,$4)',[other,old,'activity-progress-v3','0'.repeat(64)]),null);
    // The retained v2 event also carries its own, different request hash.
    const inner = await value("select private.submit_student_activity_progress_v2($1,$2,'{}','flashcards',20,false,$3,'{}','device',false,$4)",[nested,unit,'{"summary":"draft","evidence":{}}',attempt]);
    assert.equal(inner.activity.score,65);
    assert.deepEqual(await durable(),before);

    await db.query("update private.student_activity_attempts set started_at=now()-interval '8 days' where id=$1",[attempt]);
    const nextAttempt = (await start()).attemptId;
    assert.notEqual(nextAttempt,attempt);
    assert.equal(Number(await value('select count(*) from private.student_activity_attempts where id=$1',[attempt])),0);
    await db.query("update private.student_activity_attempts set started_at=now()-interval '2 minutes' where id=$1",[nextAttempt]);
    const completed = await save('new-completed-game',100,owner,nextAttempt,true);
    assert.equal(completed.activity.isComplete,true);
    assert.deepEqual(completed.activity.bestAttempt.state,{resume:100});
    // This fixture installs later progress as a database operator. The public read
    // view has no conflict index; application unit saves use the same private key.
    await db.query(`insert into private.student_activity_state(user_id,unit_key,activity_type,state_data)
         values ($1,$2,'flashcards','{"resume":"newest draft"}') on conflict(user_id,unit_key,activity_type)
         do update set state_data=excluded.state_data`,[owner,unit]);
    before = await durable();
    const replay = await save(old,20);
    assert.equal(replay.activity.score,100);
    assert.equal(replay.activity.bestAttempt.state,undefined);
    assert.equal(replay.totalXp,completed.totalXp);
    assert.equal(replay.coins,completed.coins);
    await assert.rejects(save(old,21),/different request/);
    await assert.rejects(save('unaccepted-old-attempt',20),/invalid/);
    assert.deepEqual(await durable(),before);
    await db.query('delete from public.student_activity_progress where user_id=$1 and unit_key=$2',[owner,unit]);
    const fallback = await save(old,20);
    assert.ok(fallback.units[unit]);
    assert.deepEqual(fallback.units[unit].states.flashcards,{resume:'newest draft'});
    await db.query(`update ${markers} set created_at=now()-interval '91 days'`);
    assert.equal(Number((await compact(1)).expired),1);
    assert.equal(Number((await compact(1)).expired),1);
    await assert.rejects(save(old,20),/invalid/);
});
