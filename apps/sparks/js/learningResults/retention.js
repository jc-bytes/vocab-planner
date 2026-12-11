import { bytes, sha256 } from './contract.js';

const retentionMs = 30 * 24 * 60 * 60 * 1000;

export function needsRetentionCheck(attempt, now) {
    return (
        attempt.confirmed &&
        !Number.isFinite(attempt.deliveryCompactedAt) &&
        (!Number.isFinite(attempt.confirmedAt) || now - attempt.confirmedAt >= retentionMs)
    );
}

// Runs when the student next opens their local learning history. Hash outside
// the write transaction because IndexedDB cannot keep it open across WebCrypto.
export async function compactConfirmedAttempt(db, owner, id, now, assertOwner) {
    const key = [owner, id];
    const original = await db.get('learningAttempts', key);
    assertOwner(owner);
    if (!original || !needsRetentionCheck(original, now)) return original;
    const outbox = 'learningOutbox';
    const hashes = new Map();
    if (Number.isFinite(original.confirmedAt)) {
        const rows = await db.getAllFromIndex(outbox, 'ownerAttempt', key);
        for (const row of rows) {
            if (row.status === 'accepted')
                hashes.set(row.id, row.responseHash ?? (await sha256(bytes(row.response))));
        }
    }
    assertOwner(owner);
    const tx = db.transaction(['learningAttempts', outbox], 'readwrite');
    try {
        const attempts = tx.objectStore('learningAttempts');
        const operations = tx.objectStore(outbox);
        const attempt = await attempts.get(key);
        if (!attempt || !needsRetentionCheck(attempt, now)) {
            await tx.done;
            return attempt;
        }
        // Older versions did not date confirmation. Start their grace period
        // when first observed rather than guessing from the last offline edit.
        if (!Number.isFinite(attempt.confirmedAt)) {
            attempt.confirmedAt = now;
        } else {
            const rows = await operations.index('ownerAttempt').getAll(key);
            const terminal =
                (attempt.readingDevice && attempt.serverHead?.sequence === 2) ||
                rows.find(
                    row =>
                        (row.kind === 'submit' &&
                            row.status === 'accepted' &&
                            row.response?.status === 'confirmed') ||
                        (row.status === 'superseded' &&
                            row.reason === 'accepted_prefix' &&
                            row.reconciledHead?.hash === attempt.serverHead?.hash &&
                            row.reconciledHead?.revision === attempt.serverHead?.revision)
                );
            if (
                !attempt.result ||
                !terminal ||
                attempt.syncStatus === 'held' ||
                rows.some(
                    row =>
                        !['accepted', 'superseded'].includes(row.status) ||
                        (row.status === 'accepted' && !hashes.has(row.id))
                )
            ) {
                await tx.done;
                return attempt;
            }
            for (const row of rows) {
                const marker = {
                    ownerUserId: owner,
                    attemptId: id,
                    id: row.id,
                    kind: row.kind,
                    status: row.status
                };
                if (row.status === 'accepted') marker.responseHash = hashes.get(row.id);
                if (row.supersededBy) marker.supersededBy = row.supersededBy;
                if (row.reason) marker.reason = row.reason;
                await operations.put(marker);
            }
            attempt.deliveryCompactedAt = now;
            delete attempt.lastCheckpointIntent;
            attempt.events = [];
            attempt.eventHashes = [];
            // The result view and full retries use the frozen task, scored
            // outcomes and writing snapshot. Keep those available offline.
            attempt.state = { ...attempt.state, draft: {} };
        }
        assertOwner(owner);
        await attempts.put(attempt);
        assertOwner(owner);
        await tx.done;
        return attempt;
    } catch (error) {
        try {
            tx.abort();
        } catch {}
        await tx.done.catch(() => {});
        throw error;
    }
}
