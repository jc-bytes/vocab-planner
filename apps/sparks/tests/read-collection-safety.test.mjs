import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { readCollection } from '../js/services/readCollection.js';

function createPagedClient(pages) {
    let index = 0;
    return {
        query() {
            const q = {
                order: () => q,
                or: () => q,
                range: () => q,
                abortSignal: () => q,
                then(resolve, reject) {
                    const page = pages[index] || [];
                    index += 1;
                    return Promise.resolve({ data: page, error: null, count: null }).then(resolve, reject);
                }
            };
            return q;
        }
    };
}

test('readCollection enforces maxPages safety limit to prevent unbounded loops', async () => {
    const pages = [
        [{ id: '1' }, { id: '2' }],
        [{ id: '3' }, { id: '4' }],
        [{ id: '5' }, { id: '6' }]
    ];
    const client = createPagedClient(pages);
    await assert.rejects(
        readCollection(async () => client, c => c.query(), { order: [['id']], maxPages: 2 }),
        /maximum page limit \(2\)/
    );
});

test('readCollection enforces maxRows safety limit to prevent browser memory exhaustion', async () => {
    const pages = [
        [{ id: '1' }, { id: '2' }, { id: '3' }],
        [{ id: '4' }, { id: '5' }, { id: '6' }]
    ];
    const client = createPagedClient(pages);
    await assert.rejects(
        readCollection(async () => client, c => c.query(), { order: [['id']], maxRows: 5 }),
        /maximum row limit \(5\)/
    );
});

test('readCollection invokes optional onPage hook with page metadata and validates limit options', async () => {
    const pages = [[{ id: '1' }, { id: '2' }], [{ id: '3' }], []];
    const client = createPagedClient(pages);
    const seen = [];
    const rows = await readCollection(async () => client, c => c.query(), {
        order: [['id']],
        maxPages: 5,
        maxRows: 10,
        onPage: (pageRows, meta) => {
            seen.push({ count: pageRows.length, ...meta });
        }
    });
    assert.deepEqual(rows, [{ id: '1' }, { id: '2' }, { id: '3' }]);
    assert.deepEqual(seen, [
        { count: 2, page: 1, totalRows: 2 },
        { count: 1, page: 2, totalRows: 3 }
    ]);

    await assert.rejects(
        readCollection(async () => client, c => c.query(), { order: [['id']], maxPages: 0 }),
        RangeError
    );
    await assert.rejects(
        readCollection(async () => client, c => c.query(), { order: [['id']], maxRows: -1 }),
        RangeError
    );
});

test('service repositories use explicit column projections instead of select(*)', async () => {
    const servicesDir = fileURLToPath(new URL('../js/services/', import.meta.url));
    const entries = await readdir(servicesDir);
    const offenders = [];
    for (const name of entries) {
        if (!name.endsWith('.js')) continue;
        const source = await readFile(new URL(`../js/services/${name}`, import.meta.url), 'utf8');
        if (/\.select\(\s*['"]\*['"]/.test(source)) offenders.push(name);
    }
    assert.deepEqual(offenders, [], `Avoid wildcard .select('*') in services: ${offenders.join(', ')}`);
});
