import { unitDraftType } from './persistence/unitDraftQueue.js';
import { imageDB } from '../db.js';
import { studentApi } from '../services/studentApi.js';
import { createUniqueId } from '../randomUtils.js';

const assignment = /^assignment:[0-9a-f-]{36}$/i;
const acknowledged = new Set(['saved', 'unchanged', 'conflict', 'already_resolved']);
const metadata = ['unitKey', 'unitId', 'unitName', 'subjectSlug', 'trimester', 'schoolYear', 'grade'];
/** @param {Record<string, any>} [unit] */
export function editableUnit(unit = {}) {
    /** @type {Record<string, any>} */
    const { _draftSync, scores, coins, coinData, coinHistory, coinUpdatedAt, ...work } = unit;
    for (const field of metadata) delete work[field];
    for (const key of ['images','wordHunt']) {
        if (work[key] && typeof work[key] === 'object' && !Object.keys(work[key]).length) delete work[key];
    }
    work.states ||= {};
    return work;
}

export function checkDraftReply(reply, statuses) {
    if (!statuses.has(reply?.status) || !Number.isSafeInteger(reply.revision) || reply.revision < 0
        || !reply.work || typeof reply.work !== 'object' || Array.isArray(reply.work)
        || !reply.work.states || typeof reply.work.states !== 'object' || Array.isArray(reply.work.states)
        || !Array.isArray(reply.conflicts) || reply.conflicts.some(c => typeof c?.editId !== 'string' || !c.work?.states)) {
        throw new Error('The server did not confirm this draft.');
    }
    return reply;
}

function projectUnit(previous = {}, work, context, marker) {
    const unit = { ...work, scores: previous.scores || {}, _draftSync: marker };
    for (const key of metadata.slice(1)) unit[key] = context?.[key] || previous[key] || '';
    return unit;
}

export class StudentUnitDrafts {
    constructor(queue) {
        this.queue = queue;
        this.cloud = queue.cloud;
        this.sm = queue.sm;
        this.staging = new Map();
        this.reset();
    }

    reset() {
        this.views = new Map();
        this.signatures = new Map();
        this.serial = 0;
        this.render();
    }

    key() {
        if (!this.sm.activities || !this.sm.currentVocab) return null;
        return this.sm.activities.getUnitProgressKey?.(this.sm.currentVocab);
    }

    handles(key) {
        return assignment.test(key || '') && !this.sm.authDisabled && !this.sm.isTeacherUnitPreview;
    }

    packet(unitKey, unit) {
        const marker = unit?._draftSync;
        if (!marker?.pending) return null;
        return { unitKey, eventId: marker.pending.editId, ...marker.pending,
            expectedRevision: marker.revision ?? null, workPatch: structuredClone(editableUnit(unit)) };
    }

    stage(owner, payload) {
        const prior = this.staging.get(owner);
        const write = (prior || Promise.resolve()).catch(() => {}).then(() =>
            imageDB.enqueueSyncAction(unitDraftType, payload, { ownerUserId: owner }));
        this.staging.set(owner,write);
        write.finally(() => { if (this.staging.get(owner) === write) this.staging.delete(owner); }).catch(() => {});
        return write;
    }

    capture() {
        const owner = this.sm.currentUser?.uid, key = this.key();
        if (!this.handles(key) || !this.cloud.isCurrentOwner(owner)) return;
        const unit = this.sm.progressData.units?.[key];
        if (!unit) return;
        const signature = JSON.stringify(editableUnit(unit));
        if (this.signatures.get(key) === signature) return;
        this.signatures.set(key, signature);
        const previous = unit._draftSync;
        const marker = { revision: previous?.revision ?? null, pending: {
            editId: createUniqueId(), parentEditId: previous?.pending?.editId || null,
            snapshotOrder: this.queue.snapshotClock = Math.max(Date.now(), this.queue.snapshotClock + 1)
        } };
        unit._draftSync = marker;
        const generation = this.cloud.cloudGeneration;
        this.stage(owner,this.packet(key,unit)).then(() => {
            this.queue.scheduleRetry({ownerUserId:owner,generation});
        }).catch(() => {
            if (this.cloud.isCurrentOwner(owner) && generation === this.cloud.cloudGeneration) {
                this.queue.setQueueStatus('Draft waiting to sync on this device',owner,generation);
            }
        });
    }

    async flush(options) {
        const key = this.key(), unit = this.sm.progressData.units?.[key];
        await this.staging.get(options.ownerUserId);
        // localStorage also holds the exact pending identity across a crash before IndexedDB commits.
        const payload = this.packet(key,unit);
        if (payload) await this.stage(options.ownerUserId,payload);
        await this.cloud.flushLocalSyncQueue({ ...options, silent: true });
    }

    async requeueLocal(owner) {
        for (const [key,unit] of Object.entries(this.sm.progressData?.units || {})) {
            const payload = this.handles(key) && this.packet(key,unit);
            if (payload) await this.stage(owner,payload);
        }
    }

    restoreUnits(units, pending) {
        const restored = { ...units };
        for (const [key, unit] of Object.entries(this.sm.progressData?.units || {})) {
            if (unit._draftSync && this.handles(key)) restored[key] = { ...unit, scores: units[key]?.scores || unit.scores || {} };
        }
        for (const row of pending) {
            const p = row.payload;
            if (row.type !== unitDraftType || !p?.editId) continue;
            const prior = restored[p.unitKey];
            // An edit may have arrived while IndexedDB was being read.
            if ((prior?._draftSync?.pending?.snapshotOrder || 0) > p.snapshotOrder) continue;
            restored[p.unitKey] = projectUnit(prior,p.workPatch,null,{revision:p.expectedRevision ?? null,
                pending:{editId:p.editId,parentEditId:p.parentEditId || null,snapshotOrder:p.snapshotOrder}});
        }
        return restored;
    }

