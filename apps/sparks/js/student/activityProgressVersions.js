// A draft belongs to what this launch observed. Only an acknowledged save from
// this same launch can advance it. A queued successor carries its exact parent
// so another device winning that version cannot make our old edit look current.
import { createUniqueId } from '../randomUtils.js';

export function startProgressWriter(attempt) {
    if (attempt?.progressProtocol === 1 && Number.isSafeInteger(attempt.progressRevision)) {
        attempt.progressWriterId = createUniqueId('progress-writer:');
    }
    return attempt;
}

export function observedProgressVersion(attempt) {
    if (!attempt?.progressWriterId) return {};
    return { observedProgressRevision: attempt.progressRevision, progressWriterId: attempt.progressWriterId };
}

export function activityVersionPayload(p, revision = p.progressSave.base) {
    return { eventId: `av:${p.attemptId}:${revision}`, unitKey: p.unitKey, unitContext: p.unitContext || {},
        activityType: p.activityType, score: p.score, isComplete: Boolean(p.isComplete), isFinished: Boolean(p.isFinished),
        details: p.details || {}, metrics: p.metrics || {}, stateSnapshot: p.stateSnapshot ?? null,
        activitySettings: p.activitySettings || {}, clientId: p.clientId || '', isRequired: Boolean(p.isRequired), attemptId: p.attemptId };
}

export function prepareProgressVersion(p, attempt) {
    if (p.progressSave || !Number.isSafeInteger(p.observedProgressRevision) || !p.progressWriterId) return;
    const mine = attempt?.attemptId === p.attemptId && attempt?.progressWriterId === p.progressWriterId;
    const tail = mine ? attempt.progressTail : null;
    const base = tail ? Math.max(tail.base + 1, p.observedProgressRevision) : p.observedProgressRevision;
    const predecessor = tail?.base === base - 1 && (tail.queued || tail.base >= p.observedProgressRevision) ? tail.body : null;
    p.progressSave = { base, predecessor, queueAfterParent: Boolean(tail?.queued) };
}

export function rememberProgressDelivery(p, attempt, queued = false) {
    if (!p.progressSave || attempt?.attemptId !== p.attemptId || attempt.progressWriterId !== p.progressWriterId) return;
    const {base} = p.progressSave;
    if (attempt.progressTail && attempt.progressTail.base > base) return;
    attempt.progressTail = {base, body: activityVersionPayload(p), queued};
    if (!queued) attempt.progressRevision = Math.max(attempt.progressRevision, base + 1);
}

export const progressConflictMessage = 'A newer activity save is already in Sparks. Your version is on this device under Saved activity changes.';

export function acceptedActivityProgress(reply, p) {
    if (!p?.progressSave) return reply;
    if (reply?.status === 'stale' || reply?.status === 'finished') {
        /** @type {SparksError} */
        const error = new Error(progressConflictMessage);
        error.code = 'ACTIVITY_PROGRESS_CONFLICT';
        error.currentProgress = reply.progress;
        throw error;
    }
    if (!reply || !['saved','retained','duplicate'].includes(reply.status) || !reply.progress ||
        (reply.revision !== p.progressSave.base + 1 && !(reply.status === 'duplicate' && reply.acceptedRevision === p.progressSave.base + 1))) {
        /** @type {SparksError} */
        const error = new Error('The activity server did not acknowledge this save.');
        error.code = 'EMPTY_ACTIVITY_RESPONSE';
        throw error;
    }
    return reply.progress;
}
