import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, writeFile, chmod, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readLocalSupabaseStatus } from '../scripts/lib/local-supabase-audit.mjs';

async function fixture(t, { auth = 'ready', database = 'ready', docker = 'ready' } = {}) {
    const requests = [];
    const server = http.createServer((request, response) => {
        requests.push({ path: request.url, method: request.method });
        const state = request.url.startsWith('/auth/') ? auth : database;
        if (state === 'held') return;
        response.writeHead(state === 'ready' ? 200 : 503, { 'content-type': 'application/json' });
        response.end('{}');
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const directory = await mkdtemp(join(tmpdir(), 'sparks-audit-readiness-'));
    const status = { API_URL: `http://127.0.0.1:${server.address().port}`, DB_URL: 'postgresql://127.0.0.1/postgres',
        SERVICE_ROLE_KEY: 'local-test-server-key', ANON_KEY: 'local-test-publishable-key' };
    const oldPath = process.env.PATH;
    for (const name of ['supabase', 'docker']) {
        const content = name === 'supabase' ? `process.stdout.write(${JSON.stringify(JSON.stringify(status))});`
            : docker === 'held' ? 'setTimeout(() => {}, 10000);' : 'process.stdout.write("local-test-engine");';
        const path = join(directory, name);
        await writeFile(path, `#!${process.execPath}\n${content}\n`); await chmod(path, 0o700);
    }
    process.env.PATH = `${directory}:${oldPath}`;
    t.after(async () => {
        process.env.PATH = oldPath;
        server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
        await rm(directory, { recursive: true, force: true });
    });
    return { requests, status };
}

test('local fixture setup checks Auth and database readiness without writing records', async t => {
    const { requests, status } = await fixture(t);
    assert.deepEqual(await readLocalSupabaseStatus({ startIfStopped: false, readinessTimeoutMs: 1000 }), status);
    assert.equal(requests.length, 2);
    assert.ok(requests.some(request => request.path === '/auth/v1/health'));
    assert.ok(requests.some(request => request.path.startsWith('/rest/v1/teacher_allowlist')));
    assert.ok(requests.every(request => ['GET', 'HEAD'].includes(request.method)));
});

test('a stalled VM fails before any Supabase fixture request', async t => {
    const { requests } = await fixture(t, { docker: 'held' });
    await assert.rejects(readLocalSupabaseStatus({ startIfStopped: false, readinessTimeoutMs: 1000 }), /Docker.*not responding/);
    assert.equal(requests.length, 0);
});

test('a held Auth endpoint produces a bounded infrastructure error without leaking keys', async t => {
    const { requests, status } = await fixture(t, { auth: 'held' });
    await assert.rejects(readLocalSupabaseStatus({ startIfStopped: false, readinessTimeoutMs: 1000 }), error => {
        assert.match(error.message, /local Supabase Auth.*not ready/i);
        assert.ok(!error.message.includes(status.SERVICE_ROLE_KEY)); return true;
    });
    assert.equal(requests.length, 1);
});

test('database readiness is required even when the Auth health endpoint is healthy', async t => {
    const { requests } = await fixture(t, { database: 'unavailable' });
    await assert.rejects(readLocalSupabaseStatus({ startIfStopped: false, readinessTimeoutMs: 1000 }), /local Supabase database.*not ready/i);
    assert.equal(requests.length, 2);
    assert.ok(requests.every(request => ['GET', 'HEAD'].includes(request.method)));
});
