import assert from 'node:assert/strict';
import test from 'node:test';
import {
    CLIENT_ERROR_LOG_STORAGE_KEY,
    clearClientErrors,
    getRecentClientErrors,
    installGlobalErrorBoundary,
    isBenignCancellationError,
    sanitizeDiagnosticRoute,
    scrubDiagnosticText
} from '../js/ui/errorBoundary.js';

function createEventTargetStub() {
    const listeners = new Map();
    return {
        addEventListener(type, fn) {
            if (!listeners.has(type)) listeners.set(type, new Set());
            listeners.get(type).add(fn);
        },
        removeEventListener(type, fn) {
            listeners.get(type)?.delete(fn);
        },
        emit(type, event) {
            for (const fn of listeners.get(type) || []) fn(event);
        },
        listenerCount(type) {
            return listeners.get(type)?.size || 0;
        }
    };
}

function createMemoryStorage() {
    const map = new Map();
    return {
        getItem(key) {
            return map.has(key) ? map.get(key) : null;
        },
        setItem(key, value) {
            map.set(key, String(value));
        },
        removeItem(key) {
            map.delete(key);
        }
    };
}

test('global error boundary reports unexpected errors, ignores cancellations, throttles notices, and uninstalls cleanly', () => {
    const target = createEventTargetStub();
    const storage = createMemoryStorage();
    const notices = [];
    const reports = [];
    let clock = 1000;

    const uninstall = installGlobalErrorBoundary({
        surface: 'student',
        target,
        storage,
        onNotify: message => notices.push(message),
        onReport: payload => reports.push(payload),
        now: () => clock,
        throttleMs: 5000
    });

    assert.equal(target.listenerCount('error'), 1);
    assert.equal(target.listenerCount('unhandledrejection'), 1);

    const abortError = new DOMException('Cancelled', 'AbortError');
    assert.equal(isBenignCancellationError(abortError), true);
    target.emit('unhandledrejection', { reason: abortError });
    target.emit('unhandledrejection', { reason: { code: 'REQUEST_ABORTED' } });
    target.emit('unhandledrejection', { reason: { revert: true } });
    assert.equal(reports.length, 0);
    assert.equal(notices.length, 0);

    target.emit('error', { error: new Error('Boom 1') });
    clock += 1000;
    target.emit('unhandledrejection', { reason: new Error('Boom 2') });
    assert.equal(reports.length, 2);
    assert.equal(reports[0].surface, 'student');
    assert.equal(reports[0].kind, 'error');
    assert.equal(reports[1].kind, 'unhandledrejection');
    assert.equal(notices.length, 1);

    clock += 5000;
    target.emit('error', { message: 'Boom 3' });
    assert.equal(reports.length, 3);
    assert.equal(notices.length, 2);

    assert.deepEqual(
        getRecentClientErrors({ storage }).map(item => item.message),
        ['Boom 1', 'Boom 2', 'Boom 3']
    );

    uninstall();
    assert.equal(target.listenerCount('error'), 0);
    assert.equal(target.listenerCount('unhandledrejection'), 0);
});

test('scrubDiagnosticText and sanitizeDiagnosticRoute redact PII, tokens, UUIDs, and query secrets', () => {
    const sampleJwt = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c';
    const scrubbed = scrubDiagnosticText(
        `Failed for maria.lopez@school.edu with Bearer abc123.token and jwt ${sampleJwt} on user 123e4567-e89b-12d3-a456-426614174000 https://example.com?access_token=topsecret&email=test@x.com`
    );

    assert.equal(scrubbed.includes('maria.lopez@school.edu'), false);
    assert.equal(scrubbed.includes('abc123.token'), false);
    assert.equal(scrubbed.includes(sampleJwt), false);
    assert.equal(scrubbed.includes('123e4567-e89b-12d3-a456-426614174000'), false);
    assert.equal(scrubbed.includes('topsecret'), false);
    assert.ok(scrubbed.includes('[redacted-email]'));
    assert.ok(scrubbed.includes('Bearer [redacted-token]'));
    assert.ok(scrubbed.includes('[redacted-jwt]'));
    assert.ok(scrubbed.includes('[redacted-id]'));

    assert.equal(
        sanitizeDiagnosticRoute({
            pathname: '/student.html',
            hash: '#/unit/123e4567-e89b-12d3-a456-426614174000?code=secret123'
        }),
        '/student.html#/unit/[redacted-id]'
    );
    assert.equal(
        sanitizeDiagnosticRoute({
            pathname: '/teacher.html',
            hash: '#access_token=abc&refresh_token=def&type=recovery'
        }),
        '/teacher.html#[redacted]'
    );

    const target = createEventTargetStub();
    const storage = createMemoryStorage();
    const err = new TypeError('Token failed for student@school.org');
    err.stack = [
        'TypeError: Token failed for student@school.org',
        '    at loadUnit (https://sparks.test/js/student.js?token=secret999:12:4)'
    ].join('\n');

    installGlobalErrorBoundary({
        surface: 'student',
        target,
        storage,
        location: { pathname: '/student.html', hash: '#/units' },
        onNotify: () => {},
        onReport: null
    });
    target.emit('error', { error: err });

    const [recorded] = getRecentClientErrors({ storage });
    assert.equal(recorded.message.includes('student@school.org'), false);
    assert.equal(recorded.stack.includes('secret999'), false);
    assert.equal(recorded.route, '/student.html#/units');
});

