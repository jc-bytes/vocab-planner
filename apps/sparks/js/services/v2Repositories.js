// Drop-in Sparks v2 repository adapters backed exclusively by the 25-table sparks.* schema
// and its zero-storage views (sparks.v_*). Returns the exact camelCase shapes used by UI screens.

import { createSparksV2Client, V2_ACTIVITY_TYPES } from './sparksV2Client.js';
import { mapScoreRow, parseGrade } from './supabaseValues.js';
import { mapVocabularyRow } from './vocabularyRepository.js';
import { mapSparkRow } from './sparksRepository.js';
import { mapSubjectRow } from './subjectsRepository.js';
import {
    CLASS_ASSIGNMENT_RESPONSE_VIEW_COLUMNS,
    CLASS_ASSIGNMENT_VIEW_COLUMNS,
    SCORE_VIEW_COLUMNS,
    TEACHER_SUBJECT_VIEW_COLUMNS,
    VOCABULARY_VIEW_COLUMNS,
    WEEKLY_SPARK_VIEW_COLUMNS
} from './viewColumns.js';

export function createSparksV2Repositories({ getClient, getSchoolId }) {
    const v2 = createSparksV2Client(getClient);

    const vocabulary = Object.freeze({
        async list(options = {}) {
            const schoolId = getSchoolId();
            const rows = await v2.queryView('v_vocabularies', q =>
                q.select(VOCABULARY_VIEW_COLUMNS).eq('school_id', schoolId).is('archived_at', null), options);
            return (rows || []).map(mapVocabularyRow);
        },
        async get(slug, options = {}) {
            const schoolId = getSchoolId();
            const row = await v2.queryView('v_vocabularies', q =>
                q.select(VOCABULARY_VIEW_COLUMNS).eq('school_id', schoolId).eq('id', slug).maybeSingle(), options);
            return mapVocabularyRow(row);
        },
        async save(slug, vocab = {}, options = {}) {
            const schoolId = getSchoolId();
            const grades = (Array.isArray(vocab.grades) ? vocab.grades : [])
                .map(g => Number.parseInt(String(g), 10))
                .filter(Number.isInteger);
            return v2.saveMaterial({
                schoolId,
                slug,
                kind: 1,
                title: vocab.name || vocab.title || '',
                description: vocab.description || '',
                grades,
                topics: Array.isArray(vocab.topics) ? vocab.topics : [],
                subjectId: /^[0-9a-f-]{36}$/i.test(vocab.subjectSlug || '') ? vocab.subjectSlug : null,
                scheduleDate: vocab.assignedDate || null,
                trimester: vocab.trimester || '',
                month: vocab.month || '',
                week: vocab.week ? Number.parseInt(String(vocab.week), 10) : null,
                status: vocab.archivedAt ? 2 : 1,
                content: {
                    words: Array.isArray(vocab.words) ? vocab.words : [],
                    activitySettings: vocab.activitySettings || {},
                },
                expectedRevision: Number.isInteger(vocab.contentRevision) ? vocab.contentRevision : 0,
            }, options);
        },
    });

    const sparks = Object.freeze({
        async list(options = {}) {
            const schoolId = getSchoolId();
            const rows = await v2.queryView('v_weekly_sparks', q =>
                q.select(WEEKLY_SPARK_VIEW_COLUMNS).eq('school_id', schoolId).order('id', { ascending: true }), options);
            return (rows || []).map(mapSparkRow);
        },
        async save(id, spark = {}, options = {}) {
            const schoolId = getSchoolId();
            const grades = (Array.isArray(spark.targetGrades) ? spark.targetGrades : [6, 7, 8, 9])
                .map(g => Number.parseInt(String(g), 10))
                .filter(Number.isInteger);
            const status = spark.status === 'draft' ? 0 : (spark.status === 'archived' ? 2 : 1);
            return v2.saveMaterial({
                schoolId,
                slug: id.startsWith('spark:') ? id : `spark:${id}`,
                kind: 2,
                title: spark.title || '',
                grades,
                topics: Array.isArray(spark.topics) ? spark.topics : [],
                subjectId: /^[0-9a-f-]{36}$/i.test(spark.subjectSlug || '') ? spark.subjectSlug : null,
                scheduleDate: spark.scheduledDate || null,
                status,
                content: {
                    sparkType: spark.sparkType || 'cool_fact',
                    sparkText: spark.sparkText || '',
                    whyItMatters: spark.whyItMatters || '',
                    question: spark.question || '',
                    gradeQuestions: spark.gradeQuestions || {},
                    checkMode: spark.checkMode || 'open',
                    questions: Array.isArray(spark.questions) ? spark.questions : [],
                    sourceTitle: spark.sourceTitle || '',
                    sourceUrl: spark.sourceUrl || '',
                },
                expectedRevision: Number.isInteger(spark.contentRevision) ? spark.contentRevision : 0,
            }, options);
        },
    });

    const subjects = Object.freeze({
        async list(options = {}) {
            const schoolId = getSchoolId();
            const rows = await v2.queryView('v_teacher_subjects', q =>
                q.select(TEACHER_SUBJECT_VIEW_COLUMNS).eq('school_id', schoolId).order('sort_order', { ascending: true }), options);
            return (rows || []).map(mapSubjectRow);
        },
    });

    const leaderboard = Object.freeze({
        async listTop({ grade, gameId, lowerIsBetter = false, limit = 5 }, options = {}) {
            const rows = await v2.queryView('v_scores', q =>
                q.select(SCORE_VIEW_COLUMNS)
                    .eq('grade_level', parseGrade(grade))
                    .eq('game_id', gameId)
                    .order('score', { ascending: lowerIsBetter })
                    .limit(limit), options);
            return (rows || []).map(mapScoreRow);
        },
        async listForUser(userId, options = {}) {
            const rows = await v2.queryView('v_scores', q =>
                q.select(SCORE_VIEW_COLUMNS).eq('user_id', userId), options);
            return (rows || []).map(mapScoreRow);
        },
        submitScore(payload, options = {}) {
            return v2.submitArcadeScore(payload, options);
        },
    });

    const studentProgress = Object.freeze({
        getSummary(options = {}) {
            return v2.getOwnSummary(options);
        },
        getDashboard(targetUserId = null, options = {}) {
            return v2.getStudentDashboard({ targetUserId }, options);
        },
        startOrResumeSession(payload, options = {}) {
            return v2.startOrResumeSession(payload, options);
        },
        saveCheckpoint(payload, options = {}) {
            return v2.saveSessionCheckpoint(payload, options);
        },
        completeActivity(payload, options = {}) {
            return v2.completeActivity(payload, options);
        },
        submitWrittenResponse(payload, options = {}) {
            return v2.submitWrittenResponse(payload, options);
        },
        saveUnitWork(payload, options = {}) {
            return v2.saveUnitWork(payload, options);
        },
    });

    const classroom = Object.freeze({
        publishAssignment(payload, options = {}) {
            return v2.publishAssignment(payload, options);
        },
        saveStudentFeedback(payload, options = {}) {
            return v2.saveTeacherFeedback(payload, options);
        },
        studentFeedbackHistory(payload, options = {}) {
            return v2.listFeedbackHistory(payload, options);
        },
        classCompletionBoard(payload, options = {}) {
            return v2.getClassCompletionBoard(payload, options);
        },
        setLateOverride(payload, options = {}) {
            return v2.setLateOverride(payload, options);
        },
        publishGrades(payload, options = {}) {
            return v2.publishAssignmentGrades(payload, options);
        },
        async listAssignments(classId, options = {}) {
            const rows = await v2.queryView('v_class_assignments', q =>
                q.select(CLASS_ASSIGNMENT_VIEW_COLUMNS).eq('class_id', classId).eq('withdrawn', false).order('release_at', { ascending: false }), options);
            return rows || [];
        },
        async listResponses(assignmentId, options = {}) {
            const rows = await v2.queryView('v_class_assignment_responses', q =>
                q.select(CLASS_ASSIGNMENT_RESPONSE_VIEW_COLUMNS).eq('assignment_id', assignmentId), options);
            return rows || [];
        },
    });

    const wallet = Object.freeze({
        claimWelcomeBonus(options = {}) {
            return v2.claimWelcomeBonus(options);
        },
        startArcadeMinute(payload, options = {}) {
            return v2.startArcadeMinute(payload, options);
        },
        recoverArcadeMinute(payload, options = {}) {
            return v2.recoverArcadeMinute(payload, options);
        },
        giftCoins(payload, options = {}) {
            return v2.giftCoins(payload, options);
        },
        acceptGiftCoins(payload, options = {}) {
            return v2.acceptGiftCoins(payload, options);
        },
    });

    const school = Object.freeze({
        getAccess(options = {}) {
            return v2.getMySchoolAccess(options);
        },
        listClasses(options = {}) {
            return v2.listTeachingClasses({ schoolId: getSchoolId() }, options);
        },
        createClass({ subjectId = null, name, schoolYear }, options = {}) {
            return v2.createTeachingClass({ schoolId: getSchoolId(), subjectId, name, schoolYear }, options);
        },
        classRoster(classId, options = {}) {
            return v2.getClassRoster({ classId }, options);
        },
        listVocabularyMetadata(options = {}) {
            return v2.listVocabularyMetadata({ schoolId: getSchoolId() }, options);
        },
        withdrawAssignment(assignmentId, options = {}) {
            return v2.withdrawAssignment({ assignmentId }, options);
        },
        dashboardAnalytics({ grade = null } = {}, options = {}) {
            return v2.getTeacherDashboardAnalytics({ schoolId: getSchoolId(), grade }, options);
        },
    });

    return Object.freeze({
        activityTypes: V2_ACTIVITY_TYPES,
        client: v2,
        school,
        vocabulary,
        sparks,
        subjects,
        leaderboard,
        studentProgress,
        classroom,
        wallet,
    });
}
