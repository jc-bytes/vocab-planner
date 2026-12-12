// Clean frontend RPC client for the Sparks v2 schema (sparks.*).
// All writes use row-level (revision, opId) idempotency with zero receipt tables.

export const V2_ACTIVITY_TYPES = Object.freeze({
    FLASHCARDS: 'flashcards',
    MATCHING: 'matching',
    FILL_IN_BLANK: 'fill-in-blank',
    QUIZ: 'quiz',
    SCRAMBLE: 'scramble',
    WORD_SEARCH: 'word-search',
    CROSSWORD: 'crossword',
    HANGMAN: 'hangman',
    SPEED_MATCH: 'speed-match',
    SYNONYM_ANTONYM: 'synonym-antonym',
    SPARK_READING: 'spark-reading',
    TIMED_READING: 'timed-reading',
    WORD_HUNT: 'word-hunt',
    ILLUSTRATION: 'illustration',
});

export function createSparksV2Client(getClient) {
    async function callRpc(fnName, params = {}, { signal = undefined } = {}) {
        const client = await getClient();
        let query = client.schema('sparks').rpc(fnName, params);
        if (signal && typeof query.abortSignal === 'function') {
            query = query.abortSignal(signal);
        }
        const { data, error } = await query;
        if (error) throw error;
        return Array.isArray(data) ? data[0] : data;
    }

    return Object.freeze({
        // Curriculum & publishing
        /** @param {Record<string, any>} material @param {Record<string, any>} [options] */
        saveMaterial({
            schoolId, slug, kind, title, content, expectedRevision = 0,
            description = '', grades = [], topics = [], subjectId = null,
            scheduleDate = null, trimester = '', month = '', week = null, status = 1,
        }, options) {
            return callRpc('v2_save_material', {
                p_school_id: schoolId,
                p_slug: slug,
                p_kind: kind,
                p_title: title,
                p_content: content,
                p_expected_revision: expectedRevision,
                p_description: description,
                p_grades: grades,
                p_topics: topics,
                p_subject_id: subjectId,
                p_schedule_date: scheduleDate,
                p_trimester: trimester,
                p_month: month,
                p_week: week,
                p_status: status,
            }, options);
        },

        publishAssignment({
            classIds, materialId, studentContent, answerKey = {}, title = null,
            releaseAt = null, dueAt = null, closeAt = null,
            publicationKey = crypto.randomUUID(), gradingConfig = {}, learningConfig = {},
        }, options) {
            return callRpc('v2_publish_assignment', {
                p_class_ids: classIds,
                p_material_id: materialId,
                p_student_content: studentContent,
                p_answer_key: answerKey,
                p_title: title,
                p_release_at: releaseAt,
                p_due_at: dueAt,
                p_close_at: closeAt,
                p_publication_key: publicationKey,
                p_grading_config: gradingConfig,
                p_learning_config: learningConfig,
            }, options);
        },

        // Student ephemeral sessions & activity completions
        startOrResumeSession({ assignmentId, activityType, writerId, initialState = {} }, options) {
            return callRpc('v2_start_or_resume_session', {
                p_assignment_id: assignmentId,
                p_activity_type: activityType,
                p_writer_id: writerId,
                p_initial_state: initialState,
            }, options);
        },

        saveSessionCheckpoint({
            assignmentId, activityType, writerId,
            opId = crypto.randomUUID(), expectedRevision = null, state = {}, activeSeconds = 0,
        }, options) {
            return callRpc('v2_save_session_checkpoint', {
                p_assignment_id: assignmentId,
                p_activity_type: activityType,
                p_writer_id: writerId,
                p_op_id: opId,
                p_expected_revision: expectedRevision,
                p_state: state,
                p_active_seconds: Math.max(0, Math.floor(Number(activeSeconds) || 0)),
            }, options);
        },

        completeActivity({
            assignmentId, activityType, writerId, opId = crypto.randomUUID(),
            score, accuracy = null, correctCount = 0, attemptedCount = 0,
            activeSeconds = 0, points = 0, stars = 0, longestCombo = 0,
            isComplete = true, isRequired = true,
        }, options) {
            return callRpc('v2_complete_activity', {
                p_assignment_id: assignmentId,
                p_activity_type: activityType,
                p_writer_id: writerId,
                p_op_id: opId,
                p_score: score,
                p_accuracy: accuracy,
                p_correct_count: correctCount,
                p_attempted_count: attemptedCount,
                p_active_seconds: Math.max(0, Math.floor(Number(activeSeconds) || 0)),
                p_points: points,
                p_stars: stars,
                p_longest_combo: longestCombo,
                p_is_complete: Boolean(isComplete),
                p_is_required: Boolean(isRequired),
            }, options);
        },

        // Written responses & teacher feedback
        submitWrittenResponse({
            assignmentId, writerId, opId = crypto.randomUUID(),
            answers = {}, expectedRevision = null,
            activityType = V2_ACTIVITY_TYPES.SPARK_READING, activeSeconds = 0,
        }, options) {
            return callRpc('v2_submit_written_response', {
                p_assignment_id: assignmentId,
                p_writer_id: writerId,
                p_op_id: opId,
                p_answers: answers,
                p_expected_revision: expectedRevision,
                p_activity_type: activityType,
                p_active_seconds: Math.max(0, Math.floor(Number(activeSeconds) || 0)),
            }, options);
        },

        saveTeacherFeedback({
            assignmentId, studentId, note, reviewStatus = 1,
            activityType = '', expectedRevision = 0, submissionRevision = null,
        }, options) {
            return callRpc('v2_save_teacher_feedback', {
                p_assignment_id: assignmentId,
                p_student_id: studentId,
                p_note: note,
                p_review_status: reviewStatus,
                p_activity_type: activityType,
                p_expected_revision: expectedRevision,
                p_submission_revision: submissionRevision,
            }, options);
        },

        getClassCompletionBoard({ classId, limitStudents = 100, offsetStudents = 0 }, options) {
            return callRpc('v2_get_class_completion_board', {
                p_class_id: classId,
                p_limit_students: limitStudents,
                p_offset_students: offsetStudents,
            }, options);
        },

        // Wallet & Arcade
        claimWelcomeBonus(options) {
            return callRpc('v2_claim_welcome_bonus', {}, options);
        },

        startArcadeMinute({ eventId, gameId, clientId = '' }, options) {
            return callRpc('v2_start_arcade_minute', {
                p_event_id: eventId,
                p_game_id: gameId,
                p_client_id: clientId,
            }, options);
        },

        recoverArcadeMinute({ eventId, gameId, clientId = '' }, options) {
            return callRpc('v2_recover_arcade_minute', {
                p_event_id: eventId,
                p_game_id: gameId,
                p_client_id: clientId,
            }, options);
        },

        submitArcadeScore({ gameId, score, metadata = {} }, options) {
            return callRpc('v2_submit_arcade_score', {
                p_game_id: gameId,
                p_score: score,
                p_metadata: metadata,
            }, options);
        },

        // Student dashboard, unit work & coin gifts
        saveUnitWork({ assignmentId, opId = crypto.randomUUID(), expectedRevision = null, workPatch = {} }, options) {
            return callRpc('v2_save_unit_work', {
                p_assignment_id: assignmentId,
                p_op_id: opId,
                p_expected_revision: expectedRevision,
                p_work_patch: workPatch,
            }, options);
        },

        getOwnSummary(options) {
            return callRpc('v2_get_own_summary', {}, options);
        },

        getStudentDashboard({ targetUserId = null } = {}, options) {
            return callRpc('v2_get_student_dashboard', {
                p_target_user_id: targetUserId,
            }, options);
        },

        setLateOverride({ attemptId, excused, reason = '' }, options) {
            return callRpc('v2_set_late_override', {
                p_attempt_id: attemptId,
                p_excused: Boolean(excused),
                p_reason: reason,
            }, options);
        },

        giftCoins({ eventId, studentId, amount }, options) {
            return callRpc('v2_gift_coins', {
                p_event_id: eventId,
                p_student_id: studentId,
                p_amount: amount,
            }, options);
        },

        acceptGiftCoins({ eventId }, options) {
            return callRpc('v2_accept_gift_coins', {
                p_event_id: eventId,
            }, options);
        },

        publishAssignmentGrades({ assignmentId, gradingPolicy = {}, studentGrades = [] }, options) {
            return callRpc('v2_publish_assignment_grades', {
                p_assignment_id: assignmentId,
                p_grading_policy: gradingPolicy,
                p_student_grades: studentGrades,
            }, options);
        },

        listFeedbackHistory({ assignmentId, studentId, activityType = '' }, options) {
            return callRpc('v2_list_feedback_history', {
                p_assignment_id: assignmentId,
                p_student_id: studentId,
                p_activity_type: activityType,
            }, options);
        },

        // School, class roster, vocabulary metadata & teacher analytics
        getMySchoolAccess(options) {
            return callRpc('v2_my_school_access', {}, options);
        },

        listTeachingClasses({ schoolId }, options) {
            return callRpc('v2_list_teaching_classes', { p_school_id: schoolId }, options);
        },

        createTeachingClass({ schoolId, subjectId = null, name, schoolYear }, options) {
            return callRpc('v2_create_teaching_class', {
                p_school_id: schoolId,
                p_subject_id: subjectId,
                p_name: name,
                p_school_year: Number(schoolYear),
            }, options);
        },

        getClassRoster({ classId }, options) {
            return callRpc('v2_class_roster', { p_class_id: classId }, options);
        },

        listVocabularyMetadata({ schoolId }, options) {
            return callRpc('v2_list_vocabulary_metadata', { p_school_id: schoolId }, options);
        },

        withdrawAssignment({ assignmentId }, options) {
            return callRpc('v2_withdraw_assignment', { p_assignment_id: assignmentId }, options);
        },

        getTeacherDashboardAnalytics({ schoolId, grade = null }, options) {
            return callRpc('v2_get_teacher_dashboard_analytics', {
                p_school_id: schoolId,
                p_grade: grade === null || grade === '' ? null : Number(grade),
            }, options);
        },

        // Zero-storage v2 view queries (backing repositories without duplicating tables)
        async queryView(viewName, buildQuery, { signal = undefined } = {}) {
            const client = await getClient();
            let query = client.schema('sparks').from(viewName);
            query = buildQuery(query);
            if (signal && typeof query.abortSignal === 'function') {
                query = query.abortSignal(signal);
            }
            const { data, error } = await query;
            if (error) throw error;
            return data;
        },
    });
}
