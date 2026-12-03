import { getStudentStorageKey } from './studentStorage.js';

export function writingStoragePrefix(owner, assignment = '') {
    return getStudentStorageKey('class-writing-draft', owner) + '/' + assignment + (assignment ? '/' : '');
}

export function hasPendingWritingDrafts(owner) {
    try {
        const prefix = writingStoragePrefix(owner);
        for (let i = 0; i < localStorage.length; i++) if (localStorage.key(i)?.startsWith(prefix)) return true;
    } catch {
        /* The form reports a failed local save directly to the student. */
    }
    return false;
}
