import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { bytes, canonical, extendHash } from '../js/learningResults/contract.js';
import { createLearningPostgres } from './helpers/learningPostgres.mjs';

const guardName = '20261201163253_check_learning_evidence_bytes.sql';
const compactName = '20261201163433_compact_learning_evidence.sql';
const migration = name => readFile(new URL('../supabase/migrations/' + name, import.meta.url), 'utf8');

test('populated evidence upgrade preserves the public recovery page and rejects divergent archives', async t => {
    const { db } = await createLearningPostgres({ beforeMigration: guardName });
    t.after(() => db.close());
    const owner = crypto.randomUUID(), school = crypto.randomUUID(), task = crypto.randomUUID();
    const preparation = crypto.randomUUID(), attempt = crypto.randomUUID();
    // A standalone Spark and its paired compatibility attempt, as on a replacement device.
    await db.exec(`alter table auth.users disable trigger user;
        insert into auth.users(id) values ('${owner}');
        alter table auth.users enable trigger user;
        insert into public.schools(id,name) values ('${school}','Evidence test school');
        insert into public.profiles(user_id,email) values ('${owner}','student@example.invalid');
        insert into public.school_memberships(school_id,user_id,grade) values ('${school}','${owner}','7');
        insert into public.school_member_roles(school_id,user_id,role) values ('${school}','${owner}','student');
        insert into public.teacher_subjects(id,owner_id,school_id,name) values ('${school}','${owner}','${school}','Technology');
        insert into public.weekly_sparks(id,school_id,teacher_subject_id) values ('reading','${school}','${school}');
        insert into private.learning_result_tasks(id,school_id,grade,content_set_id,activity_type,canonical_digest,task,creator_id)
        values ('${task}','${school}',7,'reading','reading-check',repeat('0',64),'{}','${owner}');
        insert into private.learning_result_preparations(id,user_id,task_id,context_key,unit_key,spark_id,target,target_source,manifest_hash,start_context)
        values ('${preparation}','${owner}','${task}','spark:reading','spark:reading','reading',80,'{}',repeat('0',64),'{}');
        begin;
        insert into private.learning_result_attempts(id,user_id,preparation_id,task_id,context_key,unit_key,spark_id,activity_type,compatibility_attempt_id,kind,target,schedule,seed,start_context,prefix_hash,state_hash)
        values ('${attempt}','${owner}','${preparation}','${task}','spark:reading','spark:reading','reading','reading-check','${attempt}','ranked_full',80,'[]',1,'{}',repeat('0',64),repeat('0',64));
        insert into private.student_activity_attempts(id,user_id,spark_id,unit_key,activity_type,record_protocol,learning_attempt_id)
        values ('${attempt}','${owner}','reading','spark:reading','reading-check','learning-results-v1','${attempt}');
        commit;`);
    await db.query("select set_config('request.jwt.claim.sub',$1,false)", [owner]);
    const event = { attemptId: attempt, sequence: 1, eventId: crypto.randomUUID(), type: 'draft',
        recordedMilliseconds: 12, draft: { text: 'revisión\n𐀀 "á"\\' } };
    const prefix = await extendHash('0'.repeat(64), [event]);
    const insert = `insert into private.learning_result_evidence(attempt_id,sequence,event_id,event_type,event,canonical_bytes,prefix_hash)
        values ($1,$2,$3,'draft',$4,convert_to($5,'UTF8'),$6)`;
    await db.query(insert, [attempt, 1, event.eventId, event, canonical(event), prefix]);
    await db.query('update private.learning_result_attempts set accepted_sequence=1,prefix_hash=$2 where id=$1', [attempt, prefix]);
    const recoveryPage = async () => (await db.query(
        'select public.get_student_learning_result_owned_v1($1,$2) as page',
        [owner, JSON.stringify({ attemptId: attempt, afterSequence: 0 })]
    )).rows[0].page;
    const original = await recoveryPage();
    assert.deepEqual(original.events, [event]);
    const mismatch = [attempt, 2, crypto.randomUUID(), event, '{}', prefix];
    await db.query(insert, mismatch);
    await db.exec(await migration(guardName));
    await assert.rejects(db.query(insert, [attempt, 3, crypto.randomUUID(), event, '{}', prefix]), /learning_evidence_bytes_match_payload/);
    const compact = await migration(compactName);
    await assert.rejects(db.exec(compact), /learning_evidence_bytes_match_payload/);
    await db.exec('rollback');
    assert.deepEqual((await db.query('select event from private.learning_result_evidence where sequence=2')).rows[0].event, event);
    await db.query('delete from private.learning_result_evidence where event_id=$1', [mismatch[2]]);
    await db.exec(compact);
    assert.deepEqual(await recoveryPage(), original);
    const [result] = (await db.query('select canonical_bytes,prefix_hash from private.learning_result_evidence where event_id=$1', [event.eventId])).rows;
    assert.deepEqual(new Uint8Array(result.canonical_bytes), bytes(event));
    assert.equal(result.prefix_hash, prefix);
    await assert.rejects(db.query(`insert into private.learning_result_evidence(attempt_id,sequence,event_id,event_type,canonical_bytes,prefix_hash)
        values ($1,2,$2,'draft',convert_to(repeat('x',16385),'UTF8'),$3)`, [attempt, crypto.randomUUID(), prefix]), /check constraint/);
});
