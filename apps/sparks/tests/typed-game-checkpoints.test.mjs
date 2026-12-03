import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createLearningPostgres } from './helpers/learningPostgres.mjs';

test('typed checkpoints reconstruct exactly after edits, source corrections and teacher review', async t => {
    const { db } = await createLearningPostgres();
    t.after(() => db.close());
    for (const game of ['matching','fill_in','flashcards']) {
        await db.exec(await readFile(new URL('../supabase/tests/compact_'+game+'_checkpoints.sql',import.meta.url),'utf8'));
    }
});
