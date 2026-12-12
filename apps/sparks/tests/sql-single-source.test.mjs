import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const APP_ROOT = fileURLToPath(new URL('..', import.meta.url));
const MIGRATIONS_DIR = join(APP_ROOT, 'supabase', 'migrations');
const JS_ROOT = join(APP_ROOT, 'js');

function listJsFiles(dir) {
    const out = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
            if (entry.name === 'games') continue;
            out.push(...listJsFiles(full));
        } else if (entry.isFile() && entry.name.endsWith('.js')) {
            out.push(full);
        }
    }
    return out;
}

function readV2MigrationsSql() {
    const files = readdirSync(MIGRATIONS_DIR)
        .filter(name => name.endsWith('.sql') && name >= '20261211000000')
        .sort();
    assert.ok(files.length > 0, 'Expected Sparks v2 migrations under supabase/migrations/');
    return files.map(name => readFileSync(join(MIGRATIONS_DIR, name), 'utf8')).join('\n');
}

test('supabase/migrations is the single source of truth without duplicate SQL snapshot folders', () => {
    assert.equal(
        existsSync(join(APP_ROOT, 'supabase', 'v2')),
        false,
        'Do not reintroduce supabase/v2/; define all schema and RPC changes in supabase/migrations/.'
    );
    assert.equal(
        existsSync(join(APP_ROOT, 'supabase', 'current')),
        false,
        'Do not reintroduce stale supabase/current/ SQL dumps; inspect live functions via scripts/check-database-function-contracts.mjs.'
    );
});

test('every sparks v2_* RPC referenced in js/ is defined in supabase/migrations/', () => {
    const sql = readV2MigrationsSql();
    const definedRpcs = new Set();
    for (const match of sql.matchAll(/create\s+(?:or\s+replace\s+)?function\s+sparks\.(v2_[a-z0-9_]+)\s*\(/gi)) {
        definedRpcs.add(match[1].toLowerCase());
    }
    assert.ok(definedRpcs.size > 0, 'Expected sparks.v2_* function definitions in migrations');

    const missing = [];
    for (const file of listJsFiles(JS_ROOT)) {
        const source = readFileSync(file, 'utf8');
        for (const match of source.matchAll(/['"](v2_[a-z0-9_]+)['"]/g)) {
            const rpc = match[1];
            if (!definedRpcs.has(rpc)) {
                missing.push(`${rpc} (${file.slice(APP_ROOT.length)})`);
            }
        }
    }
    assert.deepEqual(
        missing,
        [],
        `Client references v2_* RPCs missing from supabase/migrations/: ${missing.join(', ')}`
    );
});

test('every sparks v_* view queried via .from() in js/ is defined in supabase/migrations/', () => {
    const sql = readV2MigrationsSql();
    const definedViews = new Set();
    for (const match of sql.matchAll(/create\s+(?:or\s+replace\s+)?view\s+sparks\.(v_[a-z0-9_]+)/gi)) {
        definedViews.add(match[1].toLowerCase());
    }
    assert.ok(definedViews.size > 0, 'Expected sparks.v_* view definitions in migrations');

    const missing = [];
    for (const file of listJsFiles(JS_ROOT)) {
        const source = readFileSync(file, 'utf8');
        for (const match of source.matchAll(/\.from\(\s*['"](v_[a-z0-9_]+)['"]\s*\)/g)) {
            const view = match[1];
            if (!definedViews.has(view)) {
                missing.push(`${view} (${file.slice(APP_ROOT.length)})`);
            }
        }
    }
    assert.deepEqual(
        missing,
        [],
        `Client queries v_* views missing from supabase/migrations/: ${missing.join(', ')}`
    );
});

test('verify-and-benchmark-v2.mjs has no hardcoded personal filesystem paths', () => {
    const source = readFileSync(join(APP_ROOT, 'scripts', 'verify-and-benchmark-v2.mjs'), 'utf8');
    assert.doesNotMatch(source, /\/Users\//, 'Use SPARKS_V2_BACKUP_PATH instead of a hardcoded home path');
});
