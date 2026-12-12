import {
    CONTRACT_VERSION,
    LIMITS,
    byteLength,
    bytes,
    sha256,
    extendHash,
    rpcArguments,
    fail,
    integer,
    unhex
} from './contract.js';

export function recoverableState(attempt, state, throughSequence) {
    // Originals and correction history belong to the immutable event stream, never a second editable transcript.
    const result = {
        phase: state.phase,
        crosswordPhase: state.crosswordPhase,
        recordedMilliseconds: state.recordedMilliseconds,
        evidenceThroughSequence: throughSequence,
        draft: state.draft,
        writingRevisionId: state.writingRevisionId
    };
    if (byteLength(result) > LIMITS.state) fail('EVIDENCE_LIMIT', 'recoverableState');
    return result;
}
export function recoveryAt(attempt, throughSequence) {
    const state = {
        phase: 'paused',
        crosswordPhase: 'original',
        recordedMilliseconds: 0,
        draft: {},
        writingRevisionId: null
    };
    let originals = 0;
    for (const event of attempt.events.slice(0, throughSequence)) {
        state.recordedMilliseconds = event.recordedMilliseconds;
        switch (event.type) {
            case 'resume':
                state.phase = 'answer';
                break;
            case 'pause':
            case 'submission':
            case 'reading-submission':
                state.phase = 'paused';
                break;
            case 'phase':
                state.phase = event.phase;
                break;
            case 'assist':
                state.phase = 'help';
                break;
            case 'correction':
                state.phase = 'correction';
                break;
            case 'draft':
                state.draft = event.draft;
                break;
            case 'original':
                originals++;
                if (originals === attempt.schedule.length) state.crosswordPhase = 'correction';
                state.phase =
                    ['crossword', 'word-search'].includes(attempt.task.activity) &&
                    originals < attempt.schedule.length
                        ? 'answer'
                        : 'feedback';
                break;
        }
        if (event.type === 'submission' || event.type === 'reading-submission')
            state.writingRevisionId = event.writingRevisionId;
    }
    return recoverableState(attempt, state, throughSequence);
}
// Small upload batches bound device hashing work and hosted transaction time.
/**
 * @param {{ attempt: any, head: any, intent: any, operationId: string, maxEvents?: number, requestLimit?: number }} options
 */
export async function buildCheckpoint({
    attempt,
    head,
    intent,
    operationId,
    maxEvents = 256,
    requestLimit = LIMITS.request
}) {
    if (intent.throughSequence < head.sequence) fail('EVIDENCE_OVERLAP');
    const maximum = Math.min(intent.throughSequence, head.sequence + maxEvents);
    const build = async end => {
        const events = attempt.events.slice(head.sequence, end);
        const payload = {
            contractVersion: CONTRACT_VERSION,
            attemptId: attempt.id,
            expectedRevision: head.revision,
            localCheckpointRevision: intent.localRevision,
            baseSequence: head.sequence,
            baseHash: head.hash,
            throughSequence: end,
            throughHash: await extendHash(head.hash, events),
            events,
            recoverableState:
                end === intent.throughSequence
                    ? recoverableState(attempt, intent.state, end)
                    : recoveryAt(attempt, end)
        };
        payload.chunkHash = await sha256(bytes({ operationId, payload }));
        return rpcArguments(operationId, payload, requestLimit, attempt.ownerUserId);
    };
    try {
        return await build(maximum);
    } catch (error) {
        if (error.code !== 'EVIDENCE_LIMIT') throw error;
    }
    // Find a prefix that fits the actual escaped RPC envelope. Never pair later state with earlier evidence.
    let low = head.sequence + 1,
        high = maximum - 1;
    /** @type {any} */
    let best = null;
    while (low <= high) {
        const middle = Math.floor((low + high) / 2);
        try {
            best = await build(middle);
            low = middle + 1;
        } catch (error) {
            if (error.code !== 'EVIDENCE_LIMIT') throw error;
            high = middle - 1;
        }
    }
    if (!best) fail('EVIDENCE_LIMIT', 'checkpoint');
    return best;
}
export function acceptedHead(response) {
    integer(response?.revision);
    integer(response?.acceptedThroughSequence, 0, LIMITS.events);
    integer(response?.acceptedEvidenceBytes, 0, LIMITS.evidence);
    unhex(response?.acceptedPrefixHash);
    unhex(response?.acceptedStateHash);
    return {
        revision: response.revision,
        sequence: response.acceptedThroughSequence,
        hash: response.acceptedPrefixHash,
        stateHash: response.acceptedStateHash,
        evidenceBytes: response.acceptedEvidenceBytes
    };
}
