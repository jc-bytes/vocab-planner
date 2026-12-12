import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { LOCAL_SERVICE_CHECKS, selectVmFreeChecks } from './lib/testInventory.mjs';
import {
    parseRunnerArgs,
    runCheckBatch,
    runNodeScript
} from './lib/parallelCheckRunner.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const scripts = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')).scripts;
const { concurrency, filter, bail } = parseRunnerArgs(process.argv.slice(2), process.env);

let paths = selectVmFreeChecks(scripts['test:checks'].split(' && ')).map(command => command.slice('node '.length));
if (filter) {
    const needles = filter.split(',').map(part => part.trim()).filter(Boolean);
    paths = paths.filter(scriptPath => needles.some(needle => scriptPath.includes(needle)));
    if (!paths.length) {
        console.error(`No VM-free checks matched filter: "${filter}"`);
        process.exit(2);
    }
}

console.log(
    `Running ${paths.length} VM-free source checks (concurrency=${concurrency}${filter ? `, filter="${filter}"` : ''}). The official test web build is included.`
);
console.log(
    `Not run in VM-free mode: ${LOCAL_SERVICE_CHECKS.join(', ')}. Run the full service-backed checks before a release.`
);

const childEnv = { ...process.env, ALLOW_MISSING_SUPABASE_CONFIG: '1' };
const summary = await runCheckBatch(paths, {
    concurrency,
    bail,
    execute: (scriptPath, { capture }) => {
        if (!capture) console.log(`Running ${scriptPath}`);
        return runNodeScript(scriptPath, { cwd: root, env: childEnv, capture });
    },
    onResult: result => {
        const seconds = (result.durationMs / 1000).toFixed(1);
        const icon = result.code === 0 ? '✔' : '✖';
        console.log(`${icon} ${result.scriptPath} (${seconds}s)`);
        if (result.code !== 0 && result.output?.trim()) {
            console.error(result.output.trimEnd());
        }
    }
});

const totalSeconds = (summary.durationMs / 1000).toFixed(1);
console.log(`\nVM-free checks complete: ${summary.passed} passed, ${summary.failed} failed in ${totalSeconds}s.`);
if (summary.results.length >= 5) {
    const slowest = [...summary.results]
        .sort((a, b) => b.durationMs - a.durationMs)
        .slice(0, 5)
        .map(item => `${item.scriptPath.replace(/^scripts\//, '')} (${(item.durationMs / 1000).toFixed(1)}s)`);
    console.log(`Slowest checks: ${slowest.join(', ')}`);
}
if (summary.failed > 0) {
    process.exitCode = summary.failures[0].code || 1;
}