    /**
     * @param {string} key
     * @param {any} reply
     * @param {{ editId?: string, sequence?: number, apply?: boolean }} [options]
     */
    publish(key, reply, { editId, sequence, apply = true } = {}) {
        const existing = this.views.get(key);
        if (existing && (reply.revision < existing.reply.revision
            || (reply.revision === existing.reply.revision && sequence < existing.sequence))) return;
        this.views.set(key,{reply,sequence});
        const units = this.sm.progressData.units ||= {}, previous = units[key] || {};
        const pending = previous._draftSync?.pending;
        if (previous._draftSync?.legacyEventId && !pending) apply = false;
        if (apply && editId && editId === pending?.editId && reply.status === 'conflict'
            && this.sm.currentActivityType && this.key() === key) {
            // The open game is still showing the recovered draft. Advancing its base
            // to the other device's revision would let its next keystroke overwrite that work.
            previous._draftSync = { revision: null };
            this.cloud.progress.saveLocalProgress(true);
        } else if (apply && (!pending || editId === pending.editId)) {
            const unit = units[key] = projectUnit(previous,reply.work,reply.context,{revision:reply.revision});
            this.signatures.set(key,JSON.stringify(editableUnit(unit)));
            if (key === this.key()) {
                this.sm.unitScores = unit.scores;
                this.sm.unitImages = unit.images || {};
                this.sm.unitWordHunt = unit.wordHunt || {};
                this.sm.unitStates = unit.states;
            }
            this.cloud.progress.saveLocalProgress(true);
        }
        if (key === this.key()) this.render();
    }

    async open(key, options = {}) {
        const owner = this.sm.currentUser?.uid, generation = this.cloud.cloudGeneration;
        if (!this.handles(key) || !this.cloud.isCurrentOwner(owner,options)) return;
        const sequence = ++this.serial;
        const unit = this.sm.progressData.units?.[key];
        if (unit?._draftSync?.legacyEventId) {
            const pending = await imageDB.getPendingSyncActions({ownerUserId:owner,includeDeferred:true});
            if (!this.cloud.isCurrentOwner(owner,options) || generation !== this.cloud.cloudGeneration || this.key() !== key) return;
            if (!pending.some(row => row.type === 'student-unit-work' && row.payload?.unitKey === key
                && row.payload.eventId === unit._draftSync?.legacyEventId)) delete unit._draftSync.legacyEventId;
        }
        this.render();
        if (globalThis.navigator?.onLine === false) return;
        const reply = checkDraftReply(await studentApi.readStudentUnitDraft({unitKey:key},{...options,ownerUserId:owner}),
            new Set(['ready']));
        if (this.cloud.isCurrentOwner(owner,options) && generation === this.cloud.cloudGeneration && this.key() === key) {
            this.publish(key,reply,{sequence});
        }
    }

    async replay(record, options) {
        const {ownerUserId:owner,generation} = options;
        const current = () => this.cloud.isCurrentOwner(owner,options) && generation === this.cloud.cloudGeneration;
        const {row,waiting} = await imageDB.claimUnitDraft(owner,record.payload);
        if (waiting) throw new Error('The previous draft is waiting to sync.');
        if (!row || !current()) return;
        const sequence = ++this.serial;
        const p = row.payload;
        const reply = checkDraftReply(await studentApi.saveStudentUnitDraft(p,{...options,verifyOwner:true}), acknowledged);
        if (!current()) return;
        await imageDB.acknowledgeUnitDraft(owner,p,reply);
        if (current()) this.publish(p.unitKey,reply,{sequence,editId:p.editId});
    }

    async resolve(key, editId, expectedRevision, choice) {
        const owner = this.sm.currentUser?.uid, generation = this.cloud.cloudGeneration;
        const current = () => this.cloud.isCurrentOwner(owner) && generation === this.cloud.cloudGeneration && this.key() === key;
        if (!current()) return;
        if (this.sm.progressData.units[key]?._draftSync?.pending) {
            await this.flush({ownerUserId:owner,generation});
            if (!current()) return;
            if (this.sm.progressData.units[key]?._draftSync?.pending) throw new Error('Sync your local draft before choosing a version.');
        }
        const sequence = ++this.serial;
        const reply = checkDraftReply(await studentApi.resolveStudentUnitDraft(
            {unitKey:key,editId,expectedRevision,choice},{ownerUserId:owner,verifyOwner:true,isCurrent:current}),
            new Set(['resolved','already_resolved','needs_refresh']));
        if (current()) this.publish(key,reply,{sequence});
        return reply;
    }

    render() {
        const root = globalThis.document?.getElementById?.('student-draft-recovery');
        if (!root?.replaceChildren) return;
        const key = this.key(), reply = this.views.get(key)?.reply;
        const notice = document.getElementById('student-draft-notice');
        if (notice) {
            notice.hidden = !reply?.conflicts.length;
            notice.onclick = () => {
                const unitId = this.sm.getCurrentVocabRouteId?.();
                if (unitId && key === this.key()) this.sm.navigateTo({view:'unit',unitId});
            };
        }
        if (!reply?.conflicts.length) { root.replaceChildren(); root.hidden = true; return; }
        void import('./studentDraftRecoveryView.js').then(({renderDraftRecovery}) => {
            if (key !== this.key() || reply !== this.views.get(key)?.reply) return;
            renderDraftRecovery(root,reply,(id,rev,choice)=>this.resolve(key,id,rev,choice));
        }).catch(() => { root.hidden = false; root.textContent = 'Saved versions are available. Reopen this unit to review them.'; });
    }
}
