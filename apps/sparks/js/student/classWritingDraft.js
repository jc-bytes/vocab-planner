import { writingStoragePrefix as prefix } from './persistence/classWritingStorage.js';

import { cachedVersions, pending, send } from './classWritingSync.js';
export { openWritingWriter } from './classWritingSync.js';

export function showClosedWritingDrafts(form, { owner, assignment, repository, current, signal }) {
    const panel = document.createElement('section');
    panel.className = 'class-writing-recovery';
    panel.setAttribute('aria-label', 'Saved writing drafts');
    form.append(panel);
    function show(reply) {
        if (!current() || !form.isConnected) return;
        let local = [];
        try {
            local = pending(owner, assignment);
        } catch {
            /* Remote review still works. */
        }
        const drafts = (reply?.drafts || []).map((row) => ({ answers: row.answers, label: 'Synced draft' }));
        for (const item of local) {
            if (!drafts.some((row) => JSON.stringify(row.answers) === JSON.stringify(item.answers))) {
                drafts.push({ answers: item.answers, label: 'Draft on this device' });
            }
        }
        panel.replaceChildren();
        for (const row of drafts) {
            const heading = document.createElement('h4');
            heading.textContent = row.label;
            panel.append(heading);
            for (const field of form.querySelectorAll('textarea')) {
                const text = document.createElement('p');
                text.textContent =
                    (field.closest('label')?.firstChild?.textContent?.trim() || field.name) +
                    ' — ' +
                    (row.answers[field.name] || '(empty)');
                panel.append(text);
            }
        }
    }
    queueMicrotask(async () => {
        show(cachedVersions(owner, assignment));
        try {
            const reply = await repository.readWritingDrafts(assignment, { ownerUserId: owner, signal });
            if (current() && form.isConnected) {
                cachedVersions(owner, assignment, reply);
                show(reply);
            }
        } catch {
            /* The read-only panel keeps this browser's available copies. */
        }
    });
}

