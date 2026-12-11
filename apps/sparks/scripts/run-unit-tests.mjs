import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { discoverTestFiles, partitionPortableTests, selectPortableTests } from './lib/testInventory.mjs';

const args = process.argv.slice(2);
const mode = args.includes('--fast') ? 'fast' : args.includes('--db') ? 'db' : 'all';
const unknown = args.filter(arg => arg !== '--fast' && arg !== '--db');
if (unknown.length) {
    console.error(`Unknown run-unit-tests flag(s): ${unknown.join(', ')}`);
    process.exit(2);
}

const directory = new URL('../tests/', import.meta.url);
const directoryPath = fileURLToPath(directory);
const discovered = await discoverTestFiles(directoryPath);
let files;
if (mode === 'all') {
    files = selectPortableTests(discovered);
    console.log(`Running ${files.length} portable test files; database and authenticated acceptance tests have explicit release gates.`);
} else {
    const { fast, heavy } = await partitionPortableTests(directoryPath, discovered);
    files = mode === 'fast' ? fast : heavy;
    const label = mode === 'fast' ? 'fast pure-JS unit' : 'embedded PGlite/browser';
    console.log(`Running ${files.length} ${label} test files (${fast.length} fast, ${heavy.length} heavy total).`);
}
const child = spawn(process.execPath, ['--test', ...files.map(name => fileURLToPath(new URL(name, directory)))], { stdio: 'inherit' });
child.on('error', error => { console.error(error); process.exitCode = 1; });
child.on('exit', code => { process.exitCode = code ?? 1; });
