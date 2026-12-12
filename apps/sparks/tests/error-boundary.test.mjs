import assert from 'node:assert/strict';
import test from 'node:test';
import {
    CLIENT_ERROR_LOG_STORAGE_KEY,
    clearClientErrors,
    createClientErrorReporter,
    getRecentClientErrors,
    installGlobalErrorBoundary,
    isBenignCancellationError,
    reportClientError,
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

    // Benign cancellations must not report or notify.
    const abortError = new DOMException('Cancelled', 'AbortError');
    assert.equal(isBenignCancellationError(abortError), true);
    target.emit('unhandledrejection', { reason: abortError });
    target.emit('unhandledrejection', { reason: { code: 'REQUEST_ABORTED' } });
    target.emit('unhandledrejection', { reason: { revert: true } });
    assert.equal(reports.length, 0);
    assert.equal(notices.length, 0);

    // Unexpected errors report and notify once inside throttle window.
    target.emit('error', { error: new Error('Boom 1') });
    clock += 1000;
    target.emit('unhandledrejection', { reason: new Error('Boom 2') });
    assert.equal(reports.length, 2);
    assert.equal(reports[0].surface, 'student');
    assert.equal(reports[0].kind, 'error');
    assert.equal(reports[1].kind, 'unhandledrejection');
    assert.equal(notices.length, 1);

    // After throttle window expires, notifications resume.
    clock += 5000;
    target.emit('error', { message: 'Boom 3' });
    assert.equal(reports.length, 3);
    assert.equal(notices.length, 2);

    // Records are stored in the bounded diagnostic log.
    const stored = getRecentClientErrors({ storage });
    assert.equal(stored.length, 3);
    assert.deepEqual(
        stored.map(item => item.message),
        ['Boom 1', 'Boom 2', 'Boom 3']
    );

    // Uninstall detaches both listeners.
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
    assert.equal(scrubbed.includes('test@x.com'), false);
    assert.ok(scrubbed.includes('[redacted-email]'));
    assert.ok(scrubbed.includes('Bearer [redacted-token]'));
    assert.ok(scrubbed.includes('[redacted-jwt]'));
    assert.ok(scrubbed.includes('[redacted-id]'));

    // Route sanitizer drops search params, scrubs hash queries and OAuth callback hashes.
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

    // Stack frames also have query strings and secrets scrubbed.
    const storage = createMemoryStorage();
    const err = new TypeError('Token failed for student@school.org');
    err.stack = [
        'TypeError: Token failed for student@school.org',
        '    at loadUnit (https://sparks.test/js/student.js?token=secret999:12:4)',
        '    at run (https://sparks.test/js/app.js:40:2)'
    ].join('\n');

    const result = reportClientError(err, {
        surface: 'student',
        storage,
        location: { pathname: '/student.html', hash: '#/units' },
        onReport: null
    });

    assert.equal(result.recorded, true);
    assert.equal(result.record?.message.includes('student@school.org'), false);
    assert.equal(result.record?.stack?.includes('secret999'), false);
    assert.equal(result.record?.route, '/student.html#/units');
});

test('error reporter deduplicates repeated errors and enforces sliding-window rate limits', () => {
    const storage = createMemoryStorage();
    const reported = [];
    const transported = [];
    let clock = 10_000;

    const reporter = createClientErrorReporter({
        surface: 'teacher',
        version: '1.2.3',
        storage,
        now: () => clock,
        dedupeWindowMs: 30_000,
        rateLimitWindowMs: 60_000,
        maxReportsPerWindow: 3,
        onReport: payload => reported.push(payload),
        transport: payload => transported.push(payload)
    });

    // Identical error repeated within dedupeWindowMs increments count without re-reporting.
    const first = reporter.report(new Error('Same failure'));
    clock += 5_000;
    const second = reporter.report(new Error('Same failure'));
    assert.equal(first.reported, true);
    assert.equal(second.deduplicated, true);
    assert.equal(second.reported, false);
    assert.equal(reported.length, 1);
    assert.equal(transported.length, 1);
    assert.equal(reporter.getRecentErrors().length, 1);
    assert.equal(reporter.getRecentErrors()[0].count, 2);

    // Distinct errors up to maxReportsPerWindow (3 total) report; the 4th is rate-limited.
    clock += 1_000;
    assert.equal(reporter.report(new Error('Distinct 2')).reported, true);
    clock += 1_000;
    assert.equal(reporter.report(new Error('Distinct 3')).reported, true);
    clock += 1_000;
    const fourth = reporter.report(new Error('Distinct 4'));
    assert.equal(fourth.recorded, true);
    assert.equal(fourth.reported, false);
    assert.equal(fourth.rateLimited, true);
    assert.equal(reported.length, 3);
    assert.equal(transported.length, 3);
    assert.equal(reporter.getRecentErrors().length, 4);

    // After sliding rate-limit window expires, reporting resumes.
    clock += 61_000;
    const fifth = reporter.report(new Error('Distinct 5'));
    assert.equal(fifth.reported, true);
    assert.equal(fifth.rateLimited, false);
    assert.equal(reported.length, 4);
    assert.equal(transported.length, 4);
});

