import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { auditCssImportant } from '../scripts/check-css-hygiene.mjs';

test('stylesheets do not add new !important overrides beyond the shrink-only ceiling', async () => {
    const cssDir = fileURLToPath(new URL('../css/', import.meta.url));
    const { violations } = await auditCssImportant(cssDir);
    assert.deepEqual(violations, [], `CSS !important regressions found: ${JSON.stringify(violations)}`);
});
