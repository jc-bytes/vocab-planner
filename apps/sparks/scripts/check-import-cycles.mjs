import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const STATIC_IMPORT_PATTERN = /(?:import|export)\s+(?:[^'"]*?\s+from\s+)?['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g;

// Known pre-existing circular dependency components scheduled for removal in Step 2.
// Shrink-only: adding a new file to a cycle or creating a new cycle fails the check.
export const KNOWN_CYCLES = Object.freeze([
    Object.freeze([
        'js/services/schoolContext.js',
        'js/services/schoolRepository.js',
        'js/services/schoolScope.js',
        'js/services/supabaseOperationSession.js',
        'js/supabaseAuthProfileMethods.js',
        'js/supabaseService.js',
        'js/supabaseStudentWriteMethods.js',
        'js/supabaseTeacherProfileMethods.js'
    ]),
    Object.freeze([
        'js/services/subjectsRepository.js',
        'js/services/teacherSubjectWrites.js'
    ])
]);

async function collectJsFiles(root, dir, results = []) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        const rel = path.relative(root, full).split(path.sep).join('/');
        if (entry.isDirectory()) {
            if (rel === 'js/games' || entry.name === 'node_modules') continue;
            await collectJsFiles(root, full, results);
        } else if (entry.isFile() && entry.name.endsWith('.js')) {
            results.push(rel);
        }
    }
    return results;
}

export async function findImportCycles(root) {
    const files = (await collectJsFiles(root, path.join(root, 'js'))).sort();
    const knownFiles = new Set(files);
    const graph = new Map(files.map(file => [file, new Set()]));

    await Promise.all(files.map(async rel => {
        const source = await readFile(path.join(root, rel), 'utf8');
        const dir = path.posix.dirname(rel);
        for (const match of source.matchAll(STATIC_IMPORT_PATTERN)) {
            const spec = match[1] || match[2];
            if (!spec?.startsWith('.')) continue;
            const resolved = path.posix.normalize(path.posix.join(dir, spec));
            if (knownFiles.has(resolved)) {
                graph.get(rel).add(resolved);
            }
        }
    }));

    let nextIndex = 0;
    const stack = [];
    const onStack = new Set();
    const indices = new Map();
    const lowlink = new Map();
    const cycles = [];

    function visit(node) {
        indices.set(node, nextIndex);
        lowlink.set(node, nextIndex);
        nextIndex += 1;
        stack.push(node);
        onStack.add(node);

        for (const neighbor of graph.get(node)) {
            if (!indices.has(neighbor)) {
                visit(neighbor);
                lowlink.set(node, Math.min(lowlink.get(node), lowlink.get(neighbor)));
            } else if (onStack.has(neighbor)) {
                lowlink.set(node, Math.min(lowlink.get(node), indices.get(neighbor)));
            }
        }

        if (lowlink.get(node) === indices.get(node)) {
            const component = [];
            while (true) {
                const member = stack.pop();
                onStack.delete(member);
                component.push(member);
                if (member === node) break;
            }
            if (component.length > 1) {
                cycles.push(component.sort());
            }
        }
    }

    for (const file of files) {
        if (!indices.has(file)) visit(file);
    }

    return cycles.sort((a, b) => a[0].localeCompare(b[0]));
}

export function diffCycles(actualCycles, knownCycles = KNOWN_CYCLES) {
    const serialize = cycle => cycle.join(' -> ');
    const knownSet = new Set(knownCycles.map(serialize));
    const actualSet = new Set(actualCycles.map(serialize));
    const unexpected = actualCycles.filter(cycle => !knownSet.has(serialize(cycle)));
    const resolved = knownCycles.filter(cycle => !actualSet.has(serialize(cycle)));
    return { unexpected, resolved };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const root = fileURLToPath(new URL('..', import.meta.url));
    const cycles = await findImportCycles(root);
    const { unexpected, resolved } = diffCycles(cycles);
    if (unexpected.length) {
        console.error('Unexpected circular dependency detected:');
        for (const cycle of unexpected) {
            console.error(`  - (${cycle.length} files): ${cycle.join(' <-> ')}`);
        }
        process.exit(1);
    }
    if (resolved.length) {
        console.log('Great news: pre-existing cycle(s) resolved! Remove them from KNOWN_CYCLES in scripts/check-import-cycles.mjs:');
        for (const cycle of resolved) {
            console.log(`  - ${cycle.join(' <-> ')}`);
        }
    }
    console.log(`Import cycle check passed (${cycles.length} tracked baseline cycles, 0 new cycles).`);
}
