import { canonical, fail } from './contract.js';

// Once an intent is superseded or delivered, the immutable attempt evidence,
// frozen request and actual reply own everything needed for replay.
export function settledOperation(row, changes) {
    const operation = { ...row, ...changes };
    if (row.kind === 'checkpoint' || row.kind === 'submit') delete operation.state;
    if (row.kind === 'writing' && row.payload && row.request?.p_payload) {
        try {
            if (canonical(row.payload) === row.request.p_payload) delete operation.payload;
        } catch {
            /* Keep independently staged or unfamiliar writing content. */
        }
    }
    return operation;
}

export async function supersedeCheckpoint(store, row, successor) {
    if (
        row?.kind !== 'checkpoint' ||
        row.status !== 'pending' ||
        row.request ||
        row.attemptId !== successor.attemptId
    )
        return;
    await store.put(settledOperation(row, { status: 'superseded', supersededBy: successor.id }));
}

function rebuildCheckpoint(parts, attempt) {
    const { envelope, payload, draftSequence } = parts;
    if (
        !Array.isArray(attempt?.events) ||
        attempt.events.length < payload.throughSequence ||
        (draftSequence && attempt.events[draftSequence - 1]?.type !== 'draft')
    )
        fail('MISSING_RECEIPT_EVIDENCE');
    const events = attempt.events.slice(payload.baseSequence, payload.throughSequence);
    const full = { ...payload, events };
    if (draftSequence)
        full.recoverableState = {
            ...payload.recoverableState,
            draft: attempt.events[draftSequence - 1].draft
        };
    return { ...envelope, p_payload: canonical(full) };
}

// A sent checkpoint stays self-contained until settled. The frozen request
// then refers to the same owner's append-only evidence until 30-day retention
// atomically removes both copies. Fall back if a legacy request differs at all.
function shareCheckpoint(row, attempt) {
    if (
        row.kind !== 'checkpoint' ||
        typeof row.request?.p_payload !== 'string' ||
        !Array.isArray(attempt?.events)
    )
        return row;
    try {
        const { p_payload: encoded, ...envelope } = row.request;
        const { events, ...payload } = JSON.parse(encoded);
        if (
            !Array.isArray(events) ||
            !Number.isSafeInteger(payload.baseSequence) ||
            !Number.isSafeInteger(payload.throughSequence) ||
            payload.baseSequence < 0 ||
            payload.throughSequence > attempt.events.length ||
            payload.throughSequence - payload.baseSequence !== events.length ||
            payload.attemptId !== attempt.id
        )
            return row;
        const parts = { envelope, payload };
        const snapshot = payload.recoverableState;
        if (snapshot?.draft && Object.keys(snapshot.draft).length) {
            // Usually the draft is inside this batch. Avoid rescanning a whole
            // long attempt for each timer checkpoint if no draft changed.
            for (let i = payload.throughSequence - 1; i >= payload.baseSequence; i--) {
                const event = attempt.events[i];
                if (event.type !== 'draft') continue;
                if (canonical(event.draft) === canonical(snapshot.draft)) {
                    parts.draftSequence = i + 1;
                    const { draft, ...rest } = snapshot;
                    payload.recoverableState = rest;
                }
                break;
            }
        }
        if (
            canonical(parts).length >= encoded.length ||
            rebuildCheckpoint(parts, attempt).p_payload !== encoded
        )
            return row;
        const { request, ...rest } = row;
        return { ...rest, checkpointFromAttempt: parts };
    } catch {
        return row;
    }
}

function rebuildWriting(parts, response) {
    return { ...parts.envelope, p_payload: canonical({ ...parts.payload, responses: response.responses }) };
}

export function storeSettledOperation(row, changes, attempt) {
    const saved = settledOperation(row, changes);
    if (row.kind === 'checkpoint') return shareCheckpoint(saved, attempt);
    if (row.kind !== 'writing' || changes.response?.status !== 'saved' || !row.request?.p_payload)
        return saved;
    try {
        const { p_payload: encoded, ...envelope } = row.request;
        const { responses, ...payload } = JSON.parse(encoded);
        const parts = { envelope, payload };
        if (
            canonical(parts).length >= encoded.length ||
            rebuildWriting(parts, changes.response).p_payload !== encoded
        )
            return saved;
        const { request, ...rest } = saved;
        // An older tab can still compare the complete raw acknowledgement.
        return { ...rest, writingFromResponse: parts };
    } catch {
        return saved;
    }
}

function restoreOperation(row, attempt) {
    const { checkpointFromAttempt, writingFromResponse, ...rest } = row;
    if (checkpointFromAttempt) rest.request = rebuildCheckpoint(checkpointFromAttempt, attempt);
    if (writingFromResponse) rest.request = rebuildWriting(writingFromResponse, row.response);
    return rest;
}

export async function readOutbox(db, owner, id) {
    const tx = db.transaction(['learningOutbox', 'learningAttempts']);
    const outbox = tx.objectStore('learningOutbox');
    const rows =
        id === undefined ? await outbox.index('owner').getAll(owner) : [await outbox.get([owner, id])];
    const attempts = new Map();
    for (const row of rows) {
        if (row?.checkpointFromAttempt && !attempts.has(row.attemptId)) {
            attempts.set(row.attemptId, await tx.objectStore('learningAttempts').get([owner, row.attemptId]));
        }
    }
    await tx.done;
    const full = rows.map(row => row && restoreOperation(row, attempts.get(row.attemptId)));
    return id === undefined ? full : full[0];
}
