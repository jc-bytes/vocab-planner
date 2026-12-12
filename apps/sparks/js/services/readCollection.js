import { readSectionQuery } from './sectionRead.js';

// The last visible row supplies the cursor for the next live page.
// Callers supply an order ending in a unique key. This avoids page shifts from
// inserts/deletes; concurrent edits to ordering values are not a frozen snapshot.
function afterCursor(order, row) {
    const alternatives = [], prefix = [];
    for (const [column, ascending = true] of order) {
        const value = row[column];
        if (value === undefined) throw new Error(`Missing collection cursor column: ${column}`);
        const quoted = '"' + String(value).replaceAll('\\', '\\\\').replaceAll('"', '\\"') + '"';
        const nullsFirst = !ascending;
        const following = value === null
            ? (nullsFirst ? [`${column}.not.is.null`] : [])
            : [`${column}.${ascending ? 'gt' : 'lt'}.${quoted}`,
                ...(!nullsFirst ? [`${column}.is.null`] : [])];
        for (const condition of following) {
            alternatives.push(prefix.length ? `and(${[...prefix, condition].join(',')})` : condition);
        }
        prefix.push(value === null ? `${column}.is.null` : `${column}.eq.${quoted}`);
    }
    return alternatives.join(',');
}

export const DEFAULT_MAX_COLLECTION_PAGES = 100;
export const DEFAULT_MAX_COLLECTION_ROWS = 50_000;

/**
 * @param {() => Promise<any>} getClient
 * @param {(client: any, countOptions?: { count: 'exact' }) => any} build
 * @param {{
 *   order: Array<[string, boolean?]>,
 *   signal?: AbortSignal,
 *   client?: any,
 *   maxPages?: number,
 *   maxRows?: number,
 *   onPage?: ((rows: any[], meta: { page: number, totalRows: number }) => void | Promise<void>) | null
 * }} [options]
 */
export async function readCollection(
    getClient,
    build,
    {
        order,
        signal = undefined,
        client = undefined,
        maxPages = DEFAULT_MAX_COLLECTION_PAGES,
        maxRows = DEFAULT_MAX_COLLECTION_ROWS,
        onPage = null
    } = /** @type {any} */ ({})
) {
    if (!order?.length || order.some(([column]) => !/^[a-z_][a-z0-9_]*$/.test(column))) {
        throw new TypeError('Collections require explicit cursor columns ending in a unique key.');
    }
    if (!Number.isInteger(maxPages) || maxPages < 1) {
        throw new RangeError('Collection maxPages must be a positive integer.');
    }
    if (!Number.isInteger(maxRows) || maxRows < 1) {
        throw new RangeError('Collection maxRows must be a positive integer.');
    }
    signal?.throwIfAborted();
    client ||= await getClient();
    signal?.throwIfAborted();
    const rows = [];
    let cursor;
    for (let page = 1; ; page += 1) {
        if (page > maxPages) {
            throw new Error(`Collection exceeded maximum page limit (${maxPages}).`);
        }
        signal?.throwIfAborted();
        let query = build(client, cursor ? undefined : { count: 'exact' });
        for (const [column, ascending = true] of order) query = query.order(column, { ascending, nullsFirst: !ascending });
        if (cursor) query = query.or(afterCursor(order, cursor));
        query = query.range(0, 499);
        const { data, error, count } = await readSectionQuery(query, { signal });
        signal?.throwIfAborted();
        if (error) throw error;
        if (!data?.length) break;
        const next = data.at(-1);
        if (cursor && order.every(([column]) => cursor[column] === next[column])) {
            throw new Error('Collection cursor did not advance.');
        }
        if (rows.length + data.length > maxRows) {
            throw new Error(`Collection exceeded maximum row limit (${maxRows}).`);
        }
        rows.push(...data);
        if (typeof onPage === 'function') {
            await onPage(data, { page, totalRows: rows.length });
            signal?.throwIfAborted();
        }
        // A complete first response is one database statement and needs no cursor.
        // Once paging starts, its original count cannot describe a changing list.
        if (!cursor && count != null && data.length === count) break;
        cursor = next;
    }
    return rows;
}
