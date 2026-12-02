import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createLearningPostgres } from './helpers/learningPostgres.mjs';

test('unit draft revisions retain recoverable work, respect enrollment and leave graded evidence intact', async t => {
    const { db } = await createLearningPostgres();
    t.after(() => db.close());
    // Supabase grants API roles access to auth.uid() in its managed auth schema.
    await db.exec('grant usage on schema auth to authenticated');
    const sql = await readFile(new URL('../supabase/tests/student_unit_drafts.sql', import.meta.url), 'utf8');
    await db.exec(sql);
});
