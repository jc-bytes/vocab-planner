import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

export const GATED_TESTS = Object.freeze({
    'vocabulary-content-lifecycle-database.test.mjs': 'test:vocabulary-content:database',
    'vocabulary-grading-database.test.mjs': 'test:student-insight:database',
    'teacher-class-progress-database.test.mjs': 'test:student-insight:database',
    'local-supabase-acceptance.test.mjs': 'test:acceptance:supabase',
    'private-classrooms-acceptance.test.mjs': 'test:private-classrooms',
    'school-platform-database-acceptance.test.mjs': 'test:school-platform:rest',
    'teacher-student-insight-database.test.mjs': 'test:student-insight:database',
    'teacher-dashboard-database.test.mjs': 'test:student-insight:database',
    'teacher-student-feedback-database.test.mjs': 'test:student-insight:database',
    'teacher-class-completion-board-database.test.mjs': 'test:completion-board:database'
});

export const LOCAL_SERVICE_CHECKS = Object.freeze([
    'ui-student-class-selector-smoke.mjs', 'ui-student-loading-smoke.mjs', 'ui-activity-startup-recovery-smoke.mjs',
    'ui-arcade-purchase-recovery-smoke.mjs', 'ui-password-session-isolation.mjs', 'ui-section-recovery-smoke.mjs'
]);

export function selectVmFreeChecks(commands) {
    const serviceCommands = new Set(LOCAL_SERVICE_CHECKS.map(name => `node scripts/${name}`));
    for (const command of serviceCommands) if (!commands.includes(command)) throw new Error(`Registered local-service check is missing: ${command}`);
    for (const command of commands) if (!/^node scripts\/[\w-]+\.mjs$/.test(command)) throw new Error(`Classify the new check command before running VM-free: ${command}`);
    return commands.filter(command => !serviceCommands.has(command));
}

export async function discoverTestFiles(directory, prefix = '') {
    const files = [];
    for (const entry of await readdir(directory, { withFileTypes: true })) {
        const name = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (entry.isDirectory()) files.push(...await discoverTestFiles(join(directory, entry.name), name));
        else if (entry.isFile() && name.endsWith('.test.mjs')) files.push(name);
    }
    return files.sort();
}

export function selectPortableTests(files) {
    const unique = [...new Set(files)].sort();
    for (const name of Object.keys(GATED_TESTS)) {
        if (!unique.includes(name)) throw new Error(`Registered gated test is missing: ${name}`);
    }
    for (const name of unique) {
        if (/(?:database|acceptance)\.test\.mjs$/.test(name) && !Object.hasOwn(GATED_TESTS, name)) {
            throw new Error(`Classify the database or acceptance test before running it: ${name}`);
        }
    }
    return unique.filter(name => !Object.hasOwn(GATED_TESTS, name));
}

const HEAVY_PORTABLE_TEST_PATTERN = /(?:@electric-sql\/pglite|helpers\/learningPostgres\.mjs|from ['"]playwright['"])/;

export async function partitionPortableTests(directory, files) {
    const portable = selectPortableTests(files);
    const fast = [];
    const heavy = [];
    await Promise.all(portable.map(async name => {
        const source = await readFile(join(directory, name), 'utf8');
        if (HEAVY_PORTABLE_TEST_PATTERN.test(source)) heavy.push(name);
        else fast.push(name);
    }));
    fast.sort();
    heavy.sort();
    return Object.freeze({ fast: Object.freeze(fast), heavy: Object.freeze(heavy) });
}

export function reachableScripts(scripts, root) {
    const reached = new Set();
    function visit(name) {
        if (reached.has(name)) return;
        if (!Object.hasOwn(scripts, name)) throw new Error(`Missing npm script: ${name}`);
        reached.add(name);
        for (const match of scripts[name].matchAll(/\bnpm run ([\w:-]+)/g)) visit(match[1]);
        if (/\bnpm test\b/.test(scripts[name])) visit('test');
    }
    visit(root);
    return reached;
}
