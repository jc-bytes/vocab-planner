export const CLIENT_ERROR_LOG_STORAGE_KEY = 'sparks_client_error_log_v1';

const DEFAULT_THROTTLE_MS = 15_000;
const DEFAULT_MAX_ENTRIES = 50;
const DEFAULT_DEDUPE_WINDOW_MS = 30_000;
const DEFAULT_RATE_LIMIT_WINDOW_MS = 60_000;
const DEFAULT_MAX_REPORTS_PER_WINDOW = 10;

const SENSITIVE_PARAM_RE =
    /([?&#](?:access_token|refresh_token|id_token|auth_token|token|apikey|api_key|key|code|secret|password|passwd|email|session)=)[^&#\s"'<>]+/gi;
const BEARER_RE = /\b(Bearer|Basic)\s+[A-Za-z0-9\-._~+/]+=*/gi;
const JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const SENSITIVE_HASH_RE = /(?:^|[&#])(?:access_token|refresh_token|id_token|token|code|error_description)=/i;
const STACK_URL_QUERY_RE = /(https?:\/\/[^\s)?#]+)\?[^\s):]+/gi;

/** @type {any[]} */
let defaultMemoryBuffer = [];
let recordCounter = 0;

function getDefaultAppVersion() {
    try {
        return typeof __APP_VERSION__ !== 'undefined' && __APP_VERSION__ ? String(__APP_VERSION__) : 'dev';
    } catch {
        return 'dev';
    }
}

function getDefaultStorage() {
    try {
        return globalThis.sessionStorage || null;
    } catch {
        return null;
    }
}

/** @param {any} error */
export function isBenignCancellationError(error) {
    if (!error) return false;
    return (
        error.name === 'AbortError' ||
        error.name === 'CancelledError' ||
        error.code === 'REQUEST_ABORTED' ||
        error.revert === true
    );
}

/**
 * Redacts emails, JWTs, bearer tokens, UUIDs, and sensitive query/hash parameters.
 * @param {unknown} value
 * @param {number} [maxLength]
 */
export function scrubDiagnosticText(value, maxLength = 400) {
    if (value == null) return '';
    const raw = String(value)
        .replace(SENSITIVE_PARAM_RE, '$1[redacted]')
        .replace(BEARER_RE, '$1 [redacted-token]')
        .replace(JWT_RE, '[redacted-jwt]')
        .replace(EMAIL_RE, '[redacted-email]')
        .replace(UUID_RE, '[redacted-id]')
        .trim();
    return maxLength > 0 && raw.length > maxLength ? `${raw.slice(0, maxLength - 1)}…` : raw;
}

/**
 * Extracts pathname + scrubbed hash path only (never query strings or OAuth hash params).
 * @param {{ pathname?: string, hash?: string } | null} [locationLike]
 */
export function sanitizeDiagnosticRoute(locationLike = globalThis.location || null) {
    if (!locationLike) return '';
    const pathname = typeof locationLike.pathname === 'string' ? locationLike.pathname : '';
    const rawHash = typeof locationLike.hash === 'string' ? locationLike.hash : '';
    let safeHash = '';
    if (rawHash.startsWith('#')) {
        const hashPath = rawHash.split('?')[0] || '';
        safeHash = SENSITIVE_HASH_RE.test(hashPath.slice(1)) ? '#[redacted]' : hashPath;
    }
    return scrubDiagnosticText(`${pathname}${safeHash}`, 200);
}

/** @param {unknown} stack */
function scrubStackTrace(stack) {
    if (typeof stack !== 'string' || !stack.trim()) return null;
    const lines = stack
        .split('\n')
        .map(line => line.trim().replace(STACK_URL_QUERY_RE, '$1'))
        .filter(Boolean)
        .slice(0, 6);
    return lines.length ? scrubDiagnosticText(lines.join('\n'), 900) : null;
}

/** @param {any} storage @param {any[]} fallback */
function readRecords(storage, fallback) {
    if (!storage) return fallback.slice();
    try {
        const parsed = JSON.parse(storage.getItem(CLIENT_ERROR_LOG_STORAGE_KEY) || 'null');
        return Array.isArray(parsed)
            ? parsed.filter(item => item && typeof item === 'object' && typeof item.message === 'string')
            : fallback.slice();
    } catch {
        return fallback.slice();
    }
}

/** @param {any} storage @param {any[]} records */
function writeRecords(storage, records) {
    if (!storage) return false;
    try {
        storage.setItem(CLIENT_ERROR_LOG_STORAGE_KEY, JSON.stringify(records));
        return true;
    } catch {
        try {
            const compact = records.slice(-10).map(entry => ({ ...entry, stack: null }));
            storage.setItem(CLIENT_ERROR_LOG_STORAGE_KEY, JSON.stringify(compact));
            return true;
        } catch {
            return false;
        }
    }
}

/** @param {{ storage?: any, limit?: number }} [options] */
export function getRecentClientErrors({ storage, limit } = {}) {
    const resolved = storage === undefined ? getDefaultStorage() : storage;
    const records = readRecords(resolved, storage === undefined ? defaultMemoryBuffer : []);
    return typeof limit === 'number' && limit >= 0 ? records.slice(-limit) : records;
}

/** @param {{ storage?: any }} [options] */
export function clearClientErrors({ storage } = {}) {
    const resolved = storage === undefined ? getDefaultStorage() : storage;
    if (storage === undefined) defaultMemoryBuffer = [];
    if (!resolved) return;
    try {
        if (typeof resolved.removeItem === 'function') resolved.removeItem(CLIENT_ERROR_LOG_STORAGE_KEY);
        else resolved.setItem(CLIENT_ERROR_LOG_STORAGE_KEY, '[]');
    } catch {
        // Ignore storage cleanup errors.
    }
}

/**
 * @param {{
 *   surface?: string,
 *   version?: string,
 *   target?: EventTarget | null,
 *   storage?: any,
 *   location?: { pathname?: string, hash?: string } | null,
 *   navigator?: { onLine?: boolean } | null,
 *   onNotify?: ((message: string) => void) | null,
 *   onReport?: ((payload: any, error: unknown) => void) | null,
 *   transport?: ((payload: any) => void | Promise<void>) | null,
 *   now?: () => number,
 *   throttleMs?: number,
 *   maxEntries?: number,
 *   dedupeWindowMs?: number,
 *   rateLimitWindowMs?: number,
 *   maxReportsPerWindow?: number
 * }} [options]
 */
export function installGlobalErrorBoundary({
    surface = 'app',
    version = getDefaultAppVersion(),
    target = globalThis.window,
    storage,
    location,
    navigator: navigatorOverride,
    onNotify = null,
    onReport = (payload, error) => console.error(`[${payload.surface}] Unhandled ${payload.kind}:`, error),
    transport = null,
    now = () => Date.now(),
    throttleMs = DEFAULT_THROTTLE_MS,
    maxEntries = DEFAULT_MAX_ENTRIES,
    dedupeWindowMs = DEFAULT_DEDUPE_WINDOW_MS,
    rateLimitWindowMs = DEFAULT_RATE_LIMIT_WINDOW_MS,
    maxReportsPerWindow = DEFAULT_MAX_REPORTS_PER_WINDOW
} = {}) {
    if (!target || typeof target.addEventListener !== 'function') {
        return () => {};
    }

    const useDefaultStorage = storage === undefined;
    const resolvedStorage = useDefaultStorage ? getDefaultStorage() : storage;
    /** @type {any[]} */
    const localBuffer = useDefaultStorage ? defaultMemoryBuffer : [];
    const recentFingerprints = new Map();
    /** @type {number[]} */
    const reportTimestamps = [];
    let isHandling = false;
    let storageWriteFailed = false;
    let lastNotifiedAt = -Infinity;

    const getBuffer = () => (useDefaultStorage ? defaultMemoryBuffer : localBuffer);
    const readActive = () => (storageWriteFailed ? getBuffer().slice() : readRecords(resolvedStorage, getBuffer()));
    const persistActive = records => {
        const buf = getBuffer();
        buf.length = 0;
        buf.push(...records);
        if (resolvedStorage) storageWriteFailed = !writeRecords(resolvedStorage, records);
    };

    const getRecentErrors = limit => {
        const records = readActive();
        return typeof limit === 'number' && limit >= 0 ? records.slice(-limit) : records;
    };

    const clearErrors = () => {
        recentFingerprints.clear();
        reportTimestamps.length = 0;
        storageWriteFailed = false;
        if (useDefaultStorage) clearClientErrors();
        else {
            localBuffer.length = 0;
            clearClientErrors({ storage: resolvedStorage });
        }
    };

    if (typeof globalThis.window !== 'undefined' && target === globalThis.window) {
        globalThis.window.__sparksDiagnostics = Object.freeze({
            surface,
            version,
            getRecentErrors,
            clearErrors
        });
    }

    /** @param {string} kind @param {any} error @param {string} [fallbackMessage] */
    function handleFailure(kind, error, fallbackMessage = 'Unexpected error') {
        if (isHandling || isBenignCancellationError(error)) return;

        const currentTime = now();
        const timestamp = new Date(currentTime).toISOString();
        const name = scrubDiagnosticText(error?.name || 'Error', 80) || 'Error';
        const code = error?.code != null && String(error.code).trim() ? scrubDiagnosticText(error.code, 80) : null;
        const rawMsg =
            (typeof error?.message === 'string' && error.message.trim()) ||
            (typeof error === 'string' && error.trim()) ||
            fallbackMessage ||
            'Unexpected error';
        const message = scrubDiagnosticText(rawMsg, 400) || 'Unexpected error';
        const fingerprint = [surface, kind, name, code || '', message.slice(0, 120)].join('|');

        const records = readActive();
        const lastSeenAt = recentFingerprints.get(fingerprint);
        if (dedupeWindowMs > 0 && lastSeenAt !== undefined && currentTime - lastSeenAt < dedupeWindowMs) {
            const existing = records.find(item => item.fingerprint === fingerprint);
            if (existing) {
                existing.count = (typeof existing.count === 'number' ? existing.count : 1) + 1;
                existing.timestamp = timestamp;
                persistActive(records);
                return;
            }
        }

        recordCounter += 1;
        const record = {
            id: `err_${recordCounter}`,
            surface,
            kind,
            name,
            code,
            message,
            stack: scrubStackTrace(error?.stack),
            route: sanitizeDiagnosticRoute(location === undefined ? globalThis.location || null : location),
            version,
            timestamp,
            count: 1,
            fingerprint
        };

        const limit = Math.max(1, maxEntries);
        records.push(record);
        persistActive(records.length > limit ? records.slice(-limit) : records);
        recentFingerprints.set(fingerprint, currentTime);

        while (reportTimestamps.length > 0 && currentTime - reportTimestamps[0] >= rateLimitWindowMs) {
            reportTimestamps.shift();
        }
        const rateLimited = maxReportsPerWindow > 0 && reportTimestamps.length >= maxReportsPerWindow;
        if (!rateLimited) {
            reportTimestamps.push(currentTime);
            isHandling = true;
            try {
                if (typeof onReport === 'function') {
                    try {
                        onReport(record, error);
                    } catch {
                        // Isolate custom report callback failures.
                    }
                }
                const nav = navigatorOverride === undefined ? globalThis.navigator || null : navigatorOverride;
                if (typeof transport === 'function' && nav?.onLine !== false) {
                    try {
                        const out = transport(record);
                        if (out && typeof out.catch === 'function') out.catch(() => {});
                    } catch {
                        // Isolate failing telemetry sinks.
                    }
                }
            } finally {
                isHandling = false;
            }
        }

        if (currentTime - lastNotifiedAt >= throttleMs) {
            lastNotifiedAt = currentTime;
            const notice = 'Something unexpected happened. Reload the page if anything looks stuck.';
            try {
                if (typeof onNotify === 'function') {
                    onNotify(notice);
                } else {
                    void import('../notifications.js')
                        .then(({ notifications }) => notifications.error(notice))
                        .catch(() => {});
                }
            } catch {
                // Notification UI is optional during early bootstrap or teardown.
            }
        }
    }

    /** @param {any} event */
    const onError = event => {
        const error = event?.error || (event?.message ? new Error(event.message) : null);
        handleFailure('error', error, event?.message);
    };

    /** @param {any} event */
    const onUnhandledRejection = event => {
        handleFailure('unhandledrejection', event?.reason);
    };

    target.addEventListener('error', onError);
    target.addEventListener('unhandledrejection', onUnhandledRejection);

    return () => {
        target.removeEventListener('error', onError);
        target.removeEventListener('unhandledrejection', onUnhandledRejection);
    };
}
