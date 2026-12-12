import { readOutbox, settledOperation, storeSettledOperation, supersedeCheckpoint } from './outbox.js';
import { ImageDB } from '../db.js';
import { getActiveStudentStorageOwner } from '../student/persistence/studentStorage.js';
import { compactConfirmedAttempt, needsRetentionCheck } from './retention.js';
import { canonical, fail, byteLength, LIMITS, bytes, sha256 } from './contract.js';
export class LearningStore {
    constructor({
        database = new ImageDB(),
        activeOwner = getActiveStudentStorageOwner,
        now = () => Date.now()
    } = {}) {
        this.database = database;
        this.activeOwner = activeOwner;
        this.now = now;
        this.readingListeners = new Set();
    }
    assertOwner(owner) {
        if (!owner || owner !== this.activeOwner()) fail('OWNER_CHANGED');
    }
    async get(store, owner, id) {
        this.assertOwner(owner);
        const db = await this.database.open();
        const result =
            store === 'learningOutbox' ? await readOutbox(db, owner, id) : await db.get(store, [owner, id]);
        this.assertOwner(owner);
        return result;
    }
    async list(store, owner) {
        this.assertOwner(owner);
        const db = await this.database.open();
        const rows =
            store === 'learningOutbox'
                ? await readOutbox(db, owner)
                : await db.getAllFromIndex(store, 'owner', owner);
        this.assertOwner(owner);
        return rows;
    }
    onReadingChange(listener) {
        this.readingListeners.add(listener);
        return () => this.readingListeners.delete(listener);
    }
    async refreshReadingAttempt(owner, next, expectedRevision) {
        this.assertOwner(owner);
        const db = await this.database.open(),
            tx = db.transaction(['learningAttempts', 'learningOutbox'], 'readwrite');
        try {
            const attempts = tx.objectStore('learningAttempts'),
                key = [owner, next.id],
                current = await attempts.get(key);
            const rows = await tx.objectStore('learningOutbox').index('ownerAttempt').getAll(key);
            if (
                current?.localRevision !== expectedRevision ||
                rows.some(row => ['pending', 'held'].includes(row.status)) ||
                (current.confirmed && !next.confirmed) ||
                (current.readingRemote?.revision || 0) > (next.readingRemote?.revision || 0)
            ) {
                await tx.done;
                this.assertOwner(owner);
                return current;
            }
            next.localRevision = current.localRevision + 1;
            await attempts.put(next);
            this.assertOwner(owner);
            await tx.done;
            return next;
        } catch (error) {
            try {
                tx.abort();
            } catch {}
            await tx.done.catch(() => {});
            throw error;
        }
    }
    async listAttempts(owner) {
        const rows = await this.list('learningAttempts', owner);
        const now = this.now();
        for (const [index, attempt] of rows.entries()) {
            if (!needsRetentionCheck(attempt, now)) continue;
            try {
                const db = await this.database.open();
                rows[index] =
                    (await compactConfirmedAttempt(db, owner, attempt.id, now, id => this.assertOwner(id))) ||
                    attempt;
            } catch (error) {
                this.assertOwner(owner);
                console.warn('Could not compact confirmed learning history:', error);
            }
        }
        this.assertOwner(owner);
        return rows;
    }
    async activeOperations(owner) {
        this.assertOwner(owner);
        const db = await this.database.open();
        const tx = db.transaction('learningOutbox');
        const index = tx.store.index('ownerStatus');
        const [pending, held] = await Promise.all([
            index.getAll([owner, 'pending']),
            index.getAll([owner, 'held'])
        ]);
        await tx.done;
        this.assertOwner(owner);
        return [...pending, ...held];
    }
    async savePackage(pkg) {
        this.assertOwner(pkg.ownerUserId);
        const db = await this.database.open();
        await db.put('learningPackages', pkg);
        this.assertOwner(pkg.ownerUserId);
    }
    async commit(attempt, intents = [], expectedRevision = null) {
        this.assertOwner(attempt.ownerUserId);
        const db = await this.database.open();
        this.assertOwner(attempt.ownerUserId);
        const tx = db.transaction(['learningAttempts', 'learningOutbox'], 'readwrite');
        try {
            const store = tx.objectStore('learningAttempts'),
                current = await store.get([attempt.ownerUserId, attempt.id]);
            this.assertOwner(attempt.ownerUserId);
            if ((current?.localRevision ?? null) !== expectedRevision) fail('LOCAL_ATTEMPT_CONFLICT');
            if (current?.confirmed && canonical(current) !== canonical(attempt)) fail('ATTEMPT_FINISHED');
            const operations = tx.objectStore('learningOutbox');
            let previousCheckpoint = current?.lastCheckpointIntent;
            let previousReading = current?.lastReadingIntent;
            for (const intent of intents) {
                if (intent.ownerUserId !== attempt.ownerUserId || intent.attemptId !== attempt.id)
                    fail('OWNER_CHANGED');
                const row =
                    current?.syncStatus === 'held'
                        ? { ...intent, status: 'held', lastError: current.syncError }
                        : intent;
                // A single transaction replaces only the trailing unsent checkpoint.
                // Claims, writing, submission and already-frozen requests keep their order.
                if (
                    previousCheckpoint &&
                    row.kind === 'checkpoint' &&
                    row.status === 'pending' &&
                    !row.request
                ) {
                    const prior = await operations.get([attempt.ownerUserId, previousCheckpoint]);
                    if (prior && prior.localRevision === row.localRevision - 1)
                        await supersedeCheckpoint(operations, prior, row);
                }
                if (
                    previousReading &&
                    row.kind === 'readingDraft' &&
                    !row.payload.resolveEditId &&
                    row.status === 'pending'
                ) {
                    const prior = await operations.get([attempt.ownerUserId, previousReading]);
                    if (
                        prior?.status === 'pending' &&
                        !prior.request &&
                        !prior.payload.resolveEditId &&
                        prior.payload.deviceId === row.payload.deviceId &&
                        prior.payload.deviceVersion === row.parentVersion
                    ) {
                        row.parentVersion = prior.parentVersion;
                        if (!prior.payload.navigationOnly) delete row.payload.navigationOnly;
                        await operations.delete([attempt.ownerUserId, prior.id]);
                    }
                }
                previousReading = row.kind === 'readingDraft' ? row.id : null;
                await operations.add(row);
                previousCheckpoint =
                    row.kind === 'checkpoint' && row.status === 'pending' && !row.request ? row.id : null;
            }
            const next = {
                ...attempt,
                ...(current?.serverHead ? { serverHead: current.serverHead } : {}),
                ...(current?.readingAck ? { readingAck: current.readingAck } : {}),
                ...(current?.readingRemote ? { readingRemote: current.readingRemote } : {}),
                ...(current?.syncStatus === 'held'
                    ? { syncStatus: 'held', syncError: current.syncError }
                    : {})
            };
            if (previousReading) next.lastReadingIntent = previousReading;
            else delete next.lastReadingIntent;
            if (previousCheckpoint) next.lastCheckpointIntent = previousCheckpoint;
            else delete next.lastCheckpointIntent;
            await store.put(next);
            this.assertOwner(attempt.ownerUserId);
            await tx.done;
        } catch (error) {
            try {
                tx.abort();
            } catch {}
            await tx.done.catch(() => {});
            throw error;
        }
    }
    async coalesceCheckpoints(owner) {
        this.assertOwner(owner);
        const db = await this.database.open(),
            tx = db.transaction('learningOutbox', 'readwrite');
        try {
            const pending = (await tx.store.index('ownerStatus').getAll([owner, 'pending'])).sort(
                (a, b) => a.attemptId.localeCompare(b.attemptId) || a.localRevision - b.localRevision
            );
            let group = [];
            const flush = async () => {
                for (const row of group.slice(0, -1)) await supersedeCheckpoint(tx.store, row, group.at(-1));
                group = [];
            };
            for (const row of pending) {
                if (row.kind !== 'checkpoint' || row.request) {
                    await flush();
                    continue;
                }
                if (group.length && group[0].attemptId !== row.attemptId) await flush();
                group.push(row);
            }
            await flush();
            this.assertOwner(owner);
            await tx.done;
        } catch (error) {
            try {
                tx.abort();
            } catch {}
            await tx.done.catch(() => {});
            throw error;
        }
    }
    async saveRequest(owner, id, request) {
        this.assertOwner(owner);
        const db = await this.database.open(),
            tx = db.transaction('learningOutbox', 'readwrite');
        try {
            const row = await tx.store.get([owner, id]);
            this.assertOwner(owner);
            if (!row) fail('MISSING_OPERATION');
            if (row.status === 'superseded' || row.status === 'accepted') fail('OPERATION_SUPERSEDED');
            if (row.status !== 'pending') fail('OPERATION_CONFLICT');
            if (row.request && canonical(row.request) !== canonical(request)) fail('OPERATION_CONFLICT');
            if (byteLength(request) > LIMITS.request) fail('EVIDENCE_LIMIT');
            await tx.store.put({ ...row, request });
            await tx.done;
            return { ...row, request };
        } catch (error) {
            try {
                tx.abort();
            } catch {}
            await tx.done.catch(() => {});
            throw error;
        }
    }
    async reconcile(owner, id, head, continuation = null, patch = {}) {
        this.assertOwner(owner);
        const db = await this.database.open(),
            tx = db.transaction(['learningAttempts', 'learningOutbox'], 'readwrite');
        try {
            const operation = await tx.objectStore('learningOutbox').get([owner, id]);
            if (!operation || operation.status !== 'pending') fail('OPERATION_CONFLICT');
            const attempt = await tx.objectStore('learningAttempts').get([owner, operation.attemptId]);
            if (!attempt || (attempt.serverHead?.revision || 0) > head.revision) fail('ATTEMPT_CONFLICT');
            const next = { ...attempt, serverHead: head, ...patch };
            if (patch.confirmed) {
                next.confirmedAt = attempt.confirmedAt ?? this.now();
                next.state = { ...next.state, draft: {} };
            }
            await tx.objectStore('learningAttempts').put(next);
            await tx
                .objectStore('learningOutbox')
                .put(
                    storeSettledOperation(
                        operation,
                        { status: 'superseded', reason: 'accepted_prefix', reconciledHead: head },
                        attempt
                    )
                );
            if (patch.confirmed)
                for (const row of await tx
                    .objectStore('learningOutbox')
                    .index('ownerAttempt')
                    .getAll([owner, attempt.id]))
                    if (row.attemptId === attempt.id && row.status === 'pending')
                        await tx
                            .objectStore('learningOutbox')
                            .put(
                                settledOperation(row, { status: 'superseded', reason: 'confirmed_elsewhere' })
                            );
            if (continuation) await tx.objectStore('learningOutbox').add(continuation);
            this.assertOwner(owner);
            await tx.done;
        } catch (error) {
            try {
                tx.abort();
            } catch {}
            await tx.done.catch(() => {});
            throw error;
        }
    }
    async markFailure(owner, id, { code, retryAt = 0, hold = false }) {
        this.assertOwner(owner);
        const db = await this.database.open(),
            tx = db.transaction(['learningAttempts', 'learningOutbox'], 'readwrite');
        try {
            const operation = await tx.objectStore('learningOutbox').get([owner, id]);
            if (!operation) fail('MISSING_OPERATION');
            if (operation.status !== 'pending') {
                await tx.done;
                return;
            }
            const attempt = await tx.objectStore('learningAttempts').get([owner, operation.attemptId]);
            await tx.objectStore('learningOutbox').put({
                ...operation,
                attempts: (operation.attempts || 0) + 1,
                lastError: code,
                retryAt,
                status: hold ? 'held' : 'pending'
            });
            if (hold) {
                await tx
                    .objectStore('learningAttempts')
                    .put({ ...attempt, syncStatus: 'held', syncError: code });
                for (const row of await tx
                    .objectStore('learningOutbox')
                    .index('ownerAttempt')
                    .getAll([owner, attempt.id]))
                    if (row.attemptId === attempt.id && row.status === 'pending')
                        await tx
                            .objectStore('learningOutbox')
                            .put({ ...row, status: 'held', lastError: code });
            }
            this.assertOwner(owner);
            await tx.done;
        } catch (error) {
            try {
                tx.abort();
            } catch {}
            await tx.done.catch(() => {});
            throw error;
        }
    }
    /**
     * @param {string} owner
     * @param {string} id
     * @param {any} response
     * @param {any} patch
     * @param {any} [continuation]
     * @param {boolean} [mutableReading]
     */
    async acknowledge(owner, id, response, patch, continuation = null, mutableReading = false) {
        this.assertOwner(owner);
        const db = await this.database.open(),
            tx = db.transaction(['learningAttempts', 'learningOutbox'], 'readwrite');
        try {
            const operation = await tx.objectStore('learningOutbox').get([owner, id]);
            if (!operation && mutableReading) {
                await tx.done;
                return;
            }
            if (!operation) fail('MISSING_OPERATION');
            if (operation.status === 'accepted') {
                const matches = operation.responseHash
                    ? operation.responseHash === (await sha256(bytes(response)))
                    : canonical(operation.response) === canonical(response);
                if (!matches) fail('OPERATION_CONFLICT');
                await tx.done;
                return;
            }
            const attempt = await tx.objectStore('learningAttempts').get([owner, operation.attemptId]);
            this.assertOwner(owner);
            // Patch only the acknowledged server head. Never replace newer unsent local answers.
            if (operation.status !== 'pending') fail('OPERATION_CONFLICT');
            const next = { ...attempt, ...patch };
            if (patch.confirmed) {
                next.confirmedAt = attempt.confirmedAt ?? this.now();
                next.state = { ...next.state, draft: {} };
            }
            if (
                attempt.serverHead &&
                patch.serverHead &&
                attempt.serverHead.revision > patch.serverHead.revision
            )
                next.serverHead = attempt.serverHead;
            if (operation.kind === 'readingDraft' || operation.kind === 'finishReading') {
                // A settled mutable edit has no replay work left. Its version lives on the attempt.
                if (next.lastReadingIntent === id) delete next.lastReadingIntent;
                await tx.objectStore('learningAttempts').put(next);
                await tx.objectStore('learningOutbox').delete([owner, id]);
                this.assertOwner(owner);
                await tx.done;
                if (
                    operation.kind === 'finishReading' ||
                    ['conflict', 'stale', 'resolved', 'finished'].includes(response.status) ||
                    response.conflicts?.length
                ) {
                    for (const listener of this.readingListeners) listener(attempt.id);
                }
                return;
            }
            const receipt = storeSettledOperation(operation, { status: 'accepted', response }, next);
            await tx.objectStore('learningAttempts').put(next);
            await tx.objectStore('learningOutbox').put(receipt);
            if (continuation) {
                if (continuation.ownerUserId !== owner || continuation.attemptId !== attempt.id)
                    fail('OWNER_CHANGED');
                await tx.objectStore('learningOutbox').add(continuation);
            }
            this.assertOwner(owner);
            await tx.done;
        } catch (error) {
            try {
                tx.abort();
            } catch {}
            await tx.done.catch(() => {});
            throw error;
        }
    }
}
