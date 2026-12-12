import { getStudentStorageKey } from './persistence/studentStorage.js';
import { writingStoragePrefix as prefix } from './persistence/classWritingStorage.js';

// A copied tab can inherit sessionStorage. Hold a browser lock before reusing
// its writer ID, or give the new editor its own independent ID.
export async function openWritingWriter(owner, assignment, signal) {
    const key = prefix(owner, assignment) + 'writer';
    const fresh = () => ({ id: crypto.randomUUID(), version: 0 });
    let cached;
    try {
        cached = JSON.parse(sessionStorage.getItem(key));
    } catch {
        /* Start a separate writer. */
    }
    let writer = cached?.id && Number.isSafeInteger(cached.version) ? cached : fresh();
    const claim = (id) =>
        new Promise((resolve, reject) => {
            navigator.locks
                .request(key + id, { ifAvailable: true }, (lock) => {
                    resolve(Boolean(lock));
                    if (!lock || signal?.aborted) return;
                    return new Promise(/** @param {(value?: void) => void} release */ (release) => {
                        const finish = () => {
                            window.removeEventListener('pagehide', finish);
                            signal?.removeEventListener('abort', finish);
                            release();
                        };
                        window.addEventListener('pagehide', finish, { once: true });
                        signal?.addEventListener('abort', finish, { once: true });
                    });
                })
                .catch(reject);
        });
    try {
        if (!navigator.locks) writer = fresh();
        else if (!(await claim(writer.id))) {
            writer = fresh();
            await claim(writer.id);
        }
        sessionStorage.setItem(key, JSON.stringify(writer));
    } catch {
        writer = fresh();
    }
    return {
        id: writer.id,
        next() {
            writer.version = Math.max(writer.version + 1, Date.now());
            try {
                sessionStorage.setItem(key, JSON.stringify(writer));
            } catch {
                /* Unique writer and pending intent remain available. */
            }
            return writer.version;
        },
    };
}

export function pending(owner, assignment) {
    const records = [];
    const scope = prefix(owner, assignment);
    for (let index = 0; index < localStorage.length; index++) {
        const key = localStorage.key(index);
        if (!key?.startsWith(scope)) continue;
        let item;
        try {
            item = JSON.parse(localStorage.getItem(key));
        } catch {
            continue;
        }
        if (item?.owner === owner && key === prefix(owner, item.assignment) + item.writer) records.push(item);
    }
    return records;
}

export function cachedVersions(owner, assignment, reply) {
    const key = getStudentStorageKey('class-writing-snapshot', owner) + '/' + assignment;
    try {
        const previous = localStorage.getItem(key);
        if (reply === undefined) return JSON.parse(previous);
        const next = reply.drafts.length ? JSON.stringify(reply) : null;
        if (next === previous) return;
        if (next === null) localStorage.removeItem(key);
        else localStorage.setItem(key, next);
    } catch {
        /* A cache failure cannot undo a confirmed remote save. */
    }
}

const writersInFlight = new Map();
export function send(repository, item, current) {
    const key = prefix(item.owner, item.assignment) + item.writer;
    const prior = writersInFlight.get(key);
    if (prior?.editId === item.editId) return prior.promise;
    if (prior) return prior.promise.catch(() => {}).then(() => send(repository, item, current));
    const run = (async () => {
        if (!current()) throw new DOMException('Student changed', 'AbortError');
        const reply = await repository.saveWritingDraft(item.assignment, item, { ownerUserId: item.owner });
        if (!current()) throw new DOMException('Student changed', 'AbortError');
        if (
            !['saved', 'resolved', 'acknowledged', 'needs_refresh'].includes(reply?.status) ||
            !Array.isArray(reply.drafts) ||
            !Number.isSafeInteger(reply.responseRevision)
        )
            throw new Error('Draft save was not confirmed.');
        cachedVersions(item.owner, item.assignment, reply);
        try {
            const stored = localStorage.getItem(key);
            if (stored && JSON.parse(stored).editId === item.editId) localStorage.removeItem(key);
        } catch {
            /* The server's acknowledged copy is durable. */
        }
        return reply;
    })();
    const entry = { editId: item.editId, promise: run };
    writersInFlight.set(key, entry);
    return run.finally(() => {
        if (writersInFlight.get(key) === entry) writersInFlight.delete(key);
    });
}

export async function flushClassWritingDrafts(repository, owner, current) {
    let count = 0;
    for (const item of pending(owner)) {
        if (item.held) continue;
        if (Date.now() - item.modified < 800) {
            count++;
            continue;
        }
        if (!current()) break;
        try {
            await send(repository, item, current);
        } catch (error) {
            if (error.code === '42501' && current()) {
                const key = prefix(item.owner, item.assignment) + item.writer;
                const local = JSON.parse(localStorage.getItem(key));
                if (local?.editId === item.editId)
                    localStorage.setItem(key, JSON.stringify({ ...item, held: true }));
            } else count++;
        }
    }
    return { pending: count, retryAt: count ? Date.now() + 30000 : undefined };
}
