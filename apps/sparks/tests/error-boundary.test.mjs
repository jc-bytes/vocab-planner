import assert from 'node:assert/strict';
import test from 'node:test';
import { installGlobalErrorBoundary, isBenignCancellationError } from '../js/ui/errorBoundary.js';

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

test('global error boundary reports unexpected errors, ignores cancellations, throttles notices, and uninstalls cleanly', () => {
    const target = createEventTargetStub();
    const notices = [];
    const reports = [];
    let clock = 1000;

    const uninstall = installGlobalErrorBoundary({
        surface: 'student',
        target,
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

    // Uninstall detaches both listeners.
    uninstall();
    assert.equal(target.listenerCount('error'), 0);
    assert.equal(target.listenerCount('unhandledrejection'), 0);
});