test('error boundary deduplicates repeated errors and enforces sliding-window rate limits', () => {
    const target = createEventTargetStub();
    const storage = createMemoryStorage();
    const reported = [];
    const transported = [];
    let clock = 10_000;

    installGlobalErrorBoundary({
        surface: 'teacher',
        version: '1.2.3',
        target,
        storage,
        now: () => clock,
        dedupeWindowMs: 30_000,
        rateLimitWindowMs: 60_000,
        maxReportsPerWindow: 3,
        onNotify: () => {},
        onReport: payload => reported.push(payload),
        transport: payload => transported.push(payload)
    });

    target.emit('error', { error: new Error('Same failure') });
    clock += 5_000;
    target.emit('error', { error: new Error('Same failure') });
    assert.equal(reported.length, 1);
    assert.equal(transported.length, 1);
    assert.equal(getRecentClientErrors({ storage }).length, 1);
    assert.equal(getRecentClientErrors({ storage })[0].count, 2);

    clock += 1_000;
    target.emit('error', { error: new Error('Distinct 2') });
    clock += 1_000;
    target.emit('error', { error: new Error('Distinct 3') });
    clock += 1_000;
    target.emit('error', { error: new Error('Distinct 4') });
    assert.equal(reported.length, 3);
    assert.equal(transported.length, 3);
    assert.equal(getRecentClientErrors({ storage }).length, 4);

    clock += 61_000;
    target.emit('error', { error: new Error('Distinct 5') });
    assert.equal(reported.length, 4);
    assert.equal(transported.length, 4);
});

test('error ring buffer enforces maxEntries cap, tolerates storage quota errors, and isolates failing/offline transports', () => {
    const target = createEventTargetStub();
    const storage = createMemoryStorage();

    installGlobalErrorBoundary({
        surface: 'student',
        target,
        storage,
        maxEntries: 5,
        dedupeWindowMs: 0,
        maxReportsPerWindow: 0,
        onNotify: () => {},
        onReport: null
    });

    for (let i = 1; i <= 8; i += 1) {
        target.emit('error', { error: new Error(`Failure ${i}`) });
    }
    assert.deepEqual(
        getRecentClientErrors({ storage }).map(entry => entry.message),
        ['Failure 4', 'Failure 5', 'Failure 6', 'Failure 7', 'Failure 8']
    );
    assert.equal(getRecentClientErrors({ storage, limit: 2 }).length, 2);

    clearClientErrors({ storage });
    assert.equal(storage.getItem(CLIENT_ERROR_LOG_STORAGE_KEY), null);
    assert.equal(getRecentClientErrors({ storage }).length, 0);

    // Offline transport is skipped, while quota-failing storage and throwing transports never throw.
    const offlineTarget = createEventTargetStub();
    const sent = [];
    installGlobalErrorBoundary({
        surface: 'student',
        target: offlineTarget,
        storage: { getItem: () => null, setItem: () => { throw new Error('QuotaExceededError'); } },
        navigator: { onLine: false },
        onNotify: () => {},
        onReport: () => { throw new Error('onReport exploded'); },
        transport: payload => sent.push(payload)
    });
    assert.doesNotThrow(() => offlineTarget.emit('error', { error: new Error('Offline bug') }));
    assert.equal(sent.length, 0);

    const onlineTarget = createEventTargetStub();
    installGlobalErrorBoundary({
        surface: 'teacher',
        target: onlineTarget,
        storage: null,
        navigator: { onLine: true },
        onNotify: () => {},
        onReport: null,
        transport: () => Promise.reject(new Error('async transport exploded'))
    });
    assert.doesNotThrow(() => onlineTarget.emit('error', { error: new Error('Async sink failure') }));
});
