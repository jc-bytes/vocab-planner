import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolveLocalDatabaseSource } from './lib/localDatabaseRehearsal.mjs';

// Copy definitions and ACLs only. All records and the database itself belong to
// this rehearsal; never apply the draft to a shared or hosted database.
const root = fileURLToPath(new URL('../', import.meta.url));
const source = resolveLocalDatabaseSource(readFileSync(new URL('../supabase/config.toml', import.meta.url), 'utf8'), process.env);
const database = `student_insight_rehearsal_${randomBytes(8).toString('hex')}`;
const docker = (args, input) => execFileSync('docker', args, {
    input, encoding: 'utf8', maxBuffer: 100 * 1024 * 1024, timeout: 60000, stdio: ['pipe', 'pipe', 'pipe']
});
const sql = (query, db = database, user = 'supabase_admin') => docker(['exec', '-i', source.container, 'sh', '-c',
    'PGPASSWORD="$POSTGRES_PASSWORD" psql -h 127.0.0.1 -U "$1" -X -qAt -v ON_ERROR_STOP=1 -d "$2"', 'rehearsal', user, db], query).trim();
const signature = 'public.teacher_class_completion_board_v1(uuid,uuid,integer,text,text,timestamptz,timestamptz,integer,integer,integer,integer)';
let created = false;
try {
    sql(`create database ${database} owner postgres;`, 'postgres'); created = true;
    const dump = docker(['exec', source.container, 'sh', '-c',
        'PGPASSWORD="$POSTGRES_PASSWORD" pg_dump -h 127.0.0.1 -U supabase_admin --schema-only --schema=public --schema=private --schema=auth --schema=storage --schema=realtime --schema=extensions "$1"', 'rehearsal', source.database]);
    sql('drop schema public; create schema extensions; create extension citext schema extensions; create extension pgcrypto schema extensions;');
    sql(dump.replace(/^CREATE SCHEMA extensions;$/m, ''));
    const owner = sql("select pg_get_userbyid(proowner) from pg_proc where oid='private.owns_teaching_class(uuid)'::regprocedure");
    if (!['postgres', 'supabase_admin'].includes(owner)) throw new Error('Unexpected local migration owner.');
    if (sql(`select to_regprocedure('${signature}') is not null`) !== 't') {
        const migrations = new URL('../supabase/migrations/', import.meta.url);
        const name = readdirSync(migrations).find(name => name.endsWith('_teacher_class_completion_board.sql'));
        const path = name ? new URL(name, migrations) : null;
        if (!path) throw new Error('The completion board migration is missing.');
        sql(readFileSync(path, 'utf8'), database, owner);
        console.log('Applied completion board SQL only in the disposable schema.');
    }
    execFileSync(process.execPath, ['--test', '--test-concurrency=1', 'tests/teacher-class-completion-board-database.test.mjs'], {
        cwd: root, stdio: 'inherit', env: { ...process.env, SPARKS_SCHOOL_TEST_DATABASE: database, SPARKS_SCHOOL_TEST_CONTAINER: source.container }
    });
} catch (error) {
    console.error(error.message);
    if (error.stderr) console.error(String(error.stderr).slice(-2000));
    process.exitCode = 1;
} finally {
    if (created) {
        try { sql(`drop database ${database} with (force);`, 'postgres'); console.log('Removed disposable completion board database.'); }
        catch (error) { console.error(`Cleanup required for ${database}: ${error.message}`); process.exitCode = 1; }
    }
}
