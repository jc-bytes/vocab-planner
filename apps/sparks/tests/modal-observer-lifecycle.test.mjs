import assert from 'node:assert/strict';
import test from 'node:test';

function createFakeClassList(initial = []) {
    const classes = new Set(initial);
    return {
        add: (...names) => names.forEach(name => classes.add(name)),
        remove: (...names) => names.forEach(name => classes.delete(name)),
        contains: name => classes.has(name)
    };
}

function createFakeElement(tagName, { id = '', classes = [] } = {}) {
    const attributes = new Map();
    const listeners = new Map();
    const element = {
        tagName: tagName.toUpperCase(),
        id,
        dataset: {},
        isConnected: true,
        classList: createFakeClassList(classes),
        style: {},
        nodeType: 1,
        children: [],
        getAttribute: name => (attributes.has(name) ? attributes.get(name) : null),
        setAttribute: (name, value) => attributes.set(name, String(value)),
        removeAttribute: name => attributes.delete(name),
        hasAttribute: name => attributes.has(name),
        addEventListener: (type, handler) => {
            if (!listeners.has(type)) listeners.set(type, new Set());
            listeners.get(type).add(handler);
        },
        removeEventListener: (type, handler) => listeners.get(type)?.delete(handler),
        querySelector: () => null,
        querySelectorAll: () => [],
        focus: () => {},
        contains: node => node === element,
        getRootNode: () => globalThis.document
    };
    return element;
}

test('modal MutationObserver connects only while a modal is open and disconnects on close or removal', async () => {
    const observers = [];
    class FakeMutationObserver {
        constructor(callback) {
            this.callback = callback;
            this.observeCalls = [];
            this.disconnected = false;
            this.active = false;
            observers.push(this);
        }
        observe(target, options) {
            this.observeCalls.push({ target, options });
            this.disconnected = false;
            this.active = true;
        }
        disconnect() {
            this.disconnected = true;
            this.active = false;
        }
        trigger() {
            if (this.active) this.callback([]);
        }
    }

    const previous = {
        MutationObserver: globalThis.MutationObserver,
        document: globalThis.document,
        window: globalThis.window,
        HTMLElement: globalThis.HTMLElement
    };

    const documentElement = createFakeElement('html');
    const body = createFakeElement('body');
    body.appendChild = child => {
        body.children.push(child);
        return child;
    };
    globalThis.HTMLElement = class {};
    globalThis.MutationObserver = FakeMutationObserver;
    globalThis.document = {
        readyState: 'complete',
        documentElement,
        body,
        activeElement: null,
        createElement: tag => createFakeElement(tag),
        querySelector: () => null,
        querySelectorAll: () => [],
        getElementById: () => null,
        addEventListener: () => {},
        removeEventListener: () => {}
    };
    globalThis.window = {
        addEventListener: () => {},
        removeEventListener: () => {}
    };

    try {
        const { setupModal, openModal, closeModal } = await import(`../js/main.js?modal-observer-test=${Date.now()}`);

        // Importing main.js must not attach a document-wide MutationObserver.
        assert.equal(observers.length, 0);

        const modal = createFakeElement('div', { id: 'test-modal', classes: ['modal', 'hidden'] });
        modal.querySelector = selector => (selector === '.modal-content' ? modal : null);

        // Merely calling setupModal without opening must not start observing the document.
        setupModal(modal);
        assert.equal(observers.length, 0);

        // Opening the modal starts both the visibility observer and the document removal observer.
        openModal(modal);
        const docObservers = observers.filter(obs => obs.observeCalls.some(call => call.target === documentElement));
        assert.equal(docObservers.length, 1);
        assert.equal(docObservers[0].active, true);

        // Closing the modal disconnects both observers so idle pages have zero MutationObserver overhead.
        closeModal(modal);
        assert.equal(docObservers[0].active, false);
        assert.ok(observers.every(obs => !obs.active));

        // Re-opening reconnects the removal observer; detaching the modal from DOM prunes and disconnects it.
        openModal(modal);
        assert.equal(docObservers[0].active, true);
        modal.isConnected = false;
        docObservers[0].trigger();
        assert.equal(docObservers[0].active, false);
        assert.ok(observers.every(obs => !obs.active));
    } finally {
        globalThis.MutationObserver = previous.MutationObserver;
        globalThis.document = previous.document;
        globalThis.window = previous.window;
        globalThis.HTMLElement = previous.HTMLElement;
    }
});