export function attachClassWritingDraft(
    form,
    { owner, assignment, repository, current, saved, signal, writerLease },
) {
    const fields = [...form.querySelectorAll('textarea')];
    if (!fields.length) return;
    const writer = writerLease.id;
    let responseRevision = saved?.revision || 0,
        seen = [],
        latest = null,
        timer = null,
        epoch = 0;
    let blocked = false,
        submitting = false,
        retryDelay = 2000;
    let official =
        saved?.answers && Object.keys(saved.answers).length
            ? saved.answers
            : saved
              ? { response: saved.response }
              : null;
    const controls = [...form.querySelectorAll('textarea,button[type="submit"]')];
    const panel = document.createElement('section');
    panel.className = 'class-writing-recovery';
    panel.setAttribute('aria-label', 'Writing drafts');
    const status = document.createElement('p');
    status.setAttribute('role', 'status');
    const choices = document.createElement('div');
    panel.append(status, choices);
    form.append(panel);
    const currentForm = () => current() && !signal?.aborted && form.isConnected;
    const values = () => Object.fromEntries(fields.map((input) => [input.name, input.value]));
    const apply = (answers) => {
        for (const input of fields) input.value = answers?.[input.name] ?? '';
    };
    const ref = (row) => ({ id: row.id, version: row.version });
    const message = (text) => {
        if (currentForm()) status.textContent = text;
    };
    const fresh = () => repository.readWritingDrafts(assignment, { ownerUserId: owner, signal });
    const localItems = () => {
        try {
            return pending(owner, assignment);
        } catch {
            return [];
        }
    };
    async function deliver(item) {
        try {
            const reply = await send(repository, item, current);
            if (!currentForm() || latest?.editId !== item.editId) return;
            latest = null;
            retryDelay = 2000;
            display(reply);
            if (reply.status === 'needs_refresh')
                message('A draft changed. Compare the updated answers before choosing.');
        } catch (error) {
            if (currentForm() && latest?.editId === item.editId) {
                message('Draft waiting to sync. Keep this device available.');
                if (navigator.onLine && error.code !== '42501') {
                    timer = setTimeout(() => {
                        if (currentForm()) void deliver(item);
                    }, retryDelay);
                    retryDelay = Math.min(30000, retryDelay * 2);
                }
            }
        }
    }
    function stage(answers, parents = seen, resolve = false) {
        epoch++;
        const item = {
            owner,
            assignment,
            writer,
            version: writerLease.next(),
            editId: crypto.randomUUID(),
            answers,
            seen: parents,
            responseRevision,
            resolve,
            modified: Date.now(),
        };
        latest = item;
        try {
            localStorage.setItem(prefix(owner, assignment) + writer, JSON.stringify(item));
            message('Draft saved on this device.');
        } catch {
            message('This browser could not keep a local copy. Keep this form open.');
        }
        clearTimeout(timer);
        timer = setTimeout(
            () => {
                if (currentForm()) void deliver(item);
            },
            resolve ? 0 : 800,
        );
        return item;
    }
    function display(reply) {
        if (!currentForm() || !reply || !Array.isArray(reply.drafts)) return;
        cachedVersions(owner, assignment, reply);
        responseRevision = reply.responseRevision;
        official = reply.submitted ?? null;
        const drafts = reply.drafts;
        const showOfficial = official && drafts.some((row) => row.responseRevision < responseRevision);
        const conflict = drafts.length > 1 || Boolean(showOfficial);
        choices.replaceChildren();
        blocked = conflict;
        for (const el of controls) el.disabled = conflict || (submitting && el.type === 'submit');
        seen = [];
        if (!conflict) {
            if (drafts[0]) {
                apply(drafts[0].answers);
                seen = [ref(drafts[0])];
                message('Draft synced. Submit when ready.');
            } else {
                apply(official);
                message('');
            }
            return;
        }
        message('Choose a saved draft. Your teacher sees only the answer you submit.');
        const rows = [...(showOfficial ? [{ answers: official, submitted: true }] : []), ...drafts];
        for (const [index, row] of rows.entries()) {
            const section = document.createElement('section');
            const title = document.createElement('h4');
            title.textContent = row.submitted ? 'Submitted answer' : `Draft ${index + 1 - (showOfficial ? 1 : 0)}`;
            section.append(title);
            for (const input of fields) {
                const p = document.createElement('p'),
                    label = input.closest('label')?.firstChild?.textContent?.trim();
                p.textContent = (label ? label + ' — ' : '') + (row.answers?.[input.name] || '(empty)');
                section.append(p);
            }
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'btn secondary-btn';
            button.textContent = row.submitted
                ? 'Use submitted answer'
                : `Use draft ${index + 1 - (showOfficial ? 1 : 0)}`;
            button.onclick = () => {
                if (!currentForm()) return;
                for (const other of choices.querySelectorAll('button')) other.disabled = true;
                stage(row.answers, drafts.map(ref), true);
            };
            section.append(button);
            choices.append(section);
        }
    }
    form.addEventListener('input', () => {
        if (currentForm()) stage(values());
    });
    async function resume() {
        if (!currentForm()) return;
        const start = epoch;
        try {
            const cached = cachedVersions(owner, assignment);
            if (cached && !latest) display(cached);
            const items = localItems();
            const local = items.sort((a, b) => b.modified - a.modified)[0];
            if (local && !latest) {
                apply(local.answers);
                seen = local.seen;
                responseRevision = local.responseRevision;
                message('Draft saved on this device.');
            }
            for (const item of items) {
                if (!currentForm()) return;
                await send(repository, item, current);
            }
            const reply = await fresh();
            if (currentForm() && epoch === start) {
                latest = null;
                display(reply);
            }
        } catch {
            if (currentForm()) message('Drafts will sync when you reconnect.');
        }
    }
    queueMicrotask(() => void resume());
    window.addEventListener('online', resume, { signal });
    signal?.addEventListener('abort', () => clearTimeout(timer), { once: true });
    return {
        async submit(save) {
            if (!currentForm()) throw new DOMException('Writing form changed', 'AbortError');
            if (blocked || submitting) throw new Error('Choose a draft before submitting.');
            submitting = true;
            try {
                const before = epoch,
                    originalBase = responseRevision;
                const item = latest;
                if (item) {
                    clearTimeout(timer);
                    const reply = await send(repository, item, current);
                    if (!currentForm()) throw new DOMException('Writing form changed', 'AbortError');
                    if (latest?.editId === item.editId) latest = null;
                    if (reply.drafts.length > 1 || reply.responseRevision !== originalBase || item.resolve) {
                        if (epoch === before) display(reply);
                        throw new Error('Review the saved drafts before submitting.');
                    }
                }
                let result;
                try {
                    result = await save(originalBase);
                } catch (error) {
                    if (currentForm() && epoch === before) void resume();
                    throw error;
                }
                if (currentForm() && epoch === before) {
                    responseRevision = result.revision;
                    void resume();
                }
                return result;
            } finally {
                submitting = false;
            }
        },
    };
}
