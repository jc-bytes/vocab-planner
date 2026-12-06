import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';

const mode = process.argv[2] ?? '--check';
assert.ok(['--check', '--write', '--catalog'].includes(mode),
    'Use --check, --write or --catalog. psql uses the PG* environment variables.');

const container = process.env.SPARKS_TEST_DB_CONTAINER;
const command = container ? 'docker' : 'psql';
const prefix = container ? ['exec', container, 'psql', '-U', 'postgres', '-d', 'postgres'] : [];
const routines = JSON.parse(execFileSync(command, [...prefix,
    '-XqAt', '-v', 'ON_ERROR_STOP=1', '-c', `
    select coalesce(jsonb_agg(jsonb_build_object(
        'schema', n.nspname, 'name', p.proname,
        'signature', p.oid::regprocedure::text,
        'owner', pg_get_userbyid(p.proowner),
        'acl', coalesce((select jsonb_agg(entry::text order by entry::text)
                         from unnest(coalesce(p.proacl, acldefault('f', p.proowner))) entry), '[]'),
        'anon', has_function_privilege('anon', p.oid, 'execute'),
        'authenticated', has_function_privilege('authenticated', p.oid, 'execute'),
        'definition', pg_get_functiondef(p.oid)
    ) order by n.nspname, p.oid::regprocedure::text), '[]')
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where p.prokind = 'f' and n.nspname in ('private', 'public')
      and not exists (select from pg_depend d
                       where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e');
    `
], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }));
assert.ok(routines.length > 0, 'Connected database has no Sparks functions.');
// Keep generated files stable across PostgreSQL database collations.
for (const routine of routines) routine.acl.sort();
routines.sort((a, b) => {
    const left = a.schema + '\t' + a.signature;
    const right = b.schema + '\t' + b.signature;
    if (left < right) return -1;
    return Number(left > right);
});

if (mode === '--catalog') {
    process.stdout.write(JSON.stringify(routines, null, 2) + '\n');
    process.exit(0);
}

const walletAndProgress = new Set([
    'accept_student_gift_coins_v2',
    'apply_activity_progress_with_protocol_v1',
    'apply_learning_progress_rewards_v1',
    'can_claim_student_welcome_bonus_v1',
    'claim_student_welcome_bonus_v2',
    'find_processed_arcade_purchase_v1',
    'get_student_progress_event_receipt',
    'gift_student_coins_v2',
    'maintain_aged_activity_confirmations',
    'pack_coin_action_key_v1',
    'prune_student_progress_operational_history',
    'record_activity_result_with_protocol_v1',
    'record_coin_action_v1',
    'recover_student_arcade_minute_v1',
    'save_versioned_activity_progress_owned_v1',
    'spend_student_coins_v2',
    'start_student_arcade_minute_v1',
    'store_student_progress_event_receipt',
    'student_progress_snapshot_v2',
    'student_progress_wallet_v3',
    'submit_activity_with_protocol_v1'
]);

const definitions = routines.filter(routine =>
    routine.schema === 'private' && walletAndProgress.has(routine.name));
for (const name of walletAndProgress) {
    assert.ok(definitions.some(routine => routine.name === name), `Missing function ${name}`);
}

const sourceFiles = ['js', 'join', 'view-models', 'view-results'].flatMap(directory => {
    const root = new URL('../' + directory + '/', import.meta.url);
    return readdirSync(root, { recursive: true })
        .filter(file => /\.(js|html)$/.test(file) && !file.startsWith('games/'))
        .sort()
        .map(file => [directory + '/' + file, readFileSync(new URL(file, root), 'utf8')]);
});
const catalog = routines.filter(routine =>
    routine.schema === 'public' && (routine.anon || routine.authenticated));
const inventory = catalog.map(routine => {
    const references = sourceFiles.filter(([, source]) =>
        source.includes("'" + routine.name + "'") || source.includes('"' + routine.name + '"')
        || source.includes('/rpc/' + routine.name + "'") || source.includes('/rpc/' + routine.name + '"'));
    return [routine.signature, routine.owner, routine.anon, routine.authenticated,
        references.map(([file]) => file).join(', ') || '-'].join('\t');
});
function formatDefinitions(routinesToWrite) {
    return '-- Generated with scripts/check-database-function-contracts.mjs --write.\n'
        + '-- Reference for the effective functions. Apply changes through migrations.\n\n'
        + routinesToWrite.map(routine => `-- Owner: ${routine.owner} | ACL: ${routine.acl.join(', ')}\n`
            + routine.definition.trimEnd() + ';\n').join('\n');
}

const artifacts = {
    'wallet-and-progress.sql': formatDefinitions(definitions),
    'public-rpc.sql': formatDefinitions(catalog),
    'public-rpc-inventory.tsv': 'signature\towner\tanon\tauthenticated\tliteral_js_references\n'
        + inventory.join('\n') + '\n'
};

const directory = new URL('../supabase/current/', import.meta.url);
if (mode === '--write') mkdirSync(directory, { recursive: true });
for (const [name, content] of Object.entries(artifacts)) {
    const path = new URL(name, directory);
    if (mode === '--write') writeFileSync(path, content);
    else assert.ok(readFileSync(path, 'utf8') === content, `${name} differs from the database or the current JavaScript.\n`
        + 'Check the difference, then regenerate from a clean local migration replay.');
}
console.log(`${definitions.length} wallet and progress definitions and ${catalog.length} callable public functions.`);
