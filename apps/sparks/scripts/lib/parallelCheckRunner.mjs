import { spawn } from 'node:child_process';
import { availableParallelism } from 'node:os';

// Scripts that rebuild shared dist-desktop output must run exclusively without overlapping workers.
export const EXCLUSIVE_VM_FREE_CHECKS = Object.freeze([
    'scripts/ui-student-worker-lifecycle-smoke.mjs'
]);

export function parseRunnerArgs(argv = [], env = process.env) {
    const defaultConcurrency = Math.min(4, Math.max(1, availableParallelism() - 1));
    let concurrency = env.SPARKS_CHECK_CONCURRENCY ? Number(env.SPARKS_CHECK_CONCURRENCY) : defaultConcurrency;
    let filter = '';
    let bail = false;

    for (const arg of argv) {
        if (arg === '--serial') {
            concurrency = 1;
        } else if (arg === '--bail') {
            bail = true;
        } else if (arg.startsWith('--concurrency=')) {
            concurrency = Number(arg.slice('--concurrency='.length));
        } else if (arg.startsWith('--filter=')) {
            filter = arg.slice('--filter='.length).trim();
        } else {
            throw new Error(`Unknown runner argument: ${arg}`);
        }
    }

    if (!Number.isInteger(concurrency) || concurrency < 1) {
        throw new RangeError(`Check concurrency must be a positive integer, got: ${concurrency}`);
    }

    return Object.freeze({ concurrency, filter, bail });
}

export function partitionChecks(paths, exclusiveList = EXCLUSIVE_VM_FREE_CHECKS) {
    const exclusiveSet = new Set(exclusiveList);
    const parallel = [];
    const exclusive = [];
    for (const scriptPath of paths) {
        if (exclusiveSet.has(scriptPath)) exclusive.push(scriptPath);
        else parallel.push(scriptPath);
    }
    return Object.freeze({
        parallel: Object.freeze(parallel),
        exclusive: Object.freeze(exclusive)
    });
}

export function runNodeScript(scriptPath, { cwd, env, capture = true } = {}) {
    const startedAt = Date.now();
    return new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [scriptPath], {
            cwd,
            env,
            stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit'
        });
        let output = '';
        if (capture) {
            child.stdout.on('data', chunk => { output += chunk.toString(); });
            child.stderr.on('data', chunk => { output += chunk.toString(); });
        }
        child.on('error', reject);
        child.on('exit', code => {
            resolve({
                scriptPath,
                code: code ?? 1,
                durationMs: Date.now() - startedAt,
                output
            });
        });
    });
}

export async function runCheckBatch(
    paths,
    {
        concurrency = 4,
        bail = false,
        exclusiveList = EXCLUSIVE_VM_FREE_CHECKS,
        execute = (scriptPath, { capture }) => runNodeScript(scriptPath, { capture }),
        onResult = () => {}
    } = {}
) {
    const startedAt = Date.now();
    const { parallel, exclusive } = partitionChecks(paths, exclusiveList);
    const results = [];
    let failed = false;

    const workerCount = Math.min(concurrency, Math.max(1, parallel.length));
    const captureParallel = workerCount > 1;
    let nextIndex = 0;

    async function worker() {
        while (true) {
            if (bail && failed) return;
            const index = nextIndex;
            nextIndex += 1;
            if (index >= parallel.length) return;
            const scriptPath = parallel[index];
            const result = await execute(scriptPath, { capture: captureParallel, exclusive: false });
            results.push(result);
            if (result.code !== 0) failed = true;
            onResult(result);
        }
    }

    if (parallel.length > 0) {
        await Promise.all(Array.from({ length: workerCount }, () => worker()));
    }

    for (const scriptPath of exclusive) {
        if (bail && failed) break;
        const result = await execute(scriptPath, { capture: false, exclusive: true });
        results.push(result);
        if (result.code !== 0) failed = true;
        onResult(result);
    }

    const failures = results.filter(item => item.code !== 0);
    return {
        results,
        passed: results.length - failures.length,
        failed: failures.length,
        failures,
        durationMs: Date.now() - startedAt
    };
}
