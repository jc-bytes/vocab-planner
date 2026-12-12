import { readSectionQuery } from './sectionRead.js';
import { requireSchoolId } from './schoolScope.js';
import { supabaseService } from '../supabaseService.js';
import { readCollection } from './readCollection.js';
import { requestWithTimeout } from './requestReliability.js';
import { schoolContext } from './schoolContext.js';
import { runOwnedMutation, serviceMutationIdentity } from './ownedMutation.js';
import { sparksSchema } from './supabaseValues.js';
import {
    CLASS_ASSIGNMENT_RESPONSE_VIEW_COLUMNS,
    CLASS_ASSIGNMENT_VIEW_COLUMNS,
    TEACHER_SUBJECT_VIEW_COLUMNS,
    TEACHING_CLASS_VIEW_COLUMNS
} from './viewColumns.js';

// RLS/RPCs derive the owner from auth.uid(). Callers never supply a teacher ID.
export function createClassroomRepository(getClient, getSchoolId = requireSchoolId, ownership = {}) {
    const write = (build, options) => runOwnedMutation(getClient, build, { ...ownership, ...options });
    const writeRpc = (name, args, options) => {
        const snapshot = JSON.parse(JSON.stringify(args));
        return write(client => sparksSchema(client).rpc(name, snapshot), options);
    };
    const collection = (build, order, signal, client) => readCollection(getClient, build, {order, signal, client});
    async function result(query, signal) {
        const { data, error } = await (signal ? query.abortSignal(signal) : query);
        if (error) throw error;
        return data;
    }
    async function rpc(name, args = {}, options = {}) {
        // All mutations use writeRpc or studentWrite. This path only reads,
        // including the class progress and gradebook additions.
        const query = sparksSchema(await getClient()).rpc(name, args);
        return result(readSectionQuery(query, options));
    }
    function studentWrite(name, args, options = {}) {
        const snapshot = JSON.parse(JSON.stringify(args));
        // UI callers provide their captured owner. CLI/custom repositories resolve
        // identity from their own client, never the application's mutable singleton.
        const ownerUserId = String(options.ownerUserId || '').trim();
        return requestWithTimeout(async signal => {
            const { ownedClassroomWrite } = await import('./classroomStudentWrites.js');
            signal.throwIfAborted();
            return ownedClassroomWrite(getClient, name, snapshot, ownerUserId, signal);
        }, { signal: options.signal, timeoutMs: options.timeoutMs || 30000, label: 'Saving student work' });
    }
    return Object.freeze({
        async wordHuntReviewNotes(classId, ownerId, options = {}) {
            const notes = await rpc('v2_list_word_hunt_review_notes', { p_class_id: classId }, options);
            return notes && typeof notes === 'object' ? notes : {};
        },
        saveWordHuntReviewNote: (classId, ownerId, key, patch, initial) => writeRpc('v2_save_word_hunt_review_note', {
            p_owner_id: ownerId, p_class_id: classId, p_key: key, p_patch: patch, p_initial: initial
        }, { ownerUserId: ownerId }),
        async classCompletionBoard(filters, options = {}) {
            const schoolId = getSchoolId();
            const { classCompletionBoard } = await import('./teacherClassCompletionBoardReads.js');
            return classCompletionBoard(rpc, getSchoolId, schoolId, filters, options);
        },
        async classProgressReport(filters, options = {}) {
            const { classProgressReport } = await import('./classProgressReport.js');
            return classProgressReport(rpc, filters, options);
        },
        async teacherClassReportPage(filters, options = {}) {
            const { teacherClassReportPage } = await import('./classProgressReport.js');
            return teacherClassReportPage(rpc, filters, options);
        },
        assignmentFeedback: (assignmentId, options = {}) => rpc('v2_assignment_student_feedback', {
            p_school_id: getSchoolId(), p_assignment_id: assignmentId
        }, options),
        saveStudentFeedback: ({ assignmentId, studentId, activityType = '', note, reviewStatus = 'unreviewed', responseRevision = null, expectedRevision = 0 }, options = {}) => writeRpc('v2_save_student_assignment_feedback', {
            p_school_id: getSchoolId(), p_assignment_id: assignmentId, p_student_id: studentId,
            p_activity_type: activityType, p_note: note, p_review_status: reviewStatus,
            p_response_revision: responseRevision, p_expected_revision: expectedRevision
        }, options),
        studentFeedbackHistory: (studentId, assignmentId, activityType = '', offset = 0, options = {}) => rpc('v2_student_feedback_history', {
            p_school_id: getSchoolId(), p_assignment_id: assignmentId, p_student_id: studentId,
            p_activity_type: activityType, p_offset: offset
        }, options),
        classProgress: (classId, from, to, { activity = undefined, ...options } = {}) => {
            const args = { p_school_id: getSchoolId(), p_class_id: classId, p_from: from, p_to: to };
            if (!activity) return rpc('v2_teacher_class_progress', args, options);
            return rpc('v2_teacher_class_progress', { ...args, p_activity_type: activity === 'reading-check' ? '' : activity }, options);
        },
        listProgressVocabulary: (classId, { signal = undefined } = {}) => collection((client, count) =>
            sparksSchema(client).from('v_class_assignments').select('id,title,kind,release_at,withdrawn', count)
                .eq('class_id', classId).eq('school_id', getSchoolId()).eq('kind', 'vocabulary').eq('withdrawn', false)
                .lte('release_at', new Date().toISOString()), [['release_at', false], ['id']], signal),
        readWordHuntEvidence: (assignmentId, studentId, options = {}) => rpc('v2_read_word_hunt_evidence', {
            p_assignment_id: assignmentId, p_student_id: studentId
        }, options),
        downloadWordHuntImage: (path, options = {}) => supabaseService.downloadWordHuntImage(path, options),
        listVerifiedVocabularyCompletions: (assignmentId, options = {}) => rpc('v2_list_verified_vocabulary_completions', {
            p_assignment_id: assignmentId
        }, options),
        classGradebook: (classId, from, to, options = {}) => rpc('v2_teacher_class_gradebook', {
            p_school_id: getSchoolId(), p_class_id: classId, p_from: from, p_to: to
        }, options),
        setAssignmentGrading: (assignmentId, config, expectedRevision, options = {}) => studentWrite('v2_teacher_set_assignment_grading', {
            p_school_id: getSchoolId(), p_assignment_id: assignmentId, p_config: config, p_expected_revision: expectedRevision
        }, options),
        publishVocabularyGrades: (assignmentId, expectedRevision, options = {}) => studentWrite('v2_teacher_publish_vocabulary_grades', {
            p_school_id: getSchoolId(), p_assignment_id: assignmentId, p_expected_revision: expectedRevision
        }, options),
        myVocabularyGrades: (classId, options = {}) => rpc('v2_my_class_vocabulary_grades', {
            p_school_id: getSchoolId(), p_class_id: classId
        }, options),
        studentInsight: (studentId, schoolYear, options = {}) => rpc('v2_teacher_student_insight', {
            p_school_id: getSchoolId(), p_student_id: studentId, p_school_year: schoolYear
        }, options),
        studentAttempts: (studentId, assignmentId, activityType, offset = 0, options = {}) => rpc('v2_teacher_student_attempts', {
            p_school_id: getSchoolId(), p_student_id: studentId, p_assignment_id: assignmentId,
            p_activity_type: activityType, p_offset: offset, p_limit: 20
        }, options),
        async listSubjects(options = {}) {
            const schoolId = getSchoolId();
            return collection((client, count) => sparksSchema(client).from('v_teacher_subjects').select(TEACHER_SUBJECT_VIEW_COLUMNS, count)
                .eq('school_id', schoolId), [['name'], ['id']], options.signal);
        },
        async createSubject(name, options = {}) {
            const schoolId = getSchoolId();
            const payload = { name: String(name).trim(), school_id: schoolId };
            return write(client => sparksSchema(client).from('v_teacher_subjects').insert(payload).select(TEACHER_SUBJECT_VIEW_COLUMNS).single(), options);
        },
        async listClasses(options = {}) {
            const schoolId = getSchoolId();
            return rpc('v2_list_teaching_classes', { p_school_id: schoolId }, options);
        },
        async listOwnMaterials(options = {}) {
            const schoolId = getSchoolId();
            options.signal?.throwIfAborted();
            const client = await getClient();
            options.signal?.throwIfAborted();
            const { data: { user }, error } = await client.auth.getUser();
            options.signal?.throwIfAborted();
            if (error) throw error;
            if (!user) throw new Error('Sign in to assign materials.');
            const [vocabulary, sparks] = await Promise.all([
                collection((client, count) => sparksSchema(client).from('v_vocabularies').select('id,name,content_revision', count)
                    .eq('school_id', schoolId).is('archived_at', null), [['name'], ['id']], options.signal, client),
                collection((client, count) => sparksSchema(client).from('v_weekly_sparks').select('id,title', count)
                    .eq('school_id', schoolId), [['title'], ['id']], options.signal, client)
            ]);
            return [...vocabulary.map(v => ({ id: v.id, title: v.name, revision: v.content_revision, kind: 'vocabulary' })),
                ...sparks.map(s => ({ id: s.id, title: s.title, revision: null, kind: 'spark' }))];
        },
        async createClass({ name, subjectId, schoolYear }, options = {}) {
            const schoolId = getSchoolId();
            return writeRpc('v2_create_teaching_class', { p_school_id: schoolId, p_name: String(name).trim(),
                p_subject_id: subjectId, p_school_year: Number(schoolYear) }, options);
        },
        async setClassArchived(classId, archived, options = {}) {
            const value = Boolean(archived);
            return write(client => sparksSchema(client).from('v_teaching_classes').update({ archived: value })
                .eq('id', classId).select(TEACHING_CLASS_VIEW_COLUMNS).single(), options);
        },
        listClassTeachers: (classId, options = {}) => rpc('v2_get_class_teachers', { p_class_id: classId }, options),
        setClassTeacher: (classId, teacherId, active, options = {}) => writeRpc('v2_set_class_teacher', { p_class_id: classId, p_teacher_id: teacherId, p_active: active }, options),
        getResults: (assignmentId, options = {}) => rpc('v2_assignment_results', { p_assignment_id: assignmentId }, options),
        listInvitations: (classId, options = {}) => rpc('v2_list_class_invitations', { p_class_id: classId }, options),
        revokeInvitation: (invitationId, options = {}) => writeRpc('v2_revoke_class_invitation', { p_invitation_id: invitationId }, options),
        inviteStudents: (classId, emails, options = {}) => writeRpc('v2_invite_class_students', { p_class_id: classId, p_emails: emails }, options),
        getRoster: (classId, options = {}) => rpc('v2_class_roster', { p_class_id: classId }, options),
        inviteStudent: (classId, email, options = {}) => writeRpc('v2_invite_class_student', { p_class_id: classId, p_email: email }, options),
        removeStudent: (classId, studentId, options = {}) => writeRpc('v2_remove_class_student', { p_class_id: classId, p_student_id: studentId }, options),
        listMyClasses: (options = {}) => rpc('v2_my_teaching_classes', {}, options),
        listMyInvitations: (options = {}) => rpc('v2_my_class_invitations', {}, options),
        acceptInvitation: (invitationId, options = {}) => writeRpc('v2_accept_class_invitation', { p_invitation_id: invitationId }, options),
        async listAssignments(classId, options = {}) {
            const schoolId = classId ? null : getSchoolId();
            return collection((client, count) => sparksSchema(client).from('v_class_assignments').select(CLASS_ASSIGNMENT_VIEW_COLUMNS, count)
                .eq(classId ? 'class_id' : 'school_id', classId || schoolId), [['release_at', false], ['id', false]], options.signal);
        },
        async listResponses(assignmentId, options = {}) {
            return collection((client, count) => sparksSchema(client).from('v_class_assignment_responses').select(CLASS_ASSIGNMENT_RESPONSE_VIEW_COLUMNS, count)
                .eq('assignment_id', assignmentId), [['submitted_at'], ['student_id']], options.signal);
        },
        async listReviewResponses(assignmentIds, options = {}) {
            const rows = [], ids = [...new Set(assignmentIds)];
            for (let offset = 0; offset < ids.length; offset += 50) {
                rows.push(...await collection((client, count) => sparksSchema(client).from('v_class_assignment_responses')
                    .select('assignment_id,student_id,revision,evaluation', count)
                    .in('assignment_id', ids.slice(offset, offset + 50)), [['assignment_id'], ['student_id']], options.signal));
            }
            return rows;
        },
        readWritingDrafts: (assignmentId, options = {}) => studentWrite('v2_read_class_writing_drafts', {
            p_assignment_id: assignmentId
        }, options),
        saveWritingDraft: (assignmentId, item, options = {}) => studentWrite('v2_save_class_writing_draft', {
            p_assignment_id: assignmentId, p_writer_id:item.writer, p_version:item.version, p_edit_id:item.editId,
            p_answers:item.answers, p_seen:item.seen, p_response_revision:item.responseRevision, p_resolve:item.resolve
        }, options),
        checkSpark: (assignmentId, answers, expectedRevision, options = {}) => studentWrite('v2_check_class_spark', {
            p_assignment_id: assignmentId, p_answers: answers, p_expected_revision: expectedRevision
        }, options),
        saveResponse: (assignmentId, response, expectedRevision, options = {}) => studentWrite('v2_save_class_response', {
            p_assignment_id: assignmentId, p_response: response, p_expected_revision: expectedRevision
        }, options),
        readAssignment: (assignmentId, options = {}) => rpc('v2_read_class_assignment', { p_assignment_id: assignmentId }, options),
        publishMaterial: ({ classIds, kind, materialId, releaseAt, publicationKey, expectedRevision = null, dueAt = null, closeAt = null }, options = {}) =>
            writeRpc('v2_publish_class_material', { p_class_ids: classIds, p_kind: kind, p_material_id: materialId,
                p_release_at: releaseAt, p_expected_revision: expectedRevision, p_publication_key: publicationKey, p_due_at: dueAt, p_close_at: closeAt }, options),
        vocabularyPublicationState: (materialId, options = {}) => rpc('v2_vocabulary_publication_state', { p_school_id: getSchoolId(), p_material_id: materialId }, options),
        previewVocabularyChange: (materialId, request, options = {}) => rpc('v2_preview_vocabulary_change', { p_school_id: getSchoolId(), p_material_id: materialId, p_request: request }, options),
        applyVocabularyChange: (materialId, request, token, requestKey, options = {}) => writeRpc('v2_apply_vocabulary_change', { p_school_id: getSchoolId(), p_material_id: materialId, p_request: request, p_preview_token: token, p_request_key: requestKey }, options),
        auditVocabularyPublications: (options = {}) => rpc('v2_audit_vocabulary_publications', { p_school_id: getSchoolId() }, options),
        withdrawAssignment: (assignmentId, options = {}) => writeRpc('v2_withdraw_assignment', { p_assignment_id: assignmentId }, options)
    });
}

export const classroomRepository = createClassroomRepository(async () => {
    await supabaseService.init();
    return supabaseService.getClient();
}, requireSchoolId, { getIdentity: () => serviceMutationIdentity(supabaseService), context: schoolContext });

export function assignmentVocabulary(detail) {
    if (detail.kind !== 'vocabulary') throw new Error('This assignment is not a vocabulary activity.');
    return { ...detail.content, ...(detail.vocabularyPlacement || {}), id: detail.materialId, assignmentId: detail.id, contentRevision: detail.content_revision, contentVersionId: detail.version_id,
        releaseAt: detail.release_at, closeAt: detail.close_at, withdrawn: Boolean(detail.withdrawn),
        replacementCredits: detail.replacementCredits || [],
        name: detail.title, subjectSlug: 'assignment', className: detail.className, classId: detail.classId || detail.class_id,
        __source: 'assignment', path: null };
}
