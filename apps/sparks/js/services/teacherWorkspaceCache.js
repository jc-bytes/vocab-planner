import { serverStateQuery, SERVER_STATE_GC_TIME_MS } from './serverStateQuery.js';
import { schoolContext } from './schoolContext.js';

const managerRepositories = new WeakMap();
export function teacherWorkspaceRepository(manager, source = manager.classroomRepository) {
    const previous = managerRepositories.get(manager);
    if (previous?.source === source) return previous.cached;
    const cached = createTeacherWorkspaceCache({ repository:source,
        getAccountId:() => manager.currentUser?.uid || manager.currentUser?.id || null });
    managerRepositories.set(manager, {source,cached});
    return cached;
}

export const TEACHER_WORKSPACE_STALE_TIME_MS = 30_000;
export const TEACHER_WORKSPACE_METADATA_STALE_TIME_MS = 5 * 60_000;
export const TEACHER_WORKSPACE_DETAILS_STALE_TIME_MS = 15 * 60_000;

const metadataReads = new Set(['listClasses', 'listSubjects', 'listAssignments', 'getRoster',
    'listClassTeachers', 'listProgressVocabulary']);

const reads = {
    listClasses: 0, listSubjects: 0, listAssignments: 1, getRoster: 1,
    getResults: 1, listResponses: 1, assignmentFeedback: 1, readAssignment: 1,
    listVerifiedVocabularyCompletions: 1, listReviewResponses: 1,
    listClassTeachers: 1, listInvitations: 1, listProgressVocabulary: 1,
    classProgress: 3, classGradebook: 3, studentInsight: 2, studentAttempts: 4,
    studentFeedbackHistory: 4, readWordHuntEvidence: 2
};
const writes = new Set([
    'createSubject', 'createClass', 'setClassArchived', 'setClassTeacher',
    'inviteStudents', 'inviteStudent', 'removeStudent', 'revokeInvitation',
    'publishMaterial', 'withdrawAssignment', 'applyVocabularyChange',
    'saveStudentFeedback', 'setAssignmentGrading', 'publishVocabularyGrades'
]);

export function createTeacherWorkspaceCache({ repository, getAccountId, queryService = serverStateQuery,
    staleTime = undefined }) {
    const key = ['teacher', 'workspace'];
    const invalidateWorkspaceCache = () => {
        const accountId = getAccountId();
        return accountId ? queryService.invalidate({ accountId, key, cancelPending: true }) : Promise.resolve();
    };
    const cached = { ...repository, invalidateWorkspaceCache };
    for (const [name, position] of Object.entries(reads)) {
        if (typeof repository[name] !== 'function') continue;
        const freshness = staleTime ?? (name === 'readAssignment' ? TEACHER_WORKSPACE_DETAILS_STALE_TIME_MS
            : metadataReads.has(name) ? TEACHER_WORKSPACE_METADATA_STALE_TIME_MS : TEACHER_WORKSPACE_STALE_TIME_MS);
        cached[name] = async (...args) => {
            const accountId = getAccountId(), generation = schoolContext.getGeneration();
            const { signal, ...options } = args[position] || {};
            signal?.throwIfAborted();
            if (!accountId) throw new Error('Sign in to load classroom data.');
            const params = Array.from({ length: position }, (_, index) => args[index] ?? null);
            if (['studentAttempts','studentFeedbackHistory'].includes(name)) params[3] ??= 0;
            if (name === 'studentFeedbackHistory') params[2] ??= '';
            const value = await queryService.ensure({ accountId, key: [...key, name, ...params, options], staleTime: freshness,
                gcTime: Math.max(SERVER_STATE_GC_TIME_MS, freshness),
                retry: false,
                queryFn: ({ signal: querySignal }) => repository[name](...params, { ...options, signal: querySignal }) });
            signal?.throwIfAborted();
            if (accountId !== getAccountId() || generation !== schoolContext.getGeneration()) {
                throw new DOMException('The classroom session changed.', 'AbortError');
            }
            return structuredClone(value);
        };
    }
    for (const name of writes) {
        if (typeof repository[name] !== 'function') continue;
        cached[name] = async (...args) => {
            const accountId = getAccountId(), generation = schoolContext.getGeneration();
            const result = await repository[name](...args);
            if (accountId && accountId === getAccountId() && generation === schoolContext.getGeneration()) {
                if (name === 'saveStudentFeedback') {
                    const {assignmentId,studentId} = args[0];
                    await Promise.all([['assignmentFeedback',assignmentId], ['studentInsight',studentId],
                        ['studentFeedbackHistory',studentId,assignmentId], ['classProgress'], ['classGradebook']]
                        .map(resource => queryService.invalidate({accountId,key:[...key,...resource],cancelPending:true})));
                } else await invalidateWorkspaceCache();
            }
            return result;
        };
    }
    return Object.freeze(cached);
}
