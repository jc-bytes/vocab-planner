// Presentation preferences may fail without blocking navigation. Drafts and
// student work must keep their own strict storage/error handling.
export function getOptionalLocalStorage() {
    try { return globalThis.localStorage ?? null; }
    catch { return null; }
}

export function getOptionalSessionStorage() {
    try { return globalThis.sessionStorage ?? null; }
    catch { return null; }
}

export function readOptionalPreference(key, storage = getOptionalLocalStorage()) {
    try { return storage?.getItem(key) ?? null; }
    catch { return null; }
}

export function writeOptionalPreference(key, value, storage = getOptionalLocalStorage()) {
    try { storage?.setItem(key, value); }
    catch { /* The current in-memory preference remains usable. */ }
}
