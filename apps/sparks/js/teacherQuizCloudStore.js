import { readOwnedQuizDrafts, saveOwnedQuizDraft } from './teacherQuizDraftStore.js';
import { validateQuizBuilderDraft } from './quizMakerStateValidation.js';

export class QuizDraftCloudStore {
    constructor({ storage, getOwnedStorageKey, repository, isCurrent, onStatus }) {
        this.storage = storage;
        this.getOwnedStorageKey = getOwnedStorageKey;
        this.repository = repository;
        this.isCurrent = isCurrent;
        this.onStatus = onStatus;
        this.revisions = new Map();
        this.pending = new Map();
        this.conflicts = new Set();
        this.running = false;
        this.loading = null;
        this.available = false;
    }

    records() {
        return readOwnedQuizDrafts(this.storage, this.getOwnedStorageKey);
    }

    put(draft) {
        saveOwnedQuizDraft(this.storage, this.getOwnedStorageKey, draft, { active: false });
    }

    load() {
        this.loading ??= this.loadRecords();
        return this.loading;
    }

    async loadRecords() {
        try {
            const rows = await this.repository.list();
            if (!this.isCurrent()) return;
            for (const row of rows) {
                const remote = validateQuizBuilderDraft(row.draft);
                if (!remote || row.quiz_id !== remote.quizId) continue;
                const local = this.records().find(record => record.quizId === remote.quizId);
                this.revisions.set(remote.quizId, row.revision);
                if (local && (local.pendingSync || !local.cloudRevision)) {
                    if ((local.cloudRevision || 0) !== row.revision) this.conflicts.add(remote.quizId);
                } else {
                    this.put({ ...remote, cloudRevision: row.revision, pendingSync: false });
                }
            }
            this.available = true;
            for (const draft of this.records()) {
                if (draft.pendingSync || !draft.cloudRevision) this.queue(draft);
            }
        } catch {
            if (this.isCurrent()) {
                this.available = false;
                this.onStatus('local');
            }
        } finally {
            this.loaded = true;
        }
    }

    queue(draft) {
        if (!this.isCurrent()) return;
        if (this.conflicts.has(draft.quizId)) {
            this.onStatus('conflict', draft.quizId);
            return;
        }
        this.pending.set(draft.quizId, draft);
        this.onStatus(this.available ? 'saving' : 'local', draft.quizId);
        clearTimeout(this.timer);
        this.timer = setTimeout(() => void this.flush(), 600);
    }

    async flush() {
        await this.load();
        if (this.running || !this.available || !this.isCurrent()) return;
        this.running = true;
        try {
            for (const [id, draft] of this.pending) {
                if (!this.isCurrent()) return;
                if (this.conflicts.has(id)) { this.pending.delete(id); continue; }
                this.pending.delete(id);
                try {
                    const { cloudRevision, pendingSync, ...payload } = draft;
                    const row = await this.repository.save(payload, this.revisions.get(id) || cloudRevision || 0,
                        { isCurrent: this.isCurrent });
                    if (!this.isCurrent()) return;
                    if (!Number.isInteger(row?.revision) || row.revision <= 0) throw new Error('Account save was not confirmed.');
                    this.revisions.set(id, row.revision);
                    const current = this.records().find(record => record.quizId === id);
                    const pending = this.pending.has(id);
                    if (current) this.put({ ...current, cloudRevision: row.revision, pendingSync: pending });
                    this.onStatus(pending ? 'saving' : 'saved', id);
                } catch (error) {
                    if (!this.isCurrent()) return;
                    if (error.code === '40001') this.conflicts.add(id);
                    else if (!this.pending.has(id)) this.pending.set(id, draft);
                    this.onStatus(error.code === '40001' ? 'conflict' : 'local', id);
                    break;
                }
            }
        } finally {
            this.running = false;
        }
    }

    async retry() {
        this.loading = null;
        await this.load();
        return this.flush();
    }

    dispose() {
        clearTimeout(this.timer);
        this.pending.clear();
    }
}
