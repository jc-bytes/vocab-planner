import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {createLearningPostgres} from './helpers/learningPostgres.mjs';

const migration = '20261202054942_share_frozen_learning_writing_answers.sql';

test('writing revision and receipt allocation includes the cost of shared-answer pointers and indexes', async t => {
 const {db} = await createLearningPostgres({beforeMigration: migration});
 try {
  // Insert an actual inline revision on the old schema. Capture its heap tuple
  // identity so the upgrade proves that existing large answers are untouched.
  await db.exec(`
   create temp table archived_context as select gen_random_uuid() as owner,gen_random_uuid() as school;
   alter table auth.users disable trigger user;
   insert into auth.users(id) select owner from archived_context;
   alter table auth.users enable trigger user;
   insert into public.schools(id,name) select school,'Synthetic archive' from archived_context;
   insert into public.profiles(user_id,email) select owner,'archive@example.invalid' from archived_context;
   insert into public.teacher_subjects(id,owner_id,school_id,name) select school,owner,school,'Reading' from archived_context;
   insert into public.weekly_sparks(id,school_id,teacher_subject_id) select 'archive',school,school from archived_context;
   insert into private.learning_result_writing_revisions(id,user_id,context_key,spark_id,content_version,responses)
    select gen_random_uuid(),owner,'fixture','archive','v1',jsonb_build_object('written',repeat('Historical writing. ',20)) from archived_context`);
  const archivedTuple = async () => (await db.query(`select xmin::text,ctid::text,pg_relation_filenode(tableoid) as heap,responses
   from private.learning_result_writing_revisions where spark_id='archive'`)).rows[0];
  const oldTuple = await archivedTuple();
  // Same rows, timestamps and real column/index definitions on either side.
  // The temporary copies omit foreign keys so no user or school records are needed.
  for (const version of ['original', 'compact']) {
   if (version === 'compact') {
    await db.exec(await readFile(new URL('../supabase/migrations/' + migration, import.meta.url), 'utf8'));
   }
   await db.exec(`
    create temp table ${version}_revisions (like private.learning_result_writing_revisions including all);
    create temp table ${version}_receipts (like private.learning_result_receipts including all)`);
  }
  assert.deepEqual(await archivedTuple(),oldTuple);
  const archived=(await db.query(`select w.receipt_operation_id,private.learning_writing_answers_v1(w) as answers
   from private.learning_result_writing_revisions w where w.spark_id='archive'`)).rows[0];
  assert.deepEqual(archived,{receipt_operation_id:null,answers:oldTuple.responses});
  await db.exec(`
   create temp table fixture as
   select n,md5('id/'||n)::uuid as id,md5('owner/'||n)::uuid as owner,md5('operation/'||n)::uuid as operation,
    jsonb_build_object('written',case when n<=40 then 'A short synthetic answer.'
     else (select string_agg(md5(n::text||'/'||part::text),' ' order by part) from generate_series(1,32) part)
     end) as answers from generate_series(1,200) n;
   insert into original_receipts(user_id,operation_id,kind,request_hash,accepted_revision,response)
    select owner,operation,'writing',repeat('0',64),n,
     jsonb_build_object('status','saved','writingRevisionId',id,'responses',answers,'legacyRevision',n)
    from fixture order by n;
   insert into compact_receipts select * from original_receipts;
   insert into original_revisions(id,user_id,context_key,spark_id,content_version,responses)
    select id,owner,'fixture','reading',repeat('0',64),answers from fixture order by n;
   insert into compact_revisions(id,user_id,context_key,spark_id,content_version,responses,created_at,receipt_operation_id)
    select r.id,r.user_id,r.context_key,r.spark_id,r.content_version,
     case when pg_column_size(r.responses)>128 then '{}'::jsonb else r.responses end,r.created_at,
     case when pg_column_size(r.responses)>128 then f.operation end
    from original_revisions r join fixture f using(id) order by f.n`);
  const [row] = (await db.query(`
   select pg_total_relation_size('original_revisions')::int as original_revisions,
    pg_total_relation_size('compact_revisions')::int as compact_revisions,
    pg_total_relation_size('original_receipts')::int as original_receipts,
    pg_total_relation_size('compact_receipts')::int as compact_receipts,
    count(c.receipt_operation_id)::int as shared,
    count(*) filter(where o.responses=coalesce(r.response->'responses',c.responses))::int as identical
   from compact_revisions c join original_revisions o using(id)
   left join compact_receipts r on r.user_id=c.user_id and r.operation_id=c.receipt_operation_id`)).rows;
  assert.equal(row.shared,160);
  assert.equal(row.identical,200);
  const originalBytes = row.original_revisions + row.original_receipts;
  const compactBytes = row.compact_revisions + row.compact_receipts;
  assert.ok(compactBytes < originalBytes, `combined bytes ${originalBytes} -> ${compactBytes}`);
  t.diagnostic(`200 synthetic writing saves, 40 short and 160 with 1,055 ASCII answer bytes. Revision and receipt tables with TOAST and indexes: ${originalBytes} -> ${compactBytes} bytes. Revisions: ${row.original_revisions} -> ${row.compact_revisions} bytes.`);
 } finally {
  await db.close();
 }
});
