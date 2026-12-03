import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import {createLearningPostgres} from './helpers/learningPostgres.mjs';

test('migrating timed answers preserves exact old replies, owner boundaries and independent retention',async t=>{
    const dir=new URL('../supabase/migrations/',import.meta.url);
    const migration=(await readdir(dir)).find(n=>n.endsWith('_own_submitted_timed_answers.sql'));
    assert.ok(migration);
    const {db}=await createLearningPostgres({beforeMigration:migration});t.after(()=>db.close());
    const [student,other,school,revision,oldOp,archive,archiveOp,orphan,orphanOp,short,shortOp]=Array.from({length:11},()=>crypto.randomUUID());
    const val=async (q,params=[]) => (await db.query(q,params)).rows[0]?.v;
    const replay=op=>val("select encode(jsonb_send(private.learning_receipt_v1($1,$2,'writing','original')),'hex') v",[student,op]);
    await db.exec(`alter table auth.users disable trigger user;
      insert into auth.users(id) values('${student}'),('${other}');
      alter table auth.users enable trigger user;
      insert into public.profiles(user_id,email) values('${other}','timed-teacher@example.invalid'),('${student}','timed-student@example.invalid');
      insert into public.schools(id,name) values('${school}','Isolated writing school');
      insert into public.teacher_subjects(id,owner_id,school_id,name) values('${school}','${other}','${school}','Robotics');
      insert into public.weekly_sparks(id,school_id,teacher_subject_id) values('writing-source','${school}','${school}')`);
    for (const [op,rev,extra] of [[oldOp,revision,false],[archiveOp,archive,false],[orphanOp,orphan,true],[shortOp,short,false]]) {
        // Legacy extra fields and the numeric spellings in them must survive.
        await db.query(`insert into private.learning_result_receipts(user_id,operation_id,kind,request_hash,accepted_revision,response)
            values($1,$2,'writing','original',2,jsonb_build_object('status','saved','writingRevisionId',$3::text,'legacyRevision',2,
                'responses',jsonb_build_object('q','A fictional new answer.')) || case when $4 then '{"old":[1.00,2],"legacyRevision":2.00}'::jsonb else '{}' end)`,[student,op,rev,extra]);
    }
    const addOld=async(rev,op,inline)=>db.query(`insert into private.learning_result_writing_revisions(id,user_id,context_key,spark_id,content_version,responses,receipt_operation_id)
      values($1,$2,'source','writing-source','1',$3,$4)`,[rev,student,inline?{q:'A fictional new answer.'}:{},inline?null:op]);
    await addOld(revision,oldOp,false); await addOld(short,shortOp,true);
    await db.query('insert into private.prepared_answer_archives(writing_id,user_id,receipt_operation_id) values($1,$2,$3)',[archive,student,archiveOp]);
    const ops=[oldOp,archiveOp,orphanOp,shortOp];
    const before=await Promise.all(ops.map(replay));
    await db.exec(await readFile(new URL(migration,dir),'utf8'));
    assert.deepEqual(await Promise.all(ops.map(replay)),before);
    assert.equal(await val("select count(*)::int v from private.learning_result_receipts where kind='writing' and response?'responses'"),0);
    assert.equal(await val('select count(*)::int v from private.submitted_timed_answers'),4);
    assert.equal(await val('select count(*)::int v from private.learning_result_writing_revisions where answer_id is not null and responses=\'{}\''),2);
    assert.equal(await val("select has_table_privilege('authenticated','private.submitted_timed_answers','select') v"),false);
    await assert.rejects(db.query("insert into private.prepared_answer_archives(writing_id,user_id,answer_id) values(gen_random_uuid(),$1,$2)",[other,archiveOp]),/foreign key/);
    await assert.rejects(db.query("truncate private.submitted_timed_answers cascade"),/scoped deletes|protected|TRUNCATE/i);
    await db.query("delete from private.learning_result_receipts where user_id=$1 and operation_id=any($2::uuid[])",[student,ops]);
    assert.equal(await val('select count(*)::int v from private.submitted_timed_answers'),3);
    assert.deepEqual(await val('select private.learning_writing_answers_v1(w) v from private.learning_result_writing_revisions w where id=$1',[revision]),{q:'A fictional new answer.'});
    assert.deepEqual(await val('select b.answers v from private.prepared_answer_archives a join private.submitted_timed_answers b on b.user_id=a.user_id and b.id=a.answer_id where a.writing_id=$1',[archive]),{q:'A fictional new answer.'});
    await db.query('delete from private.prepared_answer_archives where writing_id=$1',[archive]);
    await db.query('delete from private.learning_result_writing_revisions where user_id=$1',[student]);
    assert.equal(await val('select count(*)::int v from private.submitted_timed_answers'),0);
});
