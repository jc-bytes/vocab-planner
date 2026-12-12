import { readMySchoolAccess } from './schoolAccessRead.js';

const defaultSchoolAccessRepository = { getAccess: options => readMySchoolAccess(options) };

const emptyAccess = () => Object.freeze({ platformAdmin: /** @type {boolean} */ (false), schools: /** @type {readonly any[]} */ (Object.freeze([])) });
// Selected school is a routing preference. All permissions remain server enforced.
/**
 * @param {{ repository?: { getAccess: (options?: { signal?: AbortSignal }) => Promise<any> }, storage?: Storage }} [options]
 */
export function createSchoolContext({ repository = defaultSchoolAccessRepository, storage = undefined } = {}) {
    /** @type {string | null} */
    let accountId = null;
    /** @type {string | null} */
    let schoolId = null;
    let access = emptyAccess(), generation = 0;
    /** @type {AbortController | null} */
    let controller = null;
    const listeners = new Set();
    const key = id => `sparks:school:${id}`;
    const read = id => { try { return storage?.getItem(key(id)); } catch { return null; } };
    const save = () => { try { if (accountId) { if (schoolId) storage?.setItem(key(accountId), schoolId); else storage?.removeItem(key(accountId)); } } catch { /* Storage is optional. */ } };
    const notify = () => { for (const listener of listeners) listener(api); };
    const invalidate = () => { generation++; controller?.abort(); controller = null; };
    const api = Object.freeze({
        /** @param {string | null} [id] @param {{ signal?: AbortSignal }} [options] */
        async load(id = accountId, { signal = undefined } = {}) {
            signal?.throwIfAborted();
            invalidate();
            const run = generation;
            const preferred = id === accountId ? schoolId || read(id) : read(id);
            accountId = id || null; schoolId = null; access = emptyAccess(); notify();
            if (!accountId) return access;
            controller = new AbortController();
            const requestController = controller;
            const cancel = () => requestController.abort(signal?.reason);
            signal?.addEventListener('abort', cancel, { once: true });
            try {
                const result = await repository.getAccess({ signal: requestController.signal });
                if (run !== generation || id !== accountId || requestController.signal.aborted) return null;
                access = Object.freeze({ platformAdmin: result?.platformAdmin === true,
                    schools: Object.freeze((result?.schools || []).map(s => Object.freeze({ ...s, roles: Object.freeze([...(s.roles || [])]) }))) });
                schoolId = access.schools.find(s => s.id === preferred)?.id || access.schools[0]?.id || null;
                save(); notify(); return access;
            } catch (error) {
                if (run !== generation || id !== accountId) return null;
                // A failed read is not confirmation that membership was revoked.
                // Keep the routing preference, but never keep old capabilities.
                notify(); throw error;
            } finally {
                signal?.removeEventListener('abort', cancel);
            }
        },
        select(id) {
            if (!access.schools.some(s => s.id === id)) throw new Error('You do not have access to this school.');
            if (id === schoolId) return;
            invalidate(); schoolId = id; save(); notify();
        },
        getSchoolId: () => schoolId,
        getSchool: () => access.schools.find(s => s.id === schoolId) || null,
        getAccess: () => access,
        getAccountId: () => accountId,
        getGeneration: () => generation,
        hasRole: role => api.getSchool()?.active !== false && Boolean(api.getSchool()?.roles.includes(role)),
        subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
        clear() { invalidate(); accountId = null; schoolId = null; access = emptyAccess(); notify(); }
    });
    return api;
}
let browserStorage;
try { browserStorage = globalThis.localStorage; } catch { /* Private browser mode. */ }
export const schoolContext = createSchoolContext({ storage: browserStorage });
