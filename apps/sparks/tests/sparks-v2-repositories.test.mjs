import test from 'node:test';
import assert from 'node:assert/strict';
import { createSparksV2Repositories } from '../js/services/v2Repositories.js';

function makeMockSupabase({ rpcResults = {}, viewResults = {} } = {}) {
    const log = [];
    const client = {
        schema(schemaName) {
            return {
                rpc(fnName, params) {
                    log.push({ type: 'rpc', schemaName, fnName, params });
                    return Promise.resolve({ data: rpcResults[fnName] ?? { ok: true }, error: null });
                },
                from(viewName) {
                    const ops = [];
                    const builder = {
                        select(...a) { ops.push(['select', a]); return builder; },
                        eq(k, v) { ops.push(['eq', k, v]); return builder; },
                        is(k, v) { ops.push(['is', k, v]); return builder; },
                        order(k, o) { ops.push(['order', k, o]); return builder; },
                        limit(n) { ops.push(['limit', n]); return builder; },
                        maybeSingle() { ops.push(['maybeSingle']); return builder; },
                        then(resolve, reject) {
                            log.push({ type: 'view', schemaName, viewName, ops });
                            return Promise.resolve({ data: viewResults[viewName] ?? [], error: null }).then(resolve, reject);
                        }
                    };
                    return builder;
                }
            };
        }
    };
    return { client, log };
}

test('v2Repositories queries zero-storage views and maps vocabulary/spark/leaderboard rows', async () => {
    const { client, log } = makeMockSupabase({
        viewResults: {
            v_vocabularies: [{ id: 'u1', name: 'Hardware', grades: ['6'], words: [{ word: 'CPU' }], content_revision: 2 }],
            v_weekly_sparks: [{ id: 's1', title: 'Binary', spark_text: '0 and 1', target_grades: ['7'], status: 'scheduled' }],
            v_scores: [{ user_id: 'u1', game_id: 'snake', score: 250, name: 'Ana', grade_level: 7 }],
        }
    });
    const repos = createSparksV2Repositories({
        getClient: async () => client,
        getSchoolId: () => 'school-1',
    });

    const vocabs = await repos.vocabulary.list();
    assert.equal(vocabs.length, 1);
    assert.equal(vocabs[0].name, 'Hardware');
    assert.equal(vocabs[0].contentRevision, 2);

    const sparks = await repos.sparks.list();
    assert.equal(sparks.length, 1);
    assert.equal(sparks[0].title, 'Binary');

    const top = await repos.leaderboard.listTop({ grade: '7', gameId: 'snake', limit: 5 });
    assert.equal(top[0].score, 250);
    assert.equal(log.every(entry => entry.schemaName === 'sparks'), true);
});

test('v2Repositories routes student progress, classroom grading, and wallet calls to sparks.* RPCs', async () => {
    const { client, log } = makeMockSupabase({
        rpcResults: {
            v2_get_own_summary: { coins: 100, totalXp: 25 },
            v2_save_unit_work: { status: 'saved', revision: 1 },
            v2_save_teacher_feedback: { revision: 1, note: 'Well done' },
            v2_start_arcade_minute: { replayed: false, coinCost: 10, arcadeSeconds: 540 },
        }
    });
    const repos = createSparksV2Repositories({
        getClient: async () => client,
        getSchoolId: () => 'school-1',
    });

    const summary = await repos.studentProgress.getSummary();
    assert.equal(summary.coins, 100);

    const work = await repos.studentProgress.saveUnitWork({ assignmentId: 'a1', expectedRevision: 0, workPatch: { wordHunt: {} } });
    assert.equal(work.status, 'saved');

    const fb = await repos.classroom.saveStudentFeedback({ assignmentId: 'a1', studentId: 's1', note: 'Well done' });
    assert.equal(fb.revision, 1);

    const arc = await repos.wallet.startArcadeMinute({ eventId: 'evt-12345678', gameId: 'snake', clientId: 'web' });
    assert.equal(arc.arcadeSeconds, 540);
    assert.equal(log.length, 4);
});
