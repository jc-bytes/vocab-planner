// Preview runs the real activities, with browser storage kept in this frame only.
function memoryStorage() {
    const values = new Map();
    return { get length() { return values.size; }, key: index => [...values.keys()][index] ?? null,
        getItem: key => values.get(String(key)) ?? null,
        setItem: (key, value) => values.set(String(key), String(value)),
        removeItem: key => values.delete(String(key)), clear: () => values.clear() };
}
let started = false;
async function start(payload) {
    if (started || !['teacher-unit-preview', 'teacher-spark-preview', 'teacher-printable-quiz-preview'].includes(payload?.type)) return;
    started = true;
    try {
        Object.defineProperty(window, 'localStorage', { value: memoryStorage(), configurable: true });
        Object.defineProperty(window, 'sessionStorage', { value: memoryStorage(), configurable: true });
        document.querySelector('[role="status"]').textContent = 'Loading activities…';
        if (payload.type === 'teacher-printable-quiz-preview') {
            const { mountTeacherPrintableQuizPreview } = await import('./teacherPrintableQuizPreviewRuntime.js');
            await mountTeacherPrintableQuizPreview(payload.state);
        } else if (payload.type === 'teacher-spark-preview') {
            const { mountTeacherSparkPreview } = await import('./teacherSparkPreviewRuntime.js');
            await mountTeacherSparkPreview(payload.spark, payload.grade);
        } else {
            const { mountTeacherUnitPreview } = await import('./teacherPreviewRuntime.js');
            await mountTeacherUnitPreview(payload.vocab, payload.subjects, payload.initialActivity);
        }
        parent.postMessage({ type: 'teacher-unit-preview-mounted' }, location.origin);
    } catch (error) {
        const message = `Preview could not load. ${error.message}`;
        document.body.textContent = message;
        parent.postMessage({ type: 'teacher-unit-preview-error', message }, location.origin);
    }
}
if (window.parent !== window) {
    const payload = /** @type {any} */ (window.frameElement)?.teacherPreviewPayload;
    if (payload) void start(payload);
    else {
        // Retain message startup for standalone integration harnesses.
        const receive = event => {
            if (event.source !== parent || event.origin !== location.origin) return;
            if (!['teacher-unit-preview', 'teacher-spark-preview'].includes(event.data?.type)) return;
            window.removeEventListener('message', receive); void start(event.data);
        };
        window.addEventListener('message', receive);
        parent.postMessage({ type: 'teacher-unit-preview-ready' }, location.origin);
    }
} else {
    const token = new URLSearchParams(location.hash.slice(1)).get('preview');
    const showError = message => {
        document.querySelector('[role="status"]').textContent = message;
    };
    if (token && /^[a-f0-9-]{36}$/i.test(token)) {
        const channel = new BroadcastChannel(`teacher-unit-preview:${token}`);
        const timeout = setTimeout(() => {
            channel.close();
            showError('This preview has expired. Close this tab and open a new preview from the Library.');
        }, 30000);
        channel.onmessage = event => {
            if (!['payload', 'error'].includes(event.data?.type)) return;
            channel.postMessage({ type: 'received' });
            clearTimeout(timeout);
            channel.close();
            if (event.data.type === 'error') showError(event.data.message);
            else void start(event.data.payload);
        };
        channel.postMessage({ type: 'ready' });
        window.addEventListener('pagehide', () => { clearTimeout(timeout); channel.close(); }, { once: true });
    } else {
        showError('Open a student preview from the Library.');
    }
}
