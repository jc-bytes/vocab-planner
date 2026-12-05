import assert from 'node:assert/strict';
import test from 'node:test';
import { createLearningPostgres } from './helpers/learningPostgres.mjs';

test('daily cleanup jobs target existing student tables after all migrations', async t => {
    const { db } = await createLearningPostgres();
    t.after(() => db.close());
    const { rows } = await db.query(
        "select jobname, schedule, command from cron.job where jobname like 'sparks-daily-%cleanup' order by jobname"
    );
    assert.ok(rows.some(job => job.jobname === 'sparks-daily-class-writing-cleanup'));
    assert.ok(rows.some(job => job.jobname === 'sparks-daily-student-storage-cleanup'));
    const targets = new Set();
    for (const { schedule, command } of rows) {
        assert.match(schedule, /^\d+ \d+ \* \* \*$/);
        const match = /^vacuum\s*\(analyze,\s*skip_locked\)\s+([^;]+);?$/i.exec(command.trim());
        assert.ok(match);
        for (const name of match[1].split(',').map(name => name.trim())) {
            assert.match(name, /^(private|public)\.[a-z_0-9]+$/);
            assert.ok(!targets.has(name), 'Duplicate cleanup for ' + name);
            targets.add(name);
            const { rows: relations } = await db.query('select relkind from pg_class where oid=to_regclass($1)', [name]);
            assert.equal(relations[0]?.relkind, 'r', 'Cleanup needs a physical table at ' + name);
        }
        await db.exec(command);
    }
    for (const name of ['private.student_progress_event_receipts', 'private.activity_confirmation_markers', 'private.learning_reading_conflicts', 'private.processed_coin_actions', 'private.coin_welcome_recipients', 'private.class_draft_question_answers', 'private.submitted_timed_answers', 'private.student_activity_state']) {
        assert.ok(targets.has(name));
    }
    assert.ok(!targets.has('public.student_activity_state'), 'The public checkpoint name is a compatibility view');
});
