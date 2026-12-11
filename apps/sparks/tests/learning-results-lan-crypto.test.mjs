import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, webcrypto } from 'node:crypto';
import { sha256, newSecureId } from '../js/learningResults/contract.js';

test('LAN HTTP scoring preserves SHA-256 hashes and secure attempt IDs without secure-context APIs', async () => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
    const lanCrypto = { getRandomValues: values => webcrypto.getRandomValues(values) };
    Object.defineProperty(globalThis, 'crypto', { configurable: true, value: lanCrypto });
    try {
        for (const text of ['', 'abc', 'á猫🚀'.repeat(100), 'x'.repeat(10000)]) {
            const expected = createHash('sha256').update(text).digest('hex');
            assert.equal(await sha256(text), expected);
            assert.equal(await sha256(new TextEncoder().encode(text)), expected);
        }
        const ids = Array.from({ length: 100 }, () => newSecureId());
        assert.equal(new Set(ids).size, 100);
        for (const id of ids) assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
        assert.throws(() => newSecureId({}), { code: 'CRYPTO_UNAVAILABLE' });
    } finally {
        if (descriptor) Object.defineProperty(globalThis, 'crypto', descriptor);
        else delete globalThis.crypto;
    }
});
