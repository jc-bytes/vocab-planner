import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createLearningPostgres } from './helpers/learningPostgres.mjs';

test('Matching checkpoints reconstruct exactly after edits, source corrections and teacher review', async t => {
    const { db } = await createLearningPostgres();
    t.after(() => db.close());
    await db.exec(await readFile(new URL('../supabase/tests/compact_matching_checkpoints.sql',import.meta.url),'utf8'));
});
