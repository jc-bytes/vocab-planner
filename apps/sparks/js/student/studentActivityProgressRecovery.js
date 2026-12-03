// Only the original student's browser has these rejected activity copies.
// Reading or dismissing a copy never writes to the official activity record.
import { describeDraft } from './studentDraftRecoveryView.js';

export function renderActivityConflicts(root, rows, dismiss) {
    const el = (tag, text) => {
        const node = root.ownerDocument.createElement(tag);
        if (text !== undefined) node.textContent = text;
        return node;
    };
    root.replaceChildren(el('h3', 'Saved activity changes'),
        el('p', 'Sparks kept the newer progress. You can review the changes from this device below.'));
    for (const row of rows) {
        const payload = row.payload;
        const details = el('details');
        const date = new Date(row.createdAt);
        const name = String(payload.activityType || 'Activity').replace(/[-_]+/g, ' ');
        details.append(el('summary', name + (Number.isNaN(date.valueOf()) ? '' : ' · ' + date.toLocaleString())));
        if (payload.details?.summary) details.append(el('p', String(payload.details.summary)));
        if (Number.isFinite(payload.score)) details.append(el('p', 'Score recorded on this device: ' + payload.score + '%'));
        const saved = { ...payload.details?.evidence };
        if (payload.stateSnapshot != null) saved.board = payload.stateSnapshot;
        if (Object.keys(saved).length) {
            const values = el('dl');
            describeDraft(saved, values);
            details.append(values);
        }
        const button = el('button', 'Dismiss this local copy');
        button.type = 'button';
        button.className = 'btn secondary-btn';
        button.onclick = async () => {
            button.disabled = true;
            try { await dismiss(row); } catch { button.disabled = false; }
        };
        details.append(button);
        root.append(details);
    }
    root.hidden = false;
}
