import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { KNOWN_CYCLES, diffCycles, findImportCycles } from '../scripts/check-import-cycles.mjs';

test('core JS modules do not introduce new circular dependencies', async () => {
    const root = fileURLToPath(new URL('..', import.meta.url));
    const cycles = await findImportCycles(root);
    const { unexpected } = diffCycles(cycles, KNOWN_CYCLES);
    assert.deepEqual(unexpected, [], `Unexpected circular dependency: ${JSON.stringify(unexpected)}`);
});
