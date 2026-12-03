import {button, node} from '../learningResults/games/ui.js';

export function localSourceAttempts(attempts, packages, contextKey, activity) {
    const preparations = new Set(packages.filter(pkg =>
        pkg.content?.contextKey === contextKey && (pkg.activity ?? pkg.task?.activity) === activity
    ).map(pkg => pkg.preparationId));
    return attempts.filter(attempt => preparations.has(attempt.preparationId))
        .sort((a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0));
}

// A device can start a separate attempt while offline, before either device has a server ID to discover.
export function mountReadingAttemptHistory({root, coordinator, session, pkg, openAttempt}) {
    const contextKey = pkg.content?.contextKey;
    if (!contextKey) return;
    const panel = node('details');
    panel.append(node('summary', 'Saved reading attempts'));
    const list = node('ul'), status = node('p');
    status.setAttribute('role', 'status');
    panel.append(list, status);
    root.append(panel);
    let generation = 0;
    panel.addEventListener('toggle', async () => {
        const request = ++generation;
        if (!panel.open) return;
        const owner = coordinator.owner();
        const current = () => panel.isConnected && panel.open && generation === request && coordinator.owner() === owner;
        list.replaceChildren();
        status.textContent = 'Loading saved attempts…';
        const rows = new Map();
        function show() {
            if (!current()) return;
            list.replaceChildren();
            const sorted = [...rows.values()].sort((a,b) => a.time - b.time || a.id.localeCompare(b.id));
            for (const [index, attempt] of sorted.entries()) {
                const label = 'Attempt ' + (index + 1) + ' · ' + (attempt.finished ? 'Submitted' : 'In progress');
                const item = node('li');
                if (attempt.id === session.attempt.id) {
                    item.textContent = label + ' (open)';
                } else {
                    const control = button(label, async () => {
                        control.disabled = true;
                        try { await openAttempt(attempt.id); }
                        catch { if (current()) status.textContent = 'Could not open that attempt. Try again.'; }
                        finally { if (control.isConnected) control.disabled = false; }
                    }, 'btn secondary-btn');
                    item.append(control);
                }
                list.append(item);
            }
        }
        try {
            const [attempts, packages] = await Promise.all([
                coordinator.store.listAttempts(owner), coordinator.store.list('learningPackages', owner)
            ]);
            for (const attempt of localSourceAttempts(attempts, packages, contextKey, 'reading-check')) {
                rows.set(attempt.id, {id:attempt.id, time:attempt.createdAt || 0,
                    finished:attempt.confirmed || attempt.status === 'submitted'});
            }
            show();
            if (!current()) return;
            if (navigator.onLine === false) {
                status.textContent = 'Showing the attempts saved on this device.';
                return;
            }
            let afterId;
            const seen = new Set();
            do {
                const page = await coordinator.history(contextKey, 'reading-check', {limit:100, ...(afterId ? {afterId} : {})});
                if (!current()) return;
                for (const attempt of page.attempts) {
                    const id = attempt.attemptId;
                    rows.set(id, {id, time:Date.parse(attempt.createdAt) || rows.get(id)?.time || 0,
                        finished:attempt.points != null || !!attempt.finishedAt || rows.get(id)?.finished});
                }
                afterId = page.nextAfterId;
                if (afterId && seen.has(afterId)) throw new Error('INVALID_HISTORY_CURSOR');
                seen.add(afterId);
            } while (afterId);
            show();
            status.textContent = '';
        } catch {
            if (current()) status.textContent = 'Could not load the full history. Reopen this list to try again.';
        }
    });
    return panel;
}
