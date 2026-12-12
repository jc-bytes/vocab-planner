import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';

const mode = process.argv[2] ?? '--inventory';
assert.ok(
    ['--inventory', '--catalog'].includes(mode),
    'Use --inventory or --catalog. psql uses the PG* environment variables or SPARKS_TEST_DB_CONTAINER.'
);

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
    where p.prokind = 'f' and n.nspname in ('sparks', 'private', 'public')
      and not exists (select from pg_depend d
                       where d.classid = 'pg_proc'::regclass and d.objid = p.oid and d.deptype = 'e');
    `
], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }));
assert.ok(routines.length > 0, 'Connected database has no Sparks functions.');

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

const sourceFiles = ['js', 'join', 'view-models', 'view-results'].flatMap(directory => {
    const root = new URL('../' + directory + '/', import.meta.url);
    return readdirSync(root, { recursive: true })
        .filter(file => /\.(js|html)$/.test(file) && !file.startsWith('games/'))
        .sort()
        .map(file => [directory + '/' + file, readFileSync(new URL(file, root), 'utf8')]);
});

const callable = routines.filter(routine =>
    (routine.schema === 'sparks' || routine.schema === 'public') && (routine.anon || routine.authenticated)
);
const lines = [
    'schema\tsignature\towner\tanon\tauthenticated\tliteral_js_references',
    ...callable.map(routine => {
        const references = sourceFiles.filter(([, source]) =>
            source.includes("'" + routine.name + "'") || source.includes('"' + routine.name + '"')
            || source.includes('/rpc/' + routine.name + "'") || source.includes('/rpc/' + routine.name + '"')
        );
        return [
            routine.schema,
            routine.signature,
            routine.owner,
            routine.anon,
            routine.authenticated,
            references.map(([file]) => file).join(', ') || '-'
        ].join('\t');
    })
];
process.stdout.write(lines.join('\n') + '\n');
