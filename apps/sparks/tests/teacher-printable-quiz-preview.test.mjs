import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { cloneTeacherPreviewData } from '../js/teacherPreviewData.js';

const source = await readFile(new URL('../js/teacherUnitPreviewTab.js', import.meta.url), 'utf8');
const createPreviewOpener = new Function('cloneTeacherPreviewData', 'loadVocabularyFile', 'vocabularyRepository', 'notifications', 'createUniqueId', 'document', 'window', 'BroadcastChannel', 'setTimeout', 'clearTimeout',
    `${source.replace(/^import .*;\n/gm, '').replace(/^export /gm, '')}\nreturn openTeacherUnitPreviewTab;`);

function previewHarness({ blocked = false } = {}) {
    const channels = [], errors = [], listeners = new Map();
    const tab = { opener: {}, location: { replace(url) { this.url = url; } } };
    const document = { baseURI: 'https://example.test/teacher.html' };
    const window = {
        open: () => blocked ? null : tab,
        addEventListener: (name, listener) => listeners.set(name, listener),
        removeEventListener: name => listeners.delete(name)
    };
    class PreviewChannel {
        constructor(name) { this.name = name; this.messages = []; channels.push(this); }
        postMessage(message) { this.messages.push(message); }
        close() { this.closed = true; }
    }
    const rejectBackend = () => { throw new Error('Preview must not read the backend'); };
    const open = createPreviewOpener(cloneTeacherPreviewData, rejectBackend, { get: rejectBackend },
        { error: message => errors.push(message) }, () => '12345678-1234-1234-1234-123456789abc', document, window, PreviewChannel, () => 1, () => {});
    return { open, channels, errors, listeners, tab };
}

test('printable quiz preview sends an isolated current-state snapshot without reading the backend', async () => {
    const harness = previewHarness();
    const state = { meta: { title: 'Unsaved title' }, questions: [{ prompt: 'Original question' }] };
    await harness.open({}, state, 'printable-quiz');
    assert.equal(harness.tab.opener, null);
    assert.match(harness.tab.location.url, /student-preview.html#preview=/);
    const channel = harness.channels[0];
    assert.equal(channel.messages.length, 0);
    state.questions[0].prompt = 'Later edit';
    channel.onmessage({ data: { type: 'ready' } });
    assert.deepEqual(channel.messages, [{ type: 'payload', payload: {
        type: 'teacher-printable-quiz-preview', state: { meta: { title: 'Unsaved title' }, questions: [{ prompt: 'Original question' }] }
    } }]);
    channel.onmessage({ data: { type: 'received' } });
    assert.equal(channel.closed, true);
    assert.equal(harness.listeners.size, 0);
    assert.deepEqual(harness.errors, []);
});

test('blocked quiz preview explains popup permission and releases its channel', async () => {
    const harness = previewHarness({ blocked: true });
    await harness.open({}, {}, 'printable-quiz');
    assert.match(harness.errors[0], /Allow pop-ups/);
    assert.equal(harness.channels[0].closed, true);
    assert.equal(harness.listeners.size, 0);
});

test('disposed quiz does not open a preview', async () => {
    const harness = previewHarness();
    await harness.open({}, {}, 'printable-quiz', () => false);
    assert.equal(harness.channels.length, 0);
});

test('closing the editor before preview startup cancels delivery of its quiz data', async () => {
    const harness = previewHarness();
    let current = true;
    await harness.open({}, { questions: [] }, 'printable-quiz', () => current);
    current = false;
    harness.channels[0].onmessage({ data: { type: 'ready' } });
    assert.deepEqual(harness.channels[0].messages, [{ type: 'error', message: 'Preview cancelled. Open it again from the editor.' }]);
});
