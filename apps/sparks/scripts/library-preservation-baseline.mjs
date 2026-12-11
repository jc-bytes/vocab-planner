import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { createHash } from 'node:crypto';

export function compareBaselines(before, after) {
    if (!before.complete || !after.complete) throw new Error('Refusing to compare an incomplete baseline.');
    const changes = [];
    for (const [table, rows] of Object.entries(before.tables)) {
        const next = after.tables[table];
        if (!next) { changes.push({ table, missingTable: true }); continue; }
        const removed = Object.keys(rows).filter(key => !(key in next));
        const modified = Object.keys(rows).filter(key => key in next && next[key] !== rows[key]);
        const added = Object.keys(next).filter(key => !(key in rows));
        if (removed.length || modified.length || added.length) changes.push({ table, removed, modified, added });
    }
    const reportsChanged = JSON.stringify(before.reports) !== JSON.stringify(after.reports);
    const displayCodeChanged = JSON.stringify(before.displayCode) !== JSON.stringify(after.displayCode);
    return { unchanged: !changes.length && !reportsChanged && !displayCodeChanged, changes, reportsChanged, displayCodeChanged };
}

function query(sql) {
    const workdir = process.env.SPARKS_BASELINE_WORKDIR;
    const args = [...(workdir ? ['--workdir', workdir] : []), 'db', 'query', '--linked', '--output', 'json',
        `begin transaction isolation level repeatable read read only; set local statement_timeout='90s'; ${sql}; commit;`];
    const output = execFileSync('supabase', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    return JSON.parse(output).rows;
}

async function main() {
    const [command, output, previous] = process.argv.slice(2);
    if (command === 'compare') {
        const result = compareBaselines(JSON.parse(readFileSync(output)), JSON.parse(readFileSync(previous)));
        console.log(JSON.stringify(result, null, 2));
        if (!result.unchanged) process.exitCode = 1;
        return;
    }
    if (command !== 'capture' || !output) throw new Error('Usage: library-preservation-baseline.mjs capture <private-output.json> [before.json] | compare <before.json> <after.json>');
    const metadata = query(`select t.table_schema,t.table_name, coalesce((select jsonb_agg(k.column_name order by k.ordinal_position)
        from information_schema.table_constraints c join information_schema.key_column_usage k
        on k.constraint_name=c.constraint_name and k.table_schema=c.table_schema and k.table_name=c.table_name
        where c.constraint_type='PRIMARY KEY' and c.table_schema=t.table_schema and c.table_name=t.table_name),'[]'::jsonb) as keys
        from information_schema.tables t where t.table_schema in ('public','private') and t.table_type='BASE TABLE'
        and t.table_name not in ('auth_user_provisioning_tickets','class_invitations','school_invitations','library_material_topics') order by 1,2`);
    const quote = value => `'${value.replaceAll("'", "''")}'`;
    const identifier = value => `"${value.replaceAll('"', '""')}"`;
    const tables = metadata.map(table => {
        const name = `${table.table_schema}.${table.table_name}`;
        const identity = table.keys.length ? `jsonb_build_array(${table.keys.map(key => `r.${identifier(key)}`).join(',')})::text` : 'md5(to_jsonb(r)::text)';
        const aggregate = ['student_progress_event_receipts', 'student_xp_events', 'student_coin_ledger', 'student_arcade_time_ledger'].includes(table.table_name)
            ? `jsonb_build_object('__count',count(*)::text,'__digest',md5(coalesce(string_agg(fingerprint,'' order by identity),'')))`
            : `coalesce(jsonb_object_agg(identity, fingerprint),'{}'::jsonb)`;
        return `select ${quote(name)} as name, ${aggregate} as rows from
            (select ${identity} as identity, md5(to_jsonb(r)::text) as fingerprint from ${identifier(table.table_schema)}.${identifier(table.table_name)} r) hashed`;
    });
    const asOf = previous ? JSON.parse(readFileSync(previous)).asOf : new Date().toISOString();
    const displayPaths = ['js/teacherClassProgressModel.js', 'js/teacherClassProgressView.js', 'js/teacherActivityWorkModel.js',
        'js/teacherAssignmentResults.js', 'js/teacherStudentWorkDetail.js', 'js/student/studentActivityProgressFlowMethods.js'];
    const displayCode = Object.fromEntries(displayPaths.map(path => [path, createHash('sha256').update(readFileSync(new URL(`../${path}`, import.meta.url))).digest('hex')]));
    const baseline = { captureStartedAt: new Date().toISOString(), asOf, tables: {}, reports: [], displayCode, complete: false };
    mkdirSync(dirname(resolve(output)), { recursive: true, mode: 0o700 });
    const persist = () => writeFileSync(output, `${JSON.stringify(baseline, null, 2)}\n`, { mode: 0o600 });
    for (let offset = 0; offset < tables.length; offset += 8) {
        const captured = query(`select jsonb_object_agg(name,rows) as tables from (${tables.slice(offset, offset + 8).join(' union all ')}) baseline`)[0];
        Object.assign(baseline.tables, captured.tables); persist();
        console.log(`Captured ${Object.keys(baseline.tables).length}/${tables.length} tables`);
    }
    const classes = query('select id,school_id,owner_id,name from public.teaching_classes where not archived order by id');
    for (const classroom of classes) {
        const report = query(`select set_config('request.jwt.claim.sub',${quote(classroom.owner_id)},true);
            select public.teacher_class_progress_v1(${quote(classroom.school_id)}::uuid,${quote(classroom.id)}::uuid,
                '2026-09-14'::date,'2026-12-11'::date) as progress`)[0];
        baseline.reports.push({ classId: classroom.id, schoolId: classroom.school_id, name: classroom.name, progress: report.progress });
        persist(); console.log(`Captured class report ${baseline.reports.length}/${classes.length}`);
    }
    baseline.complete = true; baseline.capturedAt = new Date().toISOString(); persist();
    console.log(JSON.stringify({ output, tables: Object.keys(baseline.tables).length,
        rows: Object.values(baseline.tables).reduce((sum, rows) => sum + ('__count' in rows ? Number(rows.__count) : Object.keys(rows).length), 0),
        classes: baseline.reports.length, students: baseline.reports.reduce((sum, report) => sum + (Array.isArray(report.progress) ? report.progress.length : report.progress.students?.length || 0), 0) }));
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(new URL(import.meta.url).pathname)) await main();