test('error ring buffer enforces maxEntries cap, tolerates storage quota errors, and clears cleanly', () => {
    const storage = createMemoryStorage();
    const reporter = createClientErrorReporter({
        surface: 'student',
        storage,
        maxEntries: 5,
        dedupeWindowMs: 0,
        maxReportsPerWindow: 0,
        onReport: null
    });

    for (let i = 1; i <= 8; i += 1) {
        reporter.report(new Error(`Failure ${i}`));
    }

    const recent = getRecentClientErrors({ storage });
    assert.equal(recent.length, 5);
    assert.deepEqual(
        recent.map(entry => entry.message),
        ['Failure 4', 'Failure 5', 'Failure 6', 'Failure 7', 'Failure 8']
    );
    assert.equal(getRecentClientErrors({ storage, limit: 2 }).length, 2);

    clearClientErrors({ storage });
    assert.equal(storage.getItem(CLIENT_ERROR_LOG_STORAGE_KEY), null);
    assert.equal(getRecentClientErrors({ storage }).length, 0);

    // QuotaExceededError on storage falls back cleanly to in-memory buffer without losing records.
    const failingStorage = {
        getItem() {
            return null;
        },
        setItem() {
            throw new Error('QuotaExceededError');
        }
    };
    const fallbackReporter = createClientErrorReporter({
        surface: 'student',
        storage: failingStorage,
        dedupeWindowMs: 0,
        maxReportsPerWindow: 0,
        onReport: null
    });
    fallbackReporter.report(new Error('Stored in memory 1'));
    fallbackReporter.report(new Error('Stored in memory 2'));
    assert.deepEqual(
        fallbackReporter.getRecentErrors().map(entry => entry.message),
        ['Stored in memory 1', 'Stored in memory 2']
    );
});

test('telemetry respects offline state, supports sendBeacon, and isolates failing transports', () => {
    const storage = createMemoryStorage();
    const sent = [];

    const offlineReporter = createClientErrorReporter({
        surface: 'student',
        storage,
        navigator: {
            onLine: false,
            sendBeacon: (url, body) => {
                sent.push({ url, body });
                return true;
            }
        },
        beaconUrl: '/api/client-errors',
        onReport: null
    });
    const offlineResult = offlineReporter.report(new Error('Offline error'));
    assert.equal(offlineResult.recorded, true);
    assert.equal(sent.length, 0);

    const onlineReporter = createClientErrorReporter({
        surface: 'student',
        storage,
        navigator: {
            onLine: true,
            sendBeacon: (url, body) => {
                sent.push({ url, body });
                return true;
            }
        },
        beaconUrl: '/api/client-errors',
        dedupeWindowMs: 0,
        onReport: null
    });
    onlineReporter.report(new Error('Online beacon error'));
    assert.equal(sent.length, 1);
    assert.equal(sent[0].url, '/api/client-errors');
    assert.equal(JSON.parse(sent[0].body).message, 'Online beacon error');

    // Throwing sync & rejecting async transports never throw out of report().
    const throwingSyncReporter = createClientErrorReporter({
        surface: 'teacher',
        storage: null,
        onReport: () => {
            throw new Error('onReport exploded');
        },
        transport: () => {
            throw new Error('sync transport exploded');
        }
    });
    assert.doesNotThrow(() => throwingSyncReporter.report(new Error('App bug 1')));

    const rejectingAsyncReporter = createClientErrorReporter({
        surface: 'teacher',
        storage: null,
        onReport: null,
        transport: () => Promise.reject(new Error('async transport exploded'))
    });
    assert.doesNotThrow(() => rejectingAsyncReporter.report(new Error('App bug 2')));
});
