export const CLIENT_ERROR_LOG_STORAGE_KEY = 'sparks_client_error_log_v1';

const DEFAULT_THROTTLE_MS = 15_000;
const DEFAULT_MAX_ENTRIES = 50;
const DEFAULT_DEDUPE_WINDOW_MS = 30_000;
const DEFAULT_RATE_LIMIT_WINDOW_MS = 60_000;
const DEFAULT_MAX_REPORTS_PER_WINDOW = 10;
const DEFAULT_MAX_MESSAGE_LENGTH = 400;
const DEFAULT_MAX_STACK_LINES = 6;
const DEFAULT_MAX_STACK_LENGTH = 900;

const SENSITIVE_PARAM_PATTERN =
    /([?&#](?:access_token|refresh_token|id_token|auth_token|token|apikey|api_key|key|code|secret|password|passwd|email|session)=)[^&#\s"'<>]+/gi;
const BEARER_PATTERN = /\b(Bearer|Basic)\s+[A-Za-z0-9\-._~+/]+=*/gi;
const JWT_PATTERN = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
const EMAIL_PATTERN = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const UUID_PATTERN = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const SENSITIVE_HASH_PARAM_PATTERN =
    /(?:^|[&#])(?:access_token|refresh_token|id_token|token|code|error_description)=/i;
const STACK_URL_QUERY_PATTERN = /(https?:\/\/[^\s)?#]+)\?[^\s):]+/gi;

/**
 * @typedef {{
 *   id: string,
 *   surface: string,
 *   kind: string,
 *   name: string,
 *   code: string | null,
 *   message: string,
 *   stack: string | null,
 *   route: string,
 *   version: string,
 *   timestamp: string,
 *   count: number,
 *   fingerprint: string
 * }} ClientErrorRecord
 */

/**
 * @typedef {{
 *   getItem: (key: string) => string | null,
 *   setItem: (key: string, value: string) => void,
 *   removeItem?: (key: string) => void
 * }} StorageLike
 */

/**
 * @typedef {{
 *   pathname?: string,
 *   hash?: string
 * }} LocationLike
 */

/**
 * @typedef {{
 *   onLine?: boolean,
 *   sendBeacon?: (url: string, data?: BodyInit | null) => boolean
 * }} NavigatorLike
 */

/**
 * @typedef {{
 *   recorded: boolean,
 *   reported: boolean,
 *   deduplicated: boolean,
 *   rateLimited: boolean,
 *   record: ClientErrorRecord | null
 * }} ClientErrorReportResult
 */

/**
 * @typedef {{
 *   surface?: string,
 *   version?: string,
 *   storage?: StorageLike | null,
 *   location?: LocationLike | null,
 *   navigator?: NavigatorLike | null,
 *   onReport?: ((payload: ClientErrorRecord, error: unknown) => void) | null,
 *   transport?: ((payload: ClientErrorRecord) => void | Promise<void>) | null,
 *   beaconUrl?: string | null,
 *   skipTransportWhenOffline?: boolean,
 *   now?: () => number,
 *   maxEntries?: number,
 *   dedupeWindowMs?: number,
 *   rateLimitWindowMs?: number,
 *   maxReportsPerWindow?: number
 * }} ClientErrorReporterOptions
 */

/** @type {ClientErrorRecord[]} */
let defaultMemoryBuffer = [];
let recordCounter = 0;

function getDefaultAppVersion() {
    try {
        if (typeof __APP_VERSION__ !== 'undefined' && __APP_VERSION__) {
            return String(__APP_VERSION__);
        }
    } catch {
        // Ignore missing build-time define in non-bundled environments.
    }
    return 'dev';
}

/**
 * @returns {StorageLike | null}
 */
function getDefaultStorage() {
    try {
        if (typeof globalThis.sessionStorage !== 'undefined' && globalThis.sessionStorage) {
            return globalThis.sessionStorage;
        }
    } catch {
        // Private browsing or restricted sandboxes may throw on sessionStorage access.
    }
    return null;
}

/**
 * @returns {LocationLike | null}
 */
function getDefaultLocation() {
    try {
        if (typeof globalThis.location !== 'undefined' && globalThis.location) {
            return globalThis.location;
        }
    } catch {
        // Ignore restricted location access.
    }
    return null;
}

/**
 * @returns {NavigatorLike | null}
 */
function getDefaultNavigator() {
    try {
        if (typeof globalThis.navigator !== 'undefined' && globalThis.navigator) {
            return globalThis.navigator;
        }
    } catch {
        // Ignore restricted navigator access.
    }
    return null;
}

/**
 * @param {any} error
 * @returns {boolean}
 */
export function isBenignCancellationError(error) {
    if (!error) return false;
    if (error.name === 'AbortError' || error.name === 'CancelledError') return true;
    if (error.code === 'REQUEST_ABORTED') return true;
    if (error.revert === true) return true;
    return false;
}

/**
 * Redacts PII and secrets (emails, JWTs, bearer tokens, UUIDs, sensitive query/hash params)
 * before storing or reporting diagnostic text.
 *
 * @param {unknown} value
 * @param {number} [maxLength]
 * @returns {string}
 */
export function scrubDiagnosticText(value, maxLength = DEFAULT_MAX_MESSAGE_LENGTH) {
    if (value == null) return '';
    const raw = String(value)
        .replace(SENSITIVE_PARAM_PATTERN, '$1[redacted]')
        .replace(BEARER_PATTERN, '$1 [redacted-token]')
        .replace(JWT_PATTERN, '[redacted-jwt]')
        .replace(EMAIL_PATTERN, '[redacted-email]')
        .replace(UUID_PATTERN, '[redacted-id]')
        .trim();
    if (maxLength > 0 && raw.length > maxLength) {
        return `${raw.slice(0, Math.max(0, maxLength - 1))}…`;
    }
    return raw;
}

/**
 * Extracts a privacy-safe route (pathname + scrubbed hash path only, never query strings or auth hashes).
 *
 * @param {LocationLike | null} [locationLike]
 * @returns {string}
 */
export function sanitizeDiagnosticRoute(locationLike = getDefaultLocation()) {
    if (!locationLike) return '';
    const pathname = typeof locationLike.pathname === 'string' ? locationLike.pathname : '';
    const rawHash = typeof locationLike.hash === 'string' ? locationLike.hash : '';
    let safeHash = '';
    if (rawHash.startsWith('#')) {
        const hashWithoutQuery = rawHash.split('?')[0] || '';
        const hashBody = hashWithoutQuery.slice(1);
        if (SENSITIVE_HASH_PARAM_PATTERN.test(hashBody)) {
            safeHash = '#[redacted]';
        } else {
            safeHash = hashWithoutQuery;
        }
    }
    return scrubDiagnosticText(`${pathname}${safeHash}`, 200);
}

/**
 * @param {unknown} stack
 * @returns {string | null}
 */
function scrubStackTrace(stack) {
    if (typeof stack !== 'string' || !stack.trim()) return null;
    const lines = stack
        .split('\n')
        .map(line => line.trim().replace(STACK_URL_QUERY_PATTERN, '$1'))
        .filter(Boolean)
        .slice(0, DEFAULT_MAX_STACK_LINES);
    if (!lines.length) return null;
    return scrubDiagnosticText(lines.join('\n'), DEFAULT_MAX_STACK_LENGTH);
}

/**
 * @param {StorageLike | null} storage
 * @param {ClientErrorRecord[]} fallbackBuffer
 * @returns {ClientErrorRecord[]}
 */
function readRecordsFromStorage(storage, fallbackBuffer) {
    if (!storage) return fallbackBuffer.slice();
    try {
        const raw = storage.getItem(CLIENT_ERROR_LOG_STORAGE_KEY);
        if (!raw) return fallbackBuffer.slice();
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return fallbackBuffer.slice();
        return parsed.filter(item => item && typeof item === 'object' && typeof item.message === 'string');
    } catch {
        return fallbackBuffer.slice();
    }
}

/**
 * @param {StorageLike | null} storage
 * @param {ClientErrorRecord[]} records
 * @returns {boolean}
 */
function writeRecordsToStorage(storage, records) {
    if (!storage) return false;
    try {
        storage.setItem(CLIENT_ERROR_LOG_STORAGE_KEY, JSON.stringify(records));
        return true;
    } catch {
        // Retry once with a compact slice if sessionStorage quota is tight.
        try {
            const compact = records.slice(-10).map(entry => ({ ...entry, stack: null }));
            storage.setItem(CLIENT_ERROR_LOG_STORAGE_KEY, JSON.stringify(compact));
            return true;
        } catch {
            // Keep diagnostics in memory without throwing.
            return false;
        }
    }
}

/**
 * @param {ClientErrorRecord[]} targetBuffer
 * @param {ClientErrorRecord[]} nextRecords
 */
function replaceBuffer(targetBuffer, nextRecords) {
    targetBuffer.length = 0;
    for (const item of nextRecords) targetBuffer.push(item);
}

/**
 * Returns recent sanitized client error records from sessionStorage or memory.
 *
 * @param {{ storage?: StorageLike | null, limit?: number }} [options]
 * @returns {ClientErrorRecord[]}
 */
export function getRecentClientErrors({ storage, limit } = {}) {
    const resolvedStorage = storage === undefined ? getDefaultStorage() : storage;
    const fallback = storage === undefined ? defaultMemoryBuffer : [];
    const records = readRecordsFromStorage(resolvedStorage, fallback);
    if (typeof limit === 'number' && limit >= 0) {
        return records.slice(-limit);
    }
    return records;
}

/**
 * Clears stored sanitized client error records.
 *
 * @param {{ storage?: StorageLike | null }} [options]
 */
export function clearClientErrors({ storage } = {}) {
    const resolvedStorage = storage === undefined ? getDefaultStorage() : storage;
    if (storage === undefined) {
        defaultMemoryBuffer = [];
    }
    if (resolvedStorage) {
        try {
            if (typeof resolvedStorage.removeItem === 'function') {
                resolvedStorage.removeItem(CLIENT_ERROR_LOG_STORAGE_KEY);
            } else {
                resolvedStorage.setItem(CLIENT_ERROR_LOG_STORAGE_KEY, '[]');
            }
        } catch {
            // Ignore storage cleanup errors.
        }
    }
}

/**
 * @param {{
 *   surface: string,
 *   kind: string,
 *   error: any,
 *   fallbackMessage?: string,
 *   route: string,
 *   version: string,
 *   timestamp: string
 * }} input
 * @returns {ClientErrorRecord}
 */
function buildClientErrorRecord({ surface, kind, error, fallbackMessage = 'Unexpected error', route, version, timestamp }) {
    const rawName = error && typeof error.name === 'string' && error.name.trim() ? error.name.trim() : 'Error';
    const rawCode = error && error.code != null && String(error.code).trim() ? String(error.code).trim() : null;
    const rawMessage =
        (error && typeof error.message === 'string' && error.message.trim()) ||
        (typeof error === 'string' && error.trim()) ||
        fallbackMessage ||
        'Unexpected error';

    const name = scrubDiagnosticText(rawName, 80) || 'Error';
    const code = rawCode ? scrubDiagnosticText(rawCode, 80) : null;
    const message = scrubDiagnosticText(rawMessage, DEFAULT_MAX_MESSAGE_LENGTH) || 'Unexpected error';
    const stack = scrubStackTrace(error?.stack);
    const fingerprint = [surface, kind, name, code || '', message.slice(0, 120)].join('|');

    recordCounter += 1;
    return {
        id: `err_${recordCounter}`,
        surface,
        kind,
        name,
        code,
        message,
        stack,
        route,
        version,
        timestamp,
        count: 1,
        fingerprint
    };
}

/**
 * Creates a bounded, privacy-safe, deduplicated, rate-limited client error reporter.
 *
 * @param {ClientErrorReporterOptions} [options]
 */
export function createClientErrorReporter({
    surface = 'app',
    version = getDefaultAppVersion(),
    storage,
    location,
    navigator: navigatorOverride,
    onReport = (payload, error) => console.error(`[${payload.surface}] Unhandled ${payload.kind}:`, error),
    transport = null,
    beaconUrl = null,
    skipTransportWhenOffline = true,
    now = () => Date.now(),
    maxEntries = DEFAULT_MAX_ENTRIES,
    dedupeWindowMs = DEFAULT_DEDUPE_WINDOW_MS,
    rateLimitWindowMs = DEFAULT_RATE_LIMIT_WINDOW_MS,
    maxReportsPerWindow = DEFAULT_MAX_REPORTS_PER_WINDOW
} = {}) {
    const useDefaultStorage = storage === undefined;
    const resolvedStorage = useDefaultStorage ? getDefaultStorage() : storage;
    /** @type {ClientErrorRecord[]} */
    const localBuffer = useDefaultStorage ? defaultMemoryBuffer : [];
    /** @type {Map<string, number>} */
    const recentFingerprints = new Map();
    /** @type {number[]} */
    const reportTimestamps = [];
    let isReporting = false;
    let storageWriteFailed = false;

    const getBuffer = () => (useDefaultStorage ? defaultMemoryBuffer : localBuffer);
    const readActiveRecords = () =>
        storageWriteFailed ? getBuffer().slice() : readRecordsFromStorage(resolvedStorage, getBuffer());
    const persistActiveRecords = records => {
        replaceBuffer(getBuffer(), records);
        if (resolvedStorage) {
            storageWriteFailed = !writeRecordsToStorage(resolvedStorage, records);
        }
    };

    /**
     * @param {number} [limit]
     * @returns {ClientErrorRecord[]}
     */
    function getRecentErrors(limit) {
        const records = readActiveRecords();
        if (typeof limit === 'number' && limit >= 0) {
            return records.slice(-limit);
        }
        return records;
    }

    function clearErrors() {
        recentFingerprints.clear();
        reportTimestamps.length = 0;
        storageWriteFailed = false;
        if (useDefaultStorage) {
            clearClientErrors();
        } else {
            localBuffer.length = 0;
            clearClientErrors({ storage: resolvedStorage });
        }
    }

    /**
     * @param {ClientErrorRecord} record
     */
    function dispatchTransport(record) {
        const nav = navigatorOverride === undefined ? getDefaultNavigator() : navigatorOverride;
        if (skipTransportWhenOffline && nav && nav.onLine === false) {
            return;
        }
        if (typeof transport === 'function') {
            try {
                const outcome = transport(record);
                if (outcome && typeof outcome.catch === 'function') {
                    outcome.catch(() => {});
                }
            } catch {
                // Never allow a failing telemetry sink to throw back into app code.
            }
            return;
        }
        if (typeof beaconUrl === 'string' && beaconUrl.length > 0 && nav && typeof nav.sendBeacon === 'function') {
            try {
                nav.sendBeacon(beaconUrl, JSON.stringify(record));
            } catch {
                // Ignore beacon failures.
            }
        }
    }

    /**
     * @param {unknown} error
     * @param {{ kind?: string, fallbackMessage?: string, location?: LocationLike | null }} [context]
     * @returns {ClientErrorReportResult}
     */
    function report(error, { kind = 'error', fallbackMessage = 'Unexpected error', location: callLocation } = {}) {
        if (isReporting || isBenignCancellationError(error)) {
            return {
                recorded: false,
                reported: false,
                deduplicated: false,
                rateLimited: false,
                record: null
            };
        }

        const currentTime = now();
        const timestamp = new Date(currentTime).toISOString();
        const resolvedLocation =
            callLocation !== undefined ? callLocation : location === undefined ? getDefaultLocation() : location;
        const route = sanitizeDiagnosticRoute(resolvedLocation);
        const record = buildClientErrorRecord({
            surface,
            kind,
            error,
            fallbackMessage,
            route,
            version,
            timestamp
        });

        const records = readActiveRecords();
        const lastSeenAt = recentFingerprints.get(record.fingerprint);

        if (dedupeWindowMs > 0 && lastSeenAt !== undefined && currentTime - lastSeenAt < dedupeWindowMs) {
            const existingIndex = records.findIndex(item => item.fingerprint === record.fingerprint);
            const existing = existingIndex >= 0 ? records[existingIndex] : null;
            if (existing) {
                existing.count = (typeof existing.count === 'number' ? existing.count : 1) + 1;
                existing.timestamp = timestamp;
                persistActiveRecords(records);
                return {
                    recorded: true,
                    reported: false,
                    deduplicated: true,
                    rateLimited: false,
                    record: existing
                };
            }
        }

        const boundedLimit = Math.max(1, maxEntries);
        records.push(record);
        const nextRecords = records.length > boundedLimit ? records.slice(-boundedLimit) : records;
        persistActiveRecords(nextRecords);

        recentFingerprints.set(record.fingerprint, currentTime);
        if (recentFingerprints.size > boundedLimit * 2) {
            for (const [key, seenAt] of recentFingerprints.entries()) {
                if (currentTime - seenAt >= dedupeWindowMs) {
                    recentFingerprints.delete(key);
                }
            }
        }

        while (reportTimestamps.length > 0 && currentTime - reportTimestamps[0] >= rateLimitWindowMs) {
            reportTimestamps.shift();
        }
        if (maxReportsPerWindow > 0 && reportTimestamps.length >= maxReportsPerWindow) {
            return {
                recorded: true,
                reported: false,
                deduplicated: false,
                rateLimited: true,
                record
            };
        }
        reportTimestamps.push(currentTime);

        isReporting = true;
        try {
            if (typeof onReport === 'function') {
                try {
                    onReport(record, error);
                } catch {
                    // Isolate custom report callback failures.
                }
            }
            dispatchTransport(record);
        } finally {
            isReporting = false;
        }

        return {
            recorded: true,
            reported: true,
            deduplicated: false,
            rateLimited: false,
            record
        };
    }

    return {
        report,
        getRecentErrors,
        clearErrors
    };
}

/**
 * One-shot helper for recording and optionally reporting a caught application error.
 *
 * @param {unknown} error
 * @param {ClientErrorReporterOptions & { kind?: string, fallbackMessage?: string }} [options]
 * @returns {ClientErrorReportResult}
 */
export function reportClientError(error, { kind = 'caught', fallbackMessage = 'Unexpected error', ...options } = {}) {
    const reporter = createClientErrorReporter({
        dedupeWindowMs: 0,
        maxReportsPerWindow: 0,
        ...options
    });
    return reporter.report(error, { kind, fallbackMessage });
}

/**
 * @param {ClientErrorReporterOptions & {
 *   target?: EventTarget | null,
 *   onNotify?: ((message: string) => void) | null,
 *   throttleMs?: number,
 *   exposeDiagnostics?: boolean
 * }} [options]
 */
export function installGlobalErrorBoundary({
    surface = 'app',
    version = getDefaultAppVersion(),
    target = globalThis.window,
    onNotify = null,
    onReport = (payload, error) => console.error(`[${payload.surface}] Unhandled ${payload.kind}:`, error),
    transport = null,
    beaconUrl = null,
    skipTransportWhenOffline = true,
    storage,
    location,
    navigator: navigatorOverride,
    now = () => Date.now(),
    throttleMs = DEFAULT_THROTTLE_MS,
    maxEntries = DEFAULT_MAX_ENTRIES,
    dedupeWindowMs = DEFAULT_DEDUPE_WINDOW_MS,
    rateLimitWindowMs = DEFAULT_RATE_LIMIT_WINDOW_MS,
    maxReportsPerWindow = DEFAULT_MAX_REPORTS_PER_WINDOW,
    exposeDiagnostics = true
} = {}) {
    if (!target || typeof target.addEventListener !== 'function') {
        return () => {};
    }

    const reporter = createClientErrorReporter({
        surface,
        version,
        storage,
        location,
        navigator: navigatorOverride,
        onReport,
        transport,
        beaconUrl,
        skipTransportWhenOffline,
        now,
        maxEntries,
        dedupeWindowMs,
        rateLimitWindowMs,
        maxReportsPerWindow
    });

    if (exposeDiagnostics && typeof globalThis.window !== 'undefined' && target === globalThis.window) {
        globalThis.window.__sparksDiagnostics = Object.freeze({
            surface,
            version,
            getRecentErrors: limit => reporter.getRecentErrors(limit),
            clearErrors: () => reporter.clearErrors()
        });
    }

    let lastNotifiedAt = -Infinity;

    /**
     * @param {string} kind
     * @param {unknown} error
     * @param {string} [fallbackMessage]
     */
    function handleFailure(kind, error, fallbackMessage = 'Unexpected error') {
        const result = reporter.report(error, { kind, fallbackMessage });
        if (!result.recorded || result.deduplicated) return;

        const currentTime = now();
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
