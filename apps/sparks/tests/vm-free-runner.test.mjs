import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import {
    EXCLUSIVE_VM_FREE_CHECKS,
    parseRunnerArgs,
    partitionChecks,
    runCheckBatch
} from '../scripts/lib/parallelCheckRunner.mjs';
import { selectVmFreeChecks } from '../scripts/lib/testInventory.mjs';

test('parseRunnerArgs handles concurrency, serial, filter, bail, and rejects invalid input', () => {
    assert.deepEqual(parseRunnerArgs(['--serial'], {}), { concurrency: 1, filter: '', bail: false });
    assert.deepEqual(parseRunnerArgs(['--concurrency=6', '--filter=teacher', '--bail'], {}), {
        concurrency: 6,
        filter: 'teacher',
        bail: true
    });
    assert.equal(parseRunnerArgs([], { SPARKS_CHECK_CONCURRENCY: '3' }).concurrency, 3);
    assert.throws(() => parseRunnerArgs(['--concurrency=0'], {}), RangeError);
    assert.throws(() => parseRunnerArgs(['--bogus'], {}), /Unknown runner argument/);
});

test('runCheckBatch enforces concurrency limit and isolates exclusive checks from parallel workers', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    let exclusiveOverlap = false;

    const batch = await runCheckBatch(
        ['a.mjs', 'b.mjs', 'exclusive.mjs', 'c.mjs', 'd.mjs', 'e.mjs'],
        {
            concurrency: 2,
            exclusiveList: ['exclusive.mjs'],
            execute: async (scriptPath, { exclusive }) => {
                inFlight += 1;
                maxInFlight = Math.max(maxInFlight, inFlight);
                if (exclusive && inFlight > 1) exclusiveOverlap = true;
                await new Promise(resolve => setTimeout(resolve, 15));
                inFlight -= 1;
                return { scriptPath, code: 0, durationMs: 15, output: '' };
            }
        }
    );

    assert.equal(batch.passed, 6);
    assert.equal(batch.failed, 0);
    assert.equal(maxInFlight, 2);
    assert.equal(exclusiveOverlap, false);
    assert.equal(batch.results.at(-1).scriptPath, 'exclusive.mjs');
});

test('runCheckBatch respects bail and reports failures accurately', async () => {
    const ran = [];
    const batch = await runCheckBatch(['ok.mjs', 'fail.mjs', 'skipped.mjs'], {
        concurrency: 1,
        bail: true,
        exclusiveList: [],
        execute: async scriptPath => {
            ran.push(scriptPath);
            return {
                scriptPath,
                code: scriptPath === 'fail.mjs' ? 1 : 0,
                durationMs: 5,
                output: scriptPath === 'fail.mjs' ? 'boom' : ''
            };
        }
    });

    assert.deepEqual(ran, ['ok.mjs', 'fail.mjs']);
    assert.equal(batch.passed, 1);
    assert.equal(batch.failed, 1);
    assert.equal(batch.failures[0].scriptPath, 'fail.mjs');
});

test('all VM-free checks have unique default HTTP server ports so parallel runs never collide', async () => {
    const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
    const paths = selectVmFreeChecks(pkg.scripts['test:checks'].split(' && ')).map(c => c.slice('node '.length));
    const { parallel, exclusive } = partitionChecks(paths, EXCLUSIVE_VM_FREE_CHECKS);
    assert.ok(parallel.length > 50);
    assert.deepEqual(exclusive, EXCLUSIVE_VM_FREE_CHECKS);

    const portOwners = new Map();
    for (const rel of parallel) {
        const source = await readFile(new URL(`../${rel}`, import.meta.url), 'utf8');
        const ports = new Set();
        for (const match of source.matchAll(/(?:_PORT\s*\|\|\s*|const\s+port\s*=\s*Number\([^)]*\|\|\s*|const\s+port\s*=\s*)(\d{4,5})\b/g)) {
            ports.add(match[1]);
        }
        for (const port of ports) {
            if (!portOwners.has(port)) portOwners.set(port, []);
            portOwners.get(port).push(rel);
        }
    }

    const collisions = [...portOwners.entries()]
        .filter(([, owners]) => owners.length > 1)
        .map(([port, owners]) => `port ${port}: ${owners.join(', ')}`);
    assert.deepEqual(collisions, [], `Duplicate VM-free default ports found:\n${collisions.join('\n')}`);
});
