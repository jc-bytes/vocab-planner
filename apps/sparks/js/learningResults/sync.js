import {
    buildReadingFinish,
    readingBaseRevision,
    validateReadingSnapshot,
    loadReadingSnapshot
} from './readingDraft.js';
import { deriveOutcome } from './adapters.js';
import { requestWithTimeout } from '../services/requestReliability.js';
import {
    newSecureId,
    CONTRACT_VERSION,
    LIMITS,
    canonical,
    bytes,
    sha256,
    initialHash,
    extendHash,
    frame,
    rpcArguments,
    fail
} from './contract.js';
import { recoverableState, recoveryAt, buildCheckpoint, acceptedHead } from './checkpoint.js';
export { recoverableState, recoveryAt, buildCheckpoint, acceptedHead };
export class LearningSync {
    constructor({
        store,
        repository,
        activeOwner,
        newId = () => newSecureId(),
        requestLimit = 65536,
        now = () => Date.now(),
        timeoutMs = 30000
    }) {
        this.store = store;
        this.repository = repository;
        this.activeOwner = activeOwner;
        this.newId = newId;
        this.requestLimit = requestLimit;
        this.now = now;
        this.timeoutMs = timeoutMs;
        this.running = null;
        this.currentOperationId = null;
    }
    async drain(owner, { signal } = /** @type {{ signal?: AbortSignal }} */ ({})) {
        signal?.throwIfAborted();
        if (this.running && (this.running.owner !== owner || this.running.controller.signal.aborted)) {
            await this.running.work.catch(() => {});
            return this.drain(owner, { signal });
        }
        if (!this.running) {
            const controller = new AbortController();
            this.running = {
                owner,
                controller,
                work: this.run(owner, controller.signal).finally(() => {
                    this.running = null;
                })
            };
        }
        const { work, controller } = this.running;
        const cancel = () => controller.abort(signal?.reason);
        signal?.addEventListener('abort', cancel, { once: true });
        try {
            return await work;
        } finally {
            signal?.removeEventListener('abort', cancel);
        }
    }
    check(owner, signal) {
        signal?.throwIfAborted();
        if (this.activeOwner() !== owner) fail('OWNER_CHANGED');
    }
    async reconcileConflict(owner, operation, attempt, signal) {
        if (!this.repository.read || !this.store.reconcile) fail('ATTEMPT_CONFLICT');
        const remote = await requestWithTimeout(
            requestSignal =>
                this.repository.read({ attemptId: attempt.id }, owner, { signal: requestSignal }),
            { signal, timeoutMs: this.timeoutMs, label: 'Reading saved learning progress' }
        );
        this.check(owner, signal);
        if (remote?.status !== 'ok') fail('ATTEMPT_CONFLICT');
        const head = acceptedHead(remote);
        if (
            head.sequence > attempt.events.length ||
            head.hash !==
                (head.sequence
                    ? attempt.eventHashes[head.sequence - 1]
                    : await initialHash(attempt.id, attempt.task.id))
        )
            fail('ATTEMPT_CONFLICT');
        const stateHash = await sha256(bytes(recoveryAt(attempt, head.sequence)));
        if (
            head.stateHash !== stateHash &&
            !(head.sequence === 0 && head.stateHash === (await sha256(bytes(null))))
        )
            fail('ATTEMPT_CONFLICT');
        const evidenceBytes = attempt.events
            .slice(0, head.sequence)
            .reduce((sum, event) => sum + frame(event).length, 0);
        if (head.evidenceBytes !== evidenceBytes) fail('ATTEMPT_CONFLICT');
        if (remote.result?.full_task_finished_at) {
            if (!remote.confirmedResult) fail('RESULT_RECOVERY_REQUIRED');
            await this.store.reconcile(owner, operation.id, head, null, {
                confirmed: true,
                status: 'confirmed',
                result: { ...remote.confirmedResult, rewards: { coins: 0, xp: 0 } }
            });
            return;
        }
        const continuation =
            operation.kind === 'checkpoint' && operation.throughSequence > head.sequence
                ? { ...operation, id: this.newId(), request: undefined, retryAt: 0 }
                : null;
        if (continuation) delete continuation.request;
        await this.store.reconcile(owner, operation.id, head, continuation);
    }
    async finishedReadingFromServer(attempt, snapshot, owner, signal) {
        const remote = await this.repository.read({ mode: 'recovery', attemptId: attempt.id }, owner, {
            signal
        });
        this.check(owner, signal);
        if (!remote?.confirmedResult) fail('RESULT_RECOVERY_REQUIRED');
        const originals = {};
        for (const opportunity of attempt.schedule) {
            const outcome = deriveOutcome(
                attempt.task,
                opportunity,
                snapshot.draft.multipleChoice[opportunity.id],
                false
            );
            originals[opportunity.id] = {
                ...outcome,
                credit: { n: String(outcome.credit.n), d: String(outcome.credit.d) }
            };
        }
        return {
            result: remote.confirmedResult,
            status: 'confirmed',
            confirmed: true,
            serverHead: acceptedHead(remote),
            writingSnapshot: remote.recovery?.writing || null,
            state: { ...attempt.state, ...remote.state, originals, draft: {} }
        };
    }
    async run(owner, signal) {
        for (;;) {
            this.check(owner, signal);
            await this.store.coalesceCheckpoints?.(owner);
            const allOperations = await this.store.activeOperations(owner);
            const pending = allOperations
                .filter(row => row.status === 'pending')
                .sort((a, b) => a.localRevision - b.localRevision || (a.id < b.id ? -1 : 1));
            const first = new Map();
            for (const row of pending) if (!first.has(row.attemptId)) first.set(row.attemptId, row);
            /** @type {any} */
            let operation = null;
            for (const candidate of first.values()) {
                if ((candidate.retryAt || 0) > this.now()) continue;
                const local = await this.store.get('learningAttempts', owner, candidate.attemptId);
                if (!local) fail('MISSING_ATTEMPT');
                const dependencies = [];
                if (candidate.kind !== 'claim' && local.predecessorAttemptId) {
                    const predecessor = await this.store.get(
                        'learningAttempts',
                        owner,
                        local.predecessorAttemptId
                    );
                    if (predecessor?.status === 'submitted' && !predecessor.confirmed)
                        dependencies.push(
                            ...allOperations.filter(
                                row =>
                                    row.attemptId === predecessor.id &&
                                    ['pending', 'held'].includes(row.status)
                            )
                        );
                }
                if (candidate.kind === 'claim' && local.predecessorAttemptId) {
                    const predecessor = await this.store.get(
                        'learningAttempts',
                        owner,
                        local.predecessorAttemptId
                    );
                    if (predecessor && !predecessor.serverHead)
                        dependencies.push(
                            ...allOperations.filter(
                                row =>
                                    row.attemptId === predecessor.id &&
                                    row.kind === 'claim' &&
                                    ['pending', 'held'].includes(row.status)
                            )
                        );
                }
                const writingId =
                    candidate.kind === 'writing'
                        ? candidate.payload.expectedWritingRevisionId
                        : candidate.state?.writingRevisionId;
                if (writingId)
                    dependencies.push(
                        ...allOperations.filter(
                            row =>
                                row.kind === 'writing' &&
                                row.payload?.writingRevisionId === writingId &&
                                ['pending', 'held'].includes(row.status)
                        )
                    );
                if (dependencies.some(row => row.status === 'held')) {
                    this.currentOperationId = candidate.id;
                    fail('WRITING_DEPENDENCY_HELD');
                }
                if (dependencies.length) continue;
                operation = candidate;
                break;
            }
            if (!operation) {
                this.currentOperationId = null;
                return;
            }
            this.currentOperationId = operation.id;
            this.check(owner, signal);
            const attempt = await this.store.get('learningAttempts', owner, operation.attemptId);
            if (!attempt) fail('MISSING_ATTEMPT');
            let request = operation.request;
            if (!request) {
                if (operation.kind === 'readingDraft')
                    request = rpcArguments(
                        operation.id,
                        { ...operation.payload, baseRevision: readingBaseRevision(attempt, operation) },
                        LIMITS.request,
                        owner
                    );
                else if (operation.kind === 'finishReading')
                    request = await buildReadingFinish(attempt, operation);
                else if (operation.kind === 'writing')
                    request = rpcArguments(operation.id, operation.payload, LIMITS.request, owner);
                else if (operation.kind === 'claim')
                    request = rpcArguments(
                        operation.id,
                        {
                            contractVersion: CONTRACT_VERSION,
                            preparationId: attempt.preparationId,
                            attemptId: attempt.id,
                            kind: attempt.kind,
                            ...(attempt.readingDevice ? { readingDraftProtocol: 1 } : {}),
                            seed: attempt.seed,
                            scheduleDigest: await sha256(bytes(attempt.schedule)),
                            startContext: attempt.startContext,
                            predecessorAttemptId: attempt.predecessorAttemptId
                        },
                        LIMITS.request,
                        owner
                    );
                else if (operation.kind === 'checkpoint') {
                    if (!attempt.serverHead) fail('CLAIM_REQUIRED');
                    // Each persisted intent is a small local checkpoint. Preserve its exact prefix/state pairing.
                    request = await buildCheckpoint({
                        attempt,
                        head: attempt.serverHead,
                        intent: operation,
                        operationId: operation.id,
                        requestLimit: this.requestLimit
                    });
                } else if (operation.kind === 'submit') {
                    const head = attempt.serverHead;
                    if (!head || head.sequence !== operation.throughSequence) fail('EVIDENCE_GAP');
                    request = rpcArguments(
                        operation.id,
                        {
                            contractVersion: CONTRACT_VERSION,
                            attemptId: attempt.id,
                            expectedRevision: head.revision,
                            terminalSequence: head.sequence,
                            terminalHash: head.hash,
                            stateHash: head.stateHash,
                            writingRevisionId: operation.state.writingRevisionId,
                            finishDeclaration: operation.finishDeclaration
                        },
                        LIMITS.terminal,
                        owner
                    );
                } else fail('UNKNOWN_OPERATION');
                try {
                    await this.store.saveRequest(owner, operation.id, request);
                } catch (error) {
                    if (
                        error.code === 'OPERATION_SUPERSEDED' ||
                        (error.code === 'MISSING_OPERATION' &&
                            ['readingDraft', 'finishReading'].includes(operation.kind))
                    )
                        continue;
                    throw error;
                }
            }
            this.check(owner, signal);
            let response;
            try {
                response = await requestWithTimeout(
                    requestSignal =>
                        this.repository.mutate(operation.kind, request, owner, { signal: requestSignal }),
                    { signal, timeoutMs: this.timeoutMs, label: 'Syncing saved learning progress' }
                );
            } catch (error) {
                if (
                    operation.kind === 'finishReading' &&
                    [
                        'READING_DRAFT_CONFLICT',
                        'ATTEMPT_FINISHED',
                        'READING_DRAFT_VERSION',
                        'WRITING_CONFLICT'
                    ].includes(error.message || error.code)
                ) {
                    const snapshot = validateReadingSnapshot(
                        await this.repository.readReadingDraft(attempt.id, owner, { signal })
                    );
                    this.check(owner, signal);
                    const next = structuredClone(attempt);
                    loadReadingSnapshot(next, snapshot);
                    /** @type {Record<string, any>} */
                    let patch = {
                        readingRemote: snapshot,
                        readingBase: next.readingBase,
                        readingSection: next.readingSection,
                        state: { ...next.state, originals: {}, writingRevisionId: null },
                        status: 'pending',
                        stagedReadingWriting: null,
                        localRevision: attempt.localRevision + 1
                    };
                    if (snapshot.status === 'finished')
                        patch = {
                            ...patch,
                            ...(await this.finishedReadingFromServer(attempt, snapshot, owner, signal))
                        };
                    else if (error.message === 'WRITING_CONFLICT') {
                        const remote = await this.repository.read(
                            { mode: 'recovery', attemptId: attempt.id },
                            owner,
                            { signal }
                        );
                        patch.writingSnapshot = remote.recovery?.writing || null;
                    }
                    this.check(owner, signal);
                    await this.store.acknowledge(owner, operation.id, snapshot, patch, null, true);
                    continue;
                }
                if (
                    operation.kind === 'checkpoint' &&
                    /^(ATTEMPT_CONFLICT|HEAD_CONFLICT)$/.test(error.message || error.code || '')
                ) {
                    await this.reconcileConflict(owner, operation, attempt, signal);
                    continue;
                }
                error.learningOperationId = operation.id;
                throw error;
            }
            this.check(owner, signal);
            if (operation.kind === 'readingDraft') {
                const snapshot = validateReadingSnapshot(response),
                    sent = JSON.parse(request.p_payload);
                /** @type {Record<string, any>} */
                const patch = { readingRemote: snapshot };
                if (['saved', 'resolved'].includes(snapshot.status)) {
                    // A replay may return a newer editor's current snapshot. This edit only owns base + 1.
                    if (snapshot.revision < sent.baseRevision + 1) fail('INVALID_RECEIPT');
                    patch.readingAck = { version: sent.deviceVersion, revision: sent.baseRevision + 1 };
                }
                await this.store.acknowledge(owner, operation.id, response, patch, null, true);
                continue;
            }
            if (operation.kind === 'finishReading') {
                const packed = JSON.parse(request.p_payload),
                    sent = JSON.parse(packed.checkpoint.p_payload);
                const checkpoint = acceptedHead(response?.checkpoint),
                    final = acceptedHead(response?.submit);
                if (
                    response.status !== 'confirmed' ||
                    response.checkpoint.status !== 'accepted' ||
                    response.submit.status !== 'confirmed' ||
                    final.sequence !== 2 ||
                    checkpoint.sequence !== 2 ||
                    checkpoint.revision !== sent.expectedRevision + 1 ||
                    final.revision !== checkpoint.revision + 1 ||
                    final.hash !== sent.throughHash ||
                    checkpoint.hash !== final.hash ||
                    final.stateHash !== checkpoint.stateHash ||
                    final.stateHash !== (await sha256(bytes(sent.recoverableState))) ||
                    final.evidenceBytes !== checkpoint.evidenceBytes ||
                    final.evidenceBytes !==
                        sent.events.reduce((total, event) => total + frame(event).length, 0) ||
                    !response.submit.result
                )
                    fail('INVALID_RECEIPT');
                let writingSnapshot = attempt.writingSnapshot;
                if (packed.writing) {
                    const writing = JSON.parse(packed.writing.p_payload);
                    if (
                        response.writing?.writingRevisionId !== writing.writingRevisionId ||
                        canonical(response.writing.responses) !== canonical(writing.responses)
                    )
                        fail('INVALID_RECEIPT');
                    writingSnapshot = {
                        writingRevisionId: writing.writingRevisionId,
                        responses: writing.responses,
                        legacyRevision: writing.expectedLegacyRevision + 2
                    };
                } else if (writingSnapshot?.writingRevisionId)
                    writingSnapshot = {
                        ...writingSnapshot,
                        legacyRevision: (writingSnapshot.legacyRevision || 0) + 1
                    };
                const initial = await initialHash(attempt.id, attempt.task.id);
                const patch = {
                    serverHead: final,
                    confirmed: true,
                    status: 'confirmed',
                    result: response.submit.result,
                    events: sent.events,
                    prefixHash: final.hash,
                    eventHashes: [await extendHash(initial, sent.events.slice(0, 1)), final.hash],
                    evidenceBytes: final.evidenceBytes,
                    state: { ...attempt.state, draft: {} },
                    writingSnapshot,
                    stagedReadingWriting: null,
                    readingRemote: null
                };
                await this.store.acknowledge(owner, operation.id, response, patch, null, true);
                continue;
            }
            if (operation.kind === 'claim' && response?.existingClaim && response.revision > 0) {
                await this.reconcileConflict(owner, operation, attempt, signal);
                continue;
            }
            if (operation.kind === 'writing') {
                const sent = JSON.parse(request.p_payload);
                if (
                    response?.status !== 'saved' ||
                    response.writingRevisionId !== sent.writingRevisionId ||
                    canonical(response.responses) !== canonical(sent.responses)
                )
                    fail('INVALID_RECEIPT');
                await this.store.acknowledge(owner, operation.id, response, {});
                continue;
            }
            const head = acceptedHead(response),
                sent = JSON.parse(request.p_payload);
            const expectedSequence =
                operation.kind === 'claim'
                    ? 0
                    : operation.kind === 'checkpoint'
                      ? sent.throughSequence
                      : sent.terminalSequence;
            const expectedHash =
                operation.kind === 'claim'
                    ? await initialHash(attempt.id, attempt.task.id)
                    : operation.kind === 'checkpoint'
                      ? sent.throughHash
                      : sent.terminalHash;
            const expectedRevision = operation.kind === 'claim' ? 0 : sent.expectedRevision + 1;
            if (
                head.sequence !== expectedSequence ||
                head.hash !== expectedHash ||
                (head.revision !== expectedRevision &&
                    !(
                        operation.kind === 'submit' &&
                        response.alreadyConfirmed &&
                        head.revision === sent.expectedRevision
                    ))
            )
                fail('INVALID_RECEIPT');
            if (
                operation.kind === 'checkpoint' &&
                head.stateHash !== (await sha256(bytes(sent.recoverableState)))
            )
                fail('INVALID_RECEIPT');
            if (
                !['accepted', 'confirmed'].includes(response.status) ||
                (operation.kind === 'submit' && response.status !== 'confirmed')
            )
                fail('INVALID_RECEIPT');
            /** @type {Record<string, any>} */
            const patch = { serverHead: head };
            if (operation.kind === 'submit' && response.status === 'confirmed') {
                patch.confirmed = true;
                patch.status = 'confirmed';
                patch.result = response.result;
            }
            const continuation =
                operation.kind === 'checkpoint' &&
                response.acceptedThroughSequence < operation.throughSequence
                    ? { ...operation, id: this.newId(), request: undefined }
                    : null;
            if (continuation) delete continuation.request;
            await this.store.acknowledge(owner, operation.id, response, patch, continuation);
        }
    }
}
