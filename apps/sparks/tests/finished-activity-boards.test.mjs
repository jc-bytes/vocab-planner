import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createLearningPostgres } from './helpers/learningPostgres.mjs';

test('sharing finished boards preserves independent student resume and teacher evidence', async t => {
    const { db } = await createLearningPostgres();
    t.after(() => db.close());
    await db.exec(await readFile(new URL('../supabase/tests/finished_activity_boards.sql', import.meta.url), 'utf8'));
});
