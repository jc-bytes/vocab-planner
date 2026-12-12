const DEFAULT_THROTTLE_MS = 15_000;

export function isBenignCancellationError(error) {
    if (!error) return false;
    if (error.name === 'AbortError' || error.name === 'CancelledError') return true;
    if (error.code === 'REQUEST_ABORTED') return true;
    if (error.revert === true) return true;
    return false;
}

/**
 * @param {{
 *   surface?: string,
 *   target?: EventTarget | null,
 *   onNotify?: ((message: string) => void) | null,
 *   onReport?: (payload: any, error: any) => void,
 *   now?: () => number,
 *   throttleMs?: number
 * }} [options]
 */
export function installGlobalErrorBoundary({
    surface = 'app',
    target = globalThis.window,
    onNotify = null,
    onReport = (payload, error) => console.error(`[${payload.surface}] Unhandled ${payload.kind}:`, error),
    now = () => Date.now(),
    throttleMs = DEFAULT_THROTTLE_MS
} = {}) {
    if (!target || typeof target.addEventListener !== 'function') {
        return () => {};
    }

    let lastNotifiedAt = -Infinity;

    function handleFailure(kind, error, fallbackMessage = 'Unexpected error') {
        if (isBenignCancellationError(error)) return;
        const message = String(error?.message || fallbackMessage || 'Unexpected error');
        const payload = {
            surface,
            kind,
            message,
            timestamp: new Date(now()).toISOString()
        };
        onReport(payload, error);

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

    const onError = event => {
        const error = event?.error || (event?.message ? new Error(event.message) : null);
        handleFailure('error', error, event?.message);
    };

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
