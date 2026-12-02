// Only the acknowledged parent can advance a child's base. Other devices and
// tabs may have edited the same unit since the child was written.
export const unitDraftType = 'student-versioned-unit-draft';
export const draftPending = 'draft-pending';
export const draftFailed = 'draft-failed';
const headId = (owner,unit) => `unit-draft-head:${owner}:${unit}`;
// Keep the existing DB version. Older tabs see only their own 'pending' records,
// and their unit snapshot compaction cannot match the new draft type.

export async function enqueueUnitDraft(db, storeName, owner, payload, makeRecord, limit) {
    const tx = db.transaction(storeName, 'readwrite');
    const entries = tx.objectStore(storeName);
    const rows = await entries.index('ownerStatus').getAll(IDBKeyRange.bound([owner,''],[owner,'\uffff']));
    const lineage = rows.filter(row => row.type === unitDraftType && row.payload?.unitKey === payload.unitKey);
    const existing = lineage.find(row => row.payload.editId === payload.editId);
    if (existing) { await tx.done; return existing; }

    const parent = lineage.find(row => row.status === draftPending && row.payload.editId && row.payload.editId === payload.parentEditId);
    let next = { ...payload };
    if (parent && !parent.dispatched) {
        next.parentEditId = parent.payload.parentEditId;
        next.expectedRevision = parent.payload.expectedRevision;
    } else if (!parent && next.parentEditId) {
        const head = await entries.get(headId(owner,next.unitKey));
        if (head?.editId === next.parentEditId) next.expectedRevision = head.revision;
        next.parentEditId = null;
    }
    const order = Math.max(0, ...rows.map(row => Number(row.queueOrder) || 0)) + 1;
    const row = makeRecord(next, order);
    if (parent && !parent.dispatched) {
        await entries.delete(parent.id);
    } else if (rows.length >= limit) {
        await tx.done;
        throw Object.assign(new Error('Offline sync storage is full.'), { code: 'SYNC_QUEUE_FULL' });
    }
    await entries.put(row);
    await tx.done;
    return row;
}

export async function claimUnitDraft(db, storeName, owner, unitKey, editId) {
    const tx = db.transaction(storeName, 'readwrite'), store = tx.store;
    const rows = await store.index('ownerStatus').getAll([owner, draftPending]);
    const row = rows.find(row => row.type === unitDraftType && row.payload?.unitKey === unitKey && row.payload.editId === editId);
    // A concurrent worker can retry the same id, but never send the child first.
    const parent = row?.payload?.parentEditId;
    const waiting = parent && rows.some(row => row.payload?.editId === parent);
    if (row && !waiting && !row.dispatched) await store.put({ ...row, dispatched: true });
    await tx.done;
    return { row: waiting ? null : row, waiting: Boolean(waiting) };
}

export async function acknowledgeUnitDraft(db, storeName, owner, payload, reply) {
    const tx = db.transaction(storeName, 'readwrite');
    const entries = tx.objectStore(storeName);
    const rows = (await entries.index('ownerStatus').getAll([owner,draftPending]))
        .filter(row => row.type === unitDraftType && row.payload?.unitKey === payload.unitKey);
    const row = rows.find(row => row.payload?.editId === payload.editId);
    const revision = ['saved','unchanged'].includes(reply.status) ? reply.revision : null;
    if (row) {
        await entries.delete(row.id);
        await entries.put({ id:headId(owner,payload.unitKey), editId:payload.editId, revision });
        for (const child of rows.filter(other => other.payload.parentEditId === payload.editId)) {
            await entries.put({ ...child, revision: child.revision+1,
                payload: { ...child.payload, expectedRevision: revision, parentEditId: null } });
        }
    }
    await tx.done;
}
