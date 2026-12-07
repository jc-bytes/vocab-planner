import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { LOCAL_SERVICE_CHECKS, selectVmFreeChecks } from './lib/testInventory.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const scripts = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')).scripts;
const commands = selectVmFreeChecks(scripts['test:checks'].split(' && '));
console.log(`Running ${commands.length} VM-free source checks. The official test web build is included.`);
console.log(`Not run in VM-free mode: ${LOCAL_SERVICE_CHECKS.join(', ')}. Run the full service-backed checks before a release.`);
for (const command of commands) {
    const path = command.slice('node '.length);
    console.log(`Running ${path}`);
    const code = await new Promise((resolve, reject) => {
        const child = spawn(process.execPath, [path], { cwd: root, stdio: 'inherit',
            env: { ...process.env, ALLOW_MISSING_SUPABASE_CONFIG: '1' } });
        child.on('error', reject); child.on('exit', code => resolve(code ?? 1));
    });
    if (code !== 0) { process.exitCode = code; break; }
}
