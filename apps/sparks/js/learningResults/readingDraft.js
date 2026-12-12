import {
    canonical,
    CONTRACT_VERSION,
    fail,
    integer,
    LIMITS,
    rpcArguments,
    bytes,
    sha256
} from './contract.js';
import { buildCheckpoint } from './checkpoint.js';

export function enableReadingDraft(attempt, deviceId) {
    Object.assign(attempt, {
        readingDevice: deviceId,
        readingVersion: 0,
        readingBase: 0,
        readingSection: 'reading'
    });
}

export function validateReadingSnapshot(snapshot) {
    if (
        !['ready', 'saved', 'resolved', 'conflict', 'stale', 'finished'].includes(snapshot?.status) ||
        !snapshot.draft ||
        typeof snapshot.draft !== 'object' ||
        Array.isArray(snapshot.draft) ||
        !['reading', 'writing', 'multiple-choice'].includes(snapshot.section) ||
        !Array.isArray(snapshot.conflicts)
    )
        fail('INVALID_RECEIPT');
    integer(snapshot.revision);
    integer(snapshot.recordedMilliseconds);
    return snapshot;
}

// A remote snapshot becomes the editor's base only when the editor deliberately loads it.
// Background delivery can acknowledge earlier edits while the student is still typing.
export function loadReadingSnapshot(attempt, snapshot) {
    attempt.readingRemote = snapshot;
    attempt.readingBase = snapshot.revision;
    attempt.readingSection = snapshot.section || 'reading';
    attempt.state.draft = structuredClone(snapshot.draft || {});
    attempt.state.phase = 'paused';
    attempt.state.recordedMilliseconds = Math.max(
        attempt.state.recordedMilliseconds,
        snapshot.recordedMilliseconds
    );
}

export function saveReadingEdit(
    session,
    { draft, phase, choice } = /** @type {{ draft?: any, phase?: any, choice?: any }} */ ({})
) {
    return session.enqueue(async () => {
        session.assertOwner();
        const prior = session.attempt;
        if (prior.confirmed || prior.status === 'submitted' || prior.readingRemote?.status === 'finished')
            fail('ATTEMPT_FINISHED');
        const section =
            choice?.section ||
            (phase === 'answer'
                ? 'multiple-choice'
                : ['reading', 'writing'].includes(phase)
                  ? phase
                  : prior.readingSection);
        const elapsed = session.timer.pause();
        const next = structuredClone(prior);
        next.state.phase = phase || prior.state.phase;
        next.state.recordedMilliseconds = Math.max(elapsed, choice?.recordedMilliseconds || 0);
        next.state.draft = structuredClone(choice?.draft || draft || prior.state.draft);
        next.readingSection = section;
        const answersChanged = canonical(next.state.draft) !== canonical(prior.state.draft);
        const alreadySaved = prior.readingVersion > 0 || prior.readingBase > 0;
        const changed =
            !alreadySaved ||
            choice ||
            section !== prior.readingSection ||
            next.state.recordedMilliseconds !== prior.state.recordedMilliseconds ||
            answersChanged;
        try {
            if (changed || next.state.phase !== prior.state.phase) {
                next.localRevision++;
                next.updatedAt = Date.now();
                const intents = [];
                if (changed) {
                    const parentVersion = prior.readingVersion;
                    next.readingVersion++;
                    intents.push({
                        kind: 'readingDraft',
                        id: session.newId(),
                        attemptId: next.id,
                        ownerUserId: next.ownerUserId,
                        localRevision: next.localRevision,
                        status: 'pending',
                        parentVersion,
                        payload: {
                            attemptId: next.id,
                            deviceId: next.readingDevice,
                            deviceVersion: next.readingVersion,
                            baseRevision: choice ? prior.readingRemote.revision : prior.readingBase,
                            draft: next.state.draft,
                            section,
                            recordedMilliseconds: next.state.recordedMilliseconds,
                            ...(choice
                                ? { resolveEditId: choice.editId }
                                : !answersChanged
                                  ? { navigationOnly: true }
                                  : {})
                        }
                    });
                }
                await session.store.commit(next, intents, prior.localRevision);
                session.assertOwner();
                session.attempt = next;
            }
        } finally {
            const current = session.attempt;
            session.timer.restore(Math.max(elapsed, current.state.recordedMilliseconds));
            if (current.state.phase === 'answer' && session.owner() === current.ownerUserId)
                session.timer.resume();
        }
    });
}

export function readingBaseRevision(attempt, operation) {
    const base = operation.payload?.baseRevision ?? operation.baseRevision;
    if (operation.payload?.resolveEditId || operation.parentVersion !== attempt.readingAck?.version)
        return base;
    return Math.max(base, attempt.readingAck.revision);
}

export async function buildReadingFinish(attempt, operation) {
    const revision = readingBaseRevision(attempt, operation);
    const head = attempt.serverHead;
    if (!head || head.sequence !== 0) fail('ATTEMPT_CONFLICT');
    const events = [
        {
            attemptId: attempt.id,
            eventId: operation.resumeId,
            sequence: 1,
            type: 'resume',
            recordedMilliseconds: 0
        },
        {
            attemptId: attempt.id,
            eventId: operation.submissionId,
            sequence: 2,
            type: 'reading-submission',
            recordedMilliseconds: operation.recordedMilliseconds,
            readingDraftRevision: revision,
            responses: operation.responses,
            writingRevisionId: operation.writingRevisionId
        }
    ];
    const state = {
        phase: 'paused',
        crosswordPhase: 'original',
        draft: {},
        recordedMilliseconds: operation.recordedMilliseconds,
        writingRevisionId: operation.writingRevisionId
    };
    const checkpoint = await buildCheckpoint({
        attempt: { ...attempt, events },
        head,
        intent: { throughSequence: 2, localRevision: operation.localRevision, state },
        operationId: operation.checkpointId
    });
    const packed = JSON.parse(checkpoint.p_payload);
    const submit = rpcArguments(
        operation.id,
        {
            contractVersion: CONTRACT_VERSION,
            attemptId: attempt.id,
            expectedRevision: head.revision + 1,
            terminalSequence: 2,
            terminalHash: packed.throughHash,
            stateHash: await sha256(bytes(packed.recoverableState)),
            writingRevisionId: operation.writingRevisionId,
            finishDeclaration: { originalSetSubmitted: true, requiredReviewSubmitted: true }
        },
        LIMITS.terminal,
        attempt.ownerUserId
    );
    return rpcArguments(
        operation.id,
        {
            contractVersion: CONTRACT_VERSION,
            attemptId: attempt.id,
            draftRevision: revision,
            writing: operation.writing || null,
            checkpoint,
            submit
        },
        LIMITS.request,
        attempt.ownerUserId
    );
}
