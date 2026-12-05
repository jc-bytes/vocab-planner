import { coinActionFixture } from '../scripts/lib/wallet-summary-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createClient } from '@supabase/supabase-js';
import { createClassroomRepository } from '../js/services/classroomRepository.js';
import { execFileSync } from 'node:child_process';

import {
    AUDIT_PASSWORD,
    readLocalSupabaseStatus, createLocalAdminClient, getBrowserSupabaseConfig, runLocalAuditSql
} from '../scripts/lib/local-supabase-audit.mjs';
import { serverStateQuery } from '../js/services/serverStateQuery.js';
import { schoolContext } from '../js/services/schoolContext.js';
import { leaderboardRepository } from '../js/services/leaderboardRepository.js';
import { settingsRepository } from '../js/services/settingsRepository.js';
import { sparksRepository } from '../js/services/sparksRepository.js';
import { studentProgressRepository } from '../js/services/studentProgressRepository.js';
import { subjectsRepository } from '../js/services/subjectsRepository.js';
import { teacherExportRepository } from '../js/services/teacherExportRepository.js';
import { vocabularyRepository } from '../js/services/vocabularyRepository.js';
import { supabaseService } from '../js/supabaseService.js';
import {
    getActiveStudentStorageOwner,
    setActiveStudentStorageOwner
} from '../js/student/persistence/studentStorage.js';

const RUN_ID = `acceptance-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const ACTIVITY_TIME_BOUNDARY_BUFFER_MS = 1000;
const IDS = {
    settings: `${RUN_ID}-settings`,
    subject: `${RUN_ID}-subject`,
    vocabulary: `${RUN_ID}-vocabulary`,
    activityVocabulary: `${RUN_ID}-activity-vocabulary`,
    spark: `${RUN_ID}-spark`,
    unit: `${RUN_ID}-unit`,
    peerEmail: `${RUN_ID}@aid.edu.pa`,
    signupEmail: `${RUN_ID}-public@aid.edu.pa`,
    exportFilename: `${RUN_ID}.json`
};

function localClient(browserConfig) {
    return createClient(browserConfig.url, browserConfig.publishableKey, {
        auth: {
            autoRefreshToken: false,
            detectSessionInUrl: false,
            persistSession: false
        }
    });
}

async function signIn(client, email) {
    const { data, error } = await client.auth.signInWithPassword({ email, password: AUDIT_PASSWORD });
    if (error) throw error;
    assert.ok(data.user?.id, `Expected a signed-in user for ${email}`);
    await client.realtime.setAuth(data.session.access_token);
    return data.user;
}

async function withServiceClient(client, callback) {
    const previousClient = supabaseService.client;
    const previousUser = supabaseService.currentUser;
    const previousSession = supabaseService.currentSession;
    const previousInitialized = supabaseService.initialized;
    const previousInitPromise = supabaseService.initPromise;
    supabaseService.client = client;
    supabaseService.initialized = true;
    supabaseService.initPromise = null;
    try {
        const { data: { user } } = await client.auth.getUser();
        supabaseService.currentUser = user ? { ...user, uid:user.id } : null;
        await schoolContext.load(user?.id);
        return await callback();
    } finally {
        supabaseService.client = previousClient;
        supabaseService.currentUser = previousUser;
        supabaseService.currentSession = previousSession;
        supabaseService.initialized = previousInitialized;
        supabaseService.initPromise = previousInitPromise;
    }
}

async function expectRejected(operation, messagePattern = null) {
    let caught = null;
    try {
        await operation();
    } catch (error) {
        caught = error;
    }
    assert.ok(caught, 'Expected the operation to be rejected by authorization or validation.');
    if (messagePattern) {
        assert.match(String(caught.message || caught), messagePattern);
    }
    return caught;
}

async function waitFor(predicate, message, timeoutMs = 8000) {
    const started = Date.now();
    let lastError = null;
    while (Date.now() - started < timeoutMs) {
        try {
            if (await predicate()) return;
        } catch (error) {
            lastError = error;
        }
        await new Promise(resolve => setTimeout(resolve, 50));
    }
    throw new Error(`${message}${lastError ? `: ${lastError.message}` : ''}`);
}

async function waitForMinimumActivityDuration(attempt) {
    const minimumSeconds = Number(attempt?.minimumSeconds);
    assert.ok(Number.isFinite(minimumSeconds) && minimumSeconds >= 0,
        'Expected the activity attempt to provide a valid minimum duration.');
    await new Promise(resolve => setTimeout(
        resolve,
        (minimumSeconds * 1000) + ACTIVITY_TIME_BOUNDARY_BUFFER_MS
    ));
}

function channelJoined(client) {
    return client.getChannels().length === 1 && client.getChannels()[0]?.state === 'joined';
}

async function createPeerStudent(admin) {
    const provisioningToken = crypto.randomUUID();
    await admin.rpc('issue_auth_user_provisioning_ticket', {
        p_email: IDS.peerEmail,
        p_token: provisioningToken
    }).throwOnError();
    const { data: created, error: createError } = await admin.auth.admin.createUser({
        email: IDS.peerEmail,
        password: AUDIT_PASSWORD,
        email_confirm: true,
        user_metadata: {
            first_name: 'Acceptance',
            last_name: 'Peer',
            provisioning_token: provisioningToken
        }
    });
    if (createError) throw createError;
    const peer = created.user;
    await admin.auth.admin.updateUserById(peer.id, {
        user_metadata: { first_name: 'Acceptance', last_name: 'Peer' }
    });
    await admin.from('profiles').upsert({
        user_id: peer.id,
        role: 'student',
        first_name: 'Acceptance',
        last_name: 'Peer',
        email: IDS.peerEmail,
        grade_level: 7,
        section_letter: 'B',
        must_change_password: false
    }, { onConflict: 'user_id' }).throwOnError();
    await admin.rpc('provision_student_progress_v2', {
        p_student_id: peer.id,
        p_student_profile: {
            firstName: 'Acceptance', lastName: 'Peer', name: 'Acceptance Peer',
            email: IDS.peerEmail, grade: '7', group: 'B'
        }
    }).throwOnError();
    return peer;
}

// Per-run school fixtures avoid changing the shared browser-audit accounts/content.
async function seedSchoolAcceptanceData() {
 const status=await readLocalSupabaseStatus({startIfStopped:false});
 const admin=createLocalAdminClient(status), browserConfig=getBrowserSupabaseConfig(status), users={};
 for(const [role,label] of [['teacher','Teacher'],['student','Student']]) {
  const email=`${RUN_ID}-${role}@aid.edu.pa`, token=crypto.randomUUID();
  await admin.rpc('issue_auth_user_provisioning_ticket',{p_email:email,p_token:token}).throwOnError();
  const {data,error}=await admin.auth.admin.createUser({email,password:AUDIT_PASSWORD,email_confirm:true,user_metadata:{provisioning_token:token,first_name:'Audit',last_name:label}});
  if(error)throw error; users[role]=data.user;
  await admin.from('profiles').update({role,first_name:'Audit',last_name:label,grade_level:role==='student'?6:null,section_letter:role==='student'?'A':null,must_change_password:false}).eq('user_id',data.user.id).throwOnError();
 }
 const schoolId=crypto.randomUUID();
 runLocalAuditSql(`insert into public.schools(id,name,timezone) values('${schoolId}','${RUN_ID}','America/Panama');
 insert into public.school_memberships(school_id,user_id,active,grade,section) values('${schoolId}','${users.teacher.id}',true,null,null),('${schoolId}','${users.student.id}',true,'6','A');
 insert into public.school_member_roles(school_id,user_id,role) values('${schoolId}','${users.teacher.id}','school_admin'),('${schoolId}','${users.teacher.id}','teacher'),('${schoolId}','${users.student.id}','student');`);
 const client=localClient(browserConfig); await signIn(client,users.teacher.email);
 try {
  await client.rpc('set_school_year_v1',{p_school_id:schoolId,p_year:2026,p_label:'2026',p_archived:false}).throwOnError();
  const repo=createClassroomRepository(()=>client,()=>schoolId), subject=await repo.createSubject('Technology');
  const classroom=await repo.createClass({name:'Audit 6A',subjectId:subject.id,schoolYear:2026});
  await admin.from('class_memberships').insert({class_id:classroom.id,student_id:users.student.id,active:true}).throwOnError();
  return {status,admin,browserConfig,users,schoolId,classroom,subject};
 } finally {await client.auth.signOut();}
}

async function cleanupAcceptanceData({ admin, peer, student, teacher, schoolId, classroom, subject, assignmentId }) {
    const activityUnitKey = `assignment:${assignmentId}`;
    if (assignmentId) {
        assert.match(assignmentId, /^[0-9a-f-]{36}$/);
        execFileSync('docker', ['exec', '-i', process.env.SPARKS_TEST_DB_CONTAINER || 'supabase_db_ifofhiypzffruzhiukst', 'psql', '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1'], {
            input: `begin; delete from public.student_activity_state where assignment_id='${assignmentId}';
            delete from public.student_activity_progress where assignment_id='${assignmentId}';
            delete from public.student_unit_progress where assignment_id='${assignmentId}';
            delete from private.student_activity_attempts where assignment_id='${assignmentId}';
            delete from public.class_assignments where id='${assignmentId}';
            delete from private.class_material_versions where vocabulary_id in ('${IDS.vocabulary}','${IDS.activityVocabulary}'); commit;`, stdio: ['pipe', 'ignore', 'pipe'] });
    }
    await admin.from('export_logs').delete().eq('filename', IDS.exportFilename);
    await admin.from('weekly_sparks').delete().eq('id', IDS.spark);
    await admin.from('student_arcade_time_ledger').delete()
        .eq('user_id', student.id).like('event_key', `formative:${activityUnitKey}:%`);
    await admin.from('student_activity_progress').delete()
        .eq('user_id', student.id).eq('unit_key', activityUnitKey);
    await admin.from('vocabularies').delete().in('id', [IDS.vocabulary, IDS.activityVocabulary]).throwOnError();
    await admin.from('teacher_settings').delete().eq('key', IDS.settings);
    await admin.from('teacher_subjects').delete().eq('id', IDS.subject);
    await admin.from('scores').delete().eq('user_id', student.id).eq('game_id', 'snake');
    await admin.from('student_xp_events').delete().eq('user_id', student.id).eq('unit_key', `technology:${IDS.vocabulary}`);
    if (classroom?.id) {
        await admin.from('class_memberships').delete().eq('class_id',classroom.id).throwOnError();
        runLocalAuditSql(`delete from public.class_teachers where class_id='${classroom.id}';`);
        await admin.from('teaching_classes').delete().eq('id',classroom.id).throwOnError();
    }
    if (subject?.id) await admin.from('teacher_subjects').delete().eq('id',subject.id).throwOnError();
    if (schoolId) execFileSync('docker',['exec',process.env.SPARKS_TEST_DB_CONTAINER || 'supabase_db_ifofhiypzffruzhiukst','psql','-U','postgres','-d','postgres','-v','ON_ERROR_STOP=1','-c',
        `delete from private.vocabulary_change_receipts where school_id='${schoolId}'; delete from private.school_admin_events where school_id='${schoolId}'; delete from private.school_invitations where school_id='${schoolId}'; delete from public.school_settings where school_id='${schoolId}'; delete from public.school_member_roles where school_id='${schoolId}'; delete from public.school_memberships where school_id='${schoolId}'; delete from public.school_academic_years where school_id='${schoolId}'; delete from public.schools where id='${schoolId}';`],{stdio:'pipe'});
    for(const user of [peer,student,teacher]) if(user?.id) await admin.auth.admin.deleteUser(user.id);
    schoolContext.clear();
}

test('local Supabase repository, RLS, RPC, and Realtime acceptance', { timeout: 120000 }, async t => {
    const seeded = await seedSchoolAcceptanceData();
    const { admin, browserConfig, users } = seeded;
    const teacherClient = localClient(browserConfig);
    const studentClient = localClient(browserConfig);
    const peerClient = localClient(browserConfig);
    const anonClient = localClient(browserConfig);
    let peer = null;
    let assignmentId = null;

    try {
        const teacher = await signIn(teacherClient, users.teacher.email);
        const student = await signIn(studentClient, users.student.email);
        peer = await createPeerStudent(admin);
        await signIn(peerClient, IDS.peerEmail);
        assert.equal(teacher.id, users.teacher.id);
        assert.equal(student.id, users.student.id);

        await t.test('Uninvited public signup is rejected', async () => {
            const { data, error } = await anonClient.auth.signUp({
                email: IDS.signupEmail,
                password: AUDIT_PASSWORD
            });
            if (data.user?.id) await admin.auth.admin.deleteUser(data.user.id);
            assert.ok(error, 'Expected unauthenticated signup to be rejected.');
        });

        await t.test('Students cannot change grade, section, role, or email', async () => {
            const { error } = await studentClient
                .from('profiles')
                .update({
                    grade_level: 9,
                    section_letter: 'Z',
                    role: 'teacher',
                    email: IDS.signupEmail
                })
                .eq('user_id', student.id);
            assert.ok(error, 'Expected protected profile fields to reject student updates.');

            const { data: profile, error: readError } = await studentClient
                .from('profiles')
                .select('grade_level,section_letter,role,email')
                .eq('user_id', student.id)
                .single();
            if (readError) throw readError;
            assert.equal(profile.role, 'student');
            assert.notEqual(profile.grade_level, 9);
            assert.notEqual(profile.section_letter, 'Z');
            assert.notEqual(profile.email, IDS.signupEmail);
        });

        await t.test('Teacher settings mutation succeeds and Student mutation is denied', async () => {
            await withServiceClient(teacherClient, () => settingsRepository.save(IDS.settings, {
                marker: 'teacher-created', count: 1
            }));
            const created = await withServiceClient(teacherClient, () => settingsRepository.get(IDS.settings));
            assert.equal(created.marker, 'teacher-created');
            assert.equal(created.count, 1);
            assert.equal(created.key, IDS.settings);
            // School settings store one server timestamp for the whole settings
            // record; individual values no longer expose teacher-row timestamps.
            runLocalAuditSql(`do $$ begin
                if not exists(select 1 from public.school_settings where school_id='${seeded.schoolId}'
                    and settings->'${IDS.settings}'->>'marker'='teacher-created'
                    and updated_at >= now()-interval '5 minutes') then
                    raise exception 'School setting value or server timestamp was not persisted';
                end if;
            end $$;`);

            await withServiceClient(teacherClient, () => settingsRepository.save(IDS.settings, {
                marker: 'teacher-updated', count: 2
            }));
            const updated = await withServiceClient(teacherClient, () => settingsRepository.get(IDS.settings));
            assert.equal(updated.marker, 'teacher-updated');
            assert.equal(updated.count, 2);

            await expectRejected(() => withServiceClient(studentClient, () => (
                settingsRepository.save(IDS.settings, { marker: 'student-denied' })
            )));
            const preserved = await withServiceClient(teacherClient, () => settingsRepository.get(IDS.settings));
            assert.equal(preserved.marker, 'teacher-updated');
        });

        await t.test('Teacher subject mutation succeeds and Student create/update/delete are denied', async () => {
            const createdSubjects = await withServiceClient(teacherClient, () => subjectsRepository.saveAll([{
                slug: IDS.subject, name: 'Acceptance Subject', color: '#123456', sortOrder: 987, active: true
            }]));
            IDS.subject = createdSubjects[0].slug;
            let subject = (await withServiceClient(teacherClient, () => subjectsRepository.list()))
                .find(item => item.slug === IDS.subject);
            assert.deepEqual({ name: subject.name, sortOrder: subject.sortOrder, active: subject.active }, {
                name: 'Acceptance Subject', sortOrder: 987, active: true
            });

            await withServiceClient(teacherClient, () => subjectsRepository.saveAll([{
                ...subject, name: 'Acceptance Subject Updated', active: false
            }]));
            subject = (await withServiceClient(teacherClient, () => subjectsRepository.list()))
                .find(item => item.slug === IDS.subject);
            assert.equal(subject.name, 'Acceptance Subject Updated');
            assert.equal(subject.active, false);

            await expectRejected(() => withServiceClient(studentClient, () => subjectsRepository.saveAll([{
                ...subject, name: 'Student Update Denied'
            }])));
            await expectRejected(() => withServiceClient(studentClient, () => subjectsRepository.saveAll([{
                slug: `${IDS.subject}-student`, name: 'Student Create Denied', color: '#654321'
            }])));

            const { data: deleted, error: deleteError } = await studentClient
                .from('teacher_subjects').delete().eq('id', IDS.subject).select('id');
            if (deleteError) assert.match(deleteError.message, /permission|policy|row-level security/i);
            assert.deepEqual(deleted || [], []);
            const stillPresent = (await withServiceClient(teacherClient, () => subjectsRepository.list()))
                .some(item => item.slug === IDS.subject);
            assert.equal(stillPresent, true);
        });

        await t.test('Teacher vocabulary CRUD succeeds and Student mutations are denied', async () => {
            const source = {
                name: 'Acceptance Vocabulary', description: 'Created by local acceptance validation',
                grades: ['6'], subjectSlug: seeded.subject.id, assignedDate: '2026-07-14',
                trimester: '1', month: 'July', week: 2,
                activitySettings: { completionBonus: 25 },
                words: [{ word: 'Repository', definition: 'A domain data access boundary.' }],
                ownerId: teacher.id
            };
            const existing = await withServiceClient(teacherClient, () => vocabularyRepository.get(IDS.vocabulary));
            const saved = await withServiceClient(teacherClient, () => vocabularyRepository.save(IDS.vocabulary, { ...source, contentRevision: existing?.contentRevision ?? 0 }));
            assert.equal(saved.id, IDS.vocabulary);
            let vocabulary = await withServiceClient(teacherClient, () => vocabularyRepository.get(IDS.vocabulary));
            assert.equal(vocabulary.id, IDS.vocabulary);
            assert.equal(vocabulary.name, source.name);
            assert.match(vocabulary.subjectSlug, /^[0-9a-f-]{36}$/);
            assert.equal(vocabulary.createdAt.toDate() instanceof Date, true);
            assert.equal(vocabulary.updatedAt.toDate() instanceof Date, true);
            assert.equal((await withServiceClient(teacherClient, () => vocabularyRepository.list()))
                .some(item => item.id === IDS.vocabulary), true);
            const metadata = (await withServiceClient(teacherClient, () => vocabularyRepository.listMetadata()))
                .find(item => item.id === IDS.vocabulary);
            assert.equal(metadata.wordCount, 1);
            assert.equal(metadata.words, undefined);

            vocabulary = await withServiceClient(teacherClient, () => vocabularyRepository.update(IDS.vocabulary, {
                ...source, contentRevision: vocabulary.contentRevision, name: 'Acceptance Vocabulary Updated', week: 3
            }));
            assert.equal(vocabulary.name, 'Acceptance Vocabulary Updated');
            assert.equal(vocabulary.week, 3);

            const placementResult = await withServiceClient(teacherClient, () => (
                vocabularyRepository.updateVocabularyPlacements([{
                    id: IDS.vocabulary, contentRevision: vocabulary.contentRevision,
                    assignedDate: '2026-07-21',
                    trimester: 'IIT',
                    month: 'July',
                    week: 4
                }])
            ));
            assert.deepEqual(placementResult, { requested: 1, updated: 1 });
            vocabulary = await withServiceClient(teacherClient, () => vocabularyRepository.get(IDS.vocabulary));
            assert.equal(vocabulary.week, 4);

            await expectRejected(() => withServiceClient(studentClient, () => vocabularyRepository.update(IDS.vocabulary, {
                ...source, name: 'Student Update Denied'
            })));
            await expectRejected(() => withServiceClient(studentClient, () => (
                vocabularyRepository.updateVocabularyPlacements([{
                    id: IDS.vocabulary, contentRevision: vocabulary.contentRevision,
                    assignedDate: '2026-08-01',
                    trimester: 'IIT',
                    month: 'August',
                    week: 5
                }])
            )));
            await expectRejected(() => withServiceClient(studentClient, () => vocabularyRepository.remove(IDS.vocabulary)));
            assert.ok(await withServiceClient(teacherClient, () => vocabularyRepository.get(IDS.vocabulary)),
                'RLS must keep the vocabulary row after a Student delete attempt.');
            await expectRejected(() => withServiceClient(studentClient, () => vocabularyRepository.save(
                `${IDS.vocabulary}-student`, source
            )));

            await withServiceClient(teacherClient, () => vocabularyRepository.remove(IDS.vocabulary));
            assert.ok((await withServiceClient(teacherClient, () => vocabularyRepository.get(IDS.vocabulary))).archivedAt, 'Archive preserves the library row.');
        });

        await t.test('Teacher Spark save/update/archive succeeds and Student mutations are denied', async () => {
            const source = {
                sparkType: 'trivia', title: 'Acceptance Spark', sparkText: 'Repository integration test',
                whyItMatters: 'It proves real RLS behavior.', question: 'Did the mutation persist?',
                gradeQuestions: { 6: 'What changed?' }, targetGrades: ['6'],
                sourceTitle: 'Local acceptance', sourceUrl: '', subjectSlug: seeded.subject.id,
                scheduledDate: '', status: 'draft', ownerId: teacher.id
            };
            await withServiceClient(teacherClient, () => sparksRepository.save(IDS.spark, source));
            let spark = (await withServiceClient(teacherClient, () => sparksRepository.list()))
                .find(item => item.id === IDS.spark);
            assert.equal(spark.title, source.title);
            assert.equal(typeof spark.updatedAt.toDate, 'function');

            spark = await withServiceClient(teacherClient, () => sparksRepository.update(IDS.spark, {
                ...source, title: 'Acceptance Spark Updated', status: 'archived'
            }));
            assert.equal(spark.title, 'Acceptance Spark Updated');
            assert.equal(spark.status, 'archived');

            await expectRejected(() => withServiceClient(studentClient, () => sparksRepository.update(IDS.spark, {
                ...source, title: 'Student Update Denied'
            })));
            await expectRejected(() => withServiceClient(studentClient, () => sparksRepository.save(
                `${IDS.spark}-student`, source
            )));
            const preserved = (await withServiceClient(teacherClient, () => sparksRepository.list()))
                .find(item => item.id === IDS.spark);
            assert.equal(preserved.status, 'archived');
        });

        await t.test('Teacher export logging succeeds and Student logging is denied', async () => {
            const row = await withServiceClient(teacherClient, () => teacherExportRepository.logExport({
                teacherId: teacher.id,
                dataTypes: ['studentProgress', 'scores'],
                studentCount: 1,
                format: 'json',
                filename: IDS.exportFilename,
                metadata: { runId: RUN_ID }
            }));
            assert.ok(row.id);
            assert.equal(row.teacher_id, teacher.id);
            assert.deepEqual(row.data_types, ['studentProgress', 'scores']);
            assert.equal(row.filename, IDS.exportFilename);

            await expectRejected(() => withServiceClient(studentClient, () => teacherExportRepository.logExport({
                teacherId: student.id, filename: `${RUN_ID}-student.json`
            })));
        });

        await t.test('Teacher roster summaries paginate and detailed batches remain teacher-only', async () => {
            const { data: page, error: pageError } = await teacherClient.rpc('list_student_progress_summaries_school_v1', { p_school_id:seeded.schoolId,
                p_limit: 1,
                p_offset: 0
            });
            if (pageError) throw pageError;
            assert.equal(page.items.length, 1);
            assert.equal(page.limit, 1);
            assert.equal(Object.hasOwn(page.items[0], 'units'), false);

            const { data: filters, error: filtersError } = await teacherClient.rpc(
                'list_student_roster_filters_school_v1', {p_school_id:seeded.schoolId}
            );
            if (filtersError) throw filtersError;
            assert.ok(filters.grades.includes(6));
            assert.ok(filters.classes.some(item => item.grade === '6' && item.section === 'A'));

            const { data: identityRoster, error: identityRosterError } = await teacherClient.rpc(
                'list_student_identity_roster_school_v1', {p_school_id:seeded.schoolId}
            );
            if (identityRosterError) throw identityRosterError;
            assert.ok(identityRoster.some(item => item.userId === student.id));
            assert.equal(identityRoster.every(item => !Object.hasOwn(item, 'units')), true);

            const { data: wordHuntReviews, error: wordHuntReviewsError } = await teacherClient.rpc(
                'list_word_hunt_reviews_school_v1', {p_school_id:seeded.schoolId}
            );
            if (wordHuntReviewsError) throw wordHuntReviewsError;
            assert.ok(Array.isArray(wordHuntReviews));

            const { data: analytics, error: analyticsError } = await teacherClient.rpc(
                'get_teacher_dashboard_analytics_school_v1', { p_school_id:seeded.schoolId, p_grade: 6 }
            );
            if (analyticsError) throw analyticsError;
            assert.ok(analytics.totalStudents >= 1);
            assert.ok(Array.isArray(analytics.coinDistribution));
            assert.ok(Array.isArray(analytics.recentActivities));

            const { data: details, error: detailsError } = await teacherClient.rpc('get_students_progress_by_ids_school_v1', { p_school_id:seeded.schoolId,
                p_user_ids: [student.id, peer.id]
            });
            if (detailsError) throw detailsError;
            assert.equal(details.length, 1);
            assert.equal(details[0].userId, student.id, 'Unenrolled peer must be omitted from teacher exports');
            assert.equal(details.every(item => item.units && typeof item.units === 'object'), true);

            await expectRejected(() => studentClient.rpc('list_student_progress_summaries_school_v1', { p_school_id:seeded.schoolId,
                p_limit: 10,
                p_offset: 0
            }).throwOnError());
            await expectRejected(() => studentClient.rpc('get_students_progress_by_ids_school_v1', { p_school_id:seeded.schoolId,
                p_user_ids: [peer.id]
            }).throwOnError());
            await expectRejected(() => studentClient.rpc('list_student_roster_filters_school_v1', {p_school_id:seeded.schoolId}).throwOnError());
            await expectRejected(() => studentClient.rpc('list_student_identity_roster_school_v1', {p_school_id:seeded.schoolId}).throwOnError());
            await expectRejected(() => studentClient.rpc('list_word_hunt_reviews_school_v1', {p_school_id:seeded.schoolId}).throwOnError());
            await expectRejected(() => studentClient.rpc('get_teacher_dashboard_analytics_school_v1', { p_school_id:seeded.schoolId,
                p_grade: 6
            }).throwOnError());
        });

        await t.test('Student RPCs enforce authentication, role, ownership, idempotency, and score uniqueness', async () => {
            await withServiceClient(teacherClient, () => vocabularyRepository.save(IDS.activityVocabulary, {
                name: 'Verified Activity Unit', description: 'Acceptance activity verification',
                grades: ['6'], subjectSlug: seeded.subject.id, assignedDate: '2026-07-14',
                trimester: 'IIT', month: 'July', week: 1,
                activitySettings: {
                    requiredActivities: ['flashcards', 'matching'],
                    progressReward: 1,
                    completionBonus: 25
                },
                words: [
                    { word: 'Data', definition: 'Facts used for analysis.' },
                    { word: 'Chart', definition: 'A visual display of data.' },
                    { word: 'Cell', definition: 'A spreadsheet box.' },
                    { word: 'Formula', definition: 'A spreadsheet calculation.' }
                ],
                ownerId: teacher.id
            }));
            const [assignment] = await createClassroomRepository(() => teacherClient).publishMaterial({ classIds: [seeded.classroom.id], kind: 'vocabulary', expectedRevision: 1, materialId: IDS.activityVocabulary, releaseAt: '2026-01-01T00:00:00Z', publicationKey: crypto.randomUUID() });
            assignmentId = assignment.id;
            const activityUnitKey = `assignment:${assignment.id}`;
            const initial = await withServiceClient(studentClient, () => supabaseService.ensureOwnStudentProgress({
                firstName: 'Audit', lastName: 'Student', email: users.student.email, grade: '6', group: 'A'
            }));
            assert.equal(initial.userId, student.id);

            await withServiceClient(studentClient, () => supabaseService.getOwnArcadeTime());
            const { error: resetArcadeError } = await admin.from('student_arcade_time')
                .update({ available_seconds: 0 })
                .eq('user_id', student.id);
            if (resetArcadeError) throw resetArcadeError;
            const { error: resetLedgerError } = await admin.from('student_arcade_time_ledger')
                .delete()
                .eq('user_id', student.id)
                .like('event_key', `formative:${activityUnitKey}:%`);
            if (resetLedgerError) throw resetLedgerError;

            const welcome = await withServiceClient(studentClient, () => supabaseService.claimStudentWelcomeBonus({
                clientId: `${RUN_ID}-welcome`
            }));
            const welcomeRetry = await withServiceClient(studentClient, () => supabaseService.claimStudentWelcomeBonus({
                clientId: `${RUN_ID}-welcome`
            }));
            assert.equal(welcomeRetry.coinData.balance, welcome.coinData.balance);
            const coins = coinActionFixture(runLocalAuditSql);
            const welcomeRecords = coins.compact
                ? 'private.coin_welcome_recipients where user_id='
                : "public.student_coin_ledger where source='welcome' and user_id=";
            assert.match(runLocalAuditSql(`select count(*) from ${welcomeRecords}'${student.id}'`), /^\s*1\s*$/m);

            await expectRejected(() => withServiceClient(studentClient, () => (
                supabaseService.startStudentActivityAttempt({
                    unitKey: activityUnitKey,
                    vocabularyId: IDS.activityVocabulary,
                    activityType: 'matching'
                })
            )), /flashcards/i);

            const attempt = await withServiceClient(studentClient, () => (
                supabaseService.startStudentActivityAttempt({
                    unitKey: activityUnitKey,
                    vocabularyId: IDS.activityVocabulary,
                    activityType: 'flashcards'
                })
            ));
            const activityPayload = {
                unitKey: activityUnitKey,
                unitContext: { unitId: 'forged-unit', unitName: 'Forged', subjectSlug: 'science', grade: '9' },
                activityType: 'flashcards', score: 100, isComplete: true,
                details: { evidence: { masteredCount: 4, correctCount: 4, totalCount: 4 } },
                activitySettings: { progressReward: 1000, completionBonus: 10000 },
                clientId: `${RUN_ID}-activity`, isRequired: false, attemptId: attempt.attemptId
            };
            await expectRejected(() => withServiceClient(studentClient, () => (
                supabaseService.submitStudentActivityProgress(activityPayload)
            )), /quickly/i);
            await waitForMinimumActivityDuration(attempt);
            const activity = await withServiceClient(studentClient, () => (
                supabaseService.submitStudentActivityProgress(activityPayload)
            ));
            assert.equal(activity.activity.unitKey, activityUnitKey);
            assert.equal(activity.activity.activityType, 'flashcards');
            assert.equal(activity.activity.score, 100);
            assert.equal(activity.activity.isComplete, true);
            assert.equal(activity.activity.verified, true);
            const activityRetry = await withServiceClient(studentClient, () => (
                supabaseService.submitStudentActivityProgress(activityPayload)
            ));
            assert.deepEqual(activityRetry, activity);

            const afterFlashcards = await withServiceClient(studentClient, () => (
                supabaseService.getOwnArcadeTime()
            ));
            assert.equal(afterFlashcards.availableSeconds, 0,
                'Flashcards study must not grant formative Arcade time.');

            const matchingAttempt = await withServiceClient(studentClient, () => (
                supabaseService.startStudentActivityAttempt({
                    unitKey: activityUnitKey,
                    vocabularyId: IDS.activityVocabulary,
                    activityType: 'matching'
                })
            ));
            await waitForMinimumActivityDuration(matchingAttempt);
            const matchingPayload = {
                unitKey: activityUnitKey,
                activityType: 'matching',
                score: 100,
                isComplete: true,
                details: {
                    evidence: {
                        correctCount: 20,
                        totalCount: 20,
                        attemptedCount: 20,
                        completedRounds: 4,
                        targetRounds: 4
                    }
                },
                metrics: { correctActions: 20, attemptedActions: 20 },
                clientId: `${RUN_ID}-matching`,
                attemptId: matchingAttempt.attemptId
            };
            const matching = await withServiceClient(studentClient, () => (
                supabaseService.submitStudentActivityProgress(matchingPayload)
            ));
            assert.equal(matching.activity.isComplete, true);
            assert.equal(matching.activity.verified, true);

            const afterMatching = await withServiceClient(studentClient, () => (
                supabaseService.getOwnArcadeTime()
            ));
            assert.equal(afterMatching.availableSeconds, 600,
                'A first verified formative completion must refresh Arcade time to ten minutes.');

            const matchingEventKey = `formative:${activityUnitKey}:matching`;
            const { data: matchingLedger, error: matchingLedgerError } = await admin
                .from('student_arcade_time_ledger')
                .select('event_key,seconds_delta,balance_after')
                .eq('user_id', student.id)
                .eq('event_key', matchingEventKey);
            if (matchingLedgerError) throw matchingLedgerError;
            assert.deepEqual(matchingLedger, [{
                event_key: matchingEventKey,
                seconds_delta: 600,
                balance_after: 600
            }]);

            const matchingRetry = await withServiceClient(studentClient, () => (
                supabaseService.submitStudentActivityProgress(matchingPayload)
            ));
            assert.deepEqual(matchingRetry, matching);
            const { count: matchingLedgerCount, error: matchingLedgerCountError } = await admin
                .from('student_arcade_time_ledger')
                .select('id', { count: 'exact', head: true })
                .eq('user_id', student.id)
                .eq('event_key', matchingEventKey);
            if (matchingLedgerCountError) throw matchingLedgerCountError;
            assert.equal(matchingLedgerCount, 1,
                'Retrying the same completion must not duplicate Arcade time.');

            const draft = await withServiceClient(studentClient, () =>
                supabaseService.readStudentUnitDraft({ unitKey: activityUnitKey }));
            const edit = { unitKey: activityUnitKey, expectedRevision: draft.revision,
                editId: crypto.randomUUID(), workPatch: { ...draft.work, acceptanceNote: 'persisted' } };
            const synced = await withServiceClient(studentClient, () => supabaseService.saveStudentUnitDraft(edit));
            assert.equal(synced.work.acceptanceNote, 'persisted');
            assert.equal(synced.work.scores, undefined);

            await expectRejected(() => withServiceClient(studentClient, () =>
                supabaseService.saveStudentUnitDraft(edit, { ownerUserId: peer.id })), /owner does not match/i);

            const firstScore = await withServiceClient(studentClient, () => supabaseService.submitStudentGameScore({
                gameId: 'snake', score: 123, metadata: { runId: RUN_ID }
            }));
            const lowerRetry = await withServiceClient(studentClient, () => supabaseService.submitStudentGameScore({
                gameId: 'snake', score: 100, metadata: { runId: RUN_ID, retry: true }
            }));
            assert.equal(firstScore.id, `${student.id}-snake`);
            assert.equal(lowerRetry.score, 123);
            const improved = await withServiceClient(studentClient, () => supabaseService.submitStudentGameScore({
                gameId: 'snake', score: 150, metadata: { runId: RUN_ID, improved: true }
            }));
            assert.equal(improved.score, 150);
            const scores = await withServiceClient(studentClient, () => leaderboardRepository.listForUser(student.id));
            assert.equal(scores.filter(score => score.gameId === 'snake').length, 1);

            await expectRejected(() => withServiceClient(teacherClient, () => supabaseService.giftStudentCoins({
                studentId: student.id, amount: 7, message: 'Acceptance gift'
            })), /permission/i);
            const accepted = await withServiceClient(studentClient, () => supabaseService.acceptStudentGiftCoins({
                clientId: `${RUN_ID}-accept-gift`
            }));
            assert.equal(accepted.coinData.giftCoins, 0);

            await expectRejected(() => withServiceClient(anonClient, () => supabaseService.ensureOwnStudentProgress({})));
            await expectRejected(() => withServiceClient(anonClient, () => supabaseService.submitStudentGameScore({
                gameId: 'snake', score: 1
            })));
            await expectRejected(() => withServiceClient(studentClient, () => supabaseService.giftStudentCoins({
                studentId: peer.id, amount: 1
            })), /permission/i);
            await expectRejected(() => withServiceClient(teacherClient, () => supabaseService.submitStudentGameScore({
                gameId: 'snake', score: 1
            })), /student/i);
            await expectRejected(() => withServiceClient(teacherClient, () => supabaseService.syncStudentUnitWork({
                unitKey: activityUnitKey, unitContext: {}, workPatch: { denied: true }
            })), /student|unavailable|not accepting work/i);
            await expectRejected(() => withServiceClient(teacherClient, () => supabaseService.giftStudentCoins({
                studentId: crypto.randomUUID(), amount: 1
            })), /permission/i);

            const crossStudentReadError = await expectRejected(
                () => withServiceClient(studentClient, () => studentProgressRepository.get(peer.id)),
                /school-scoped report/i
            );
            assert.equal(crossStudentReadError.code, '42501');
            const { error: studentCrossWriteError } = await studentClient.from('student_progress_summary')
                .update({ total_xp: 999999 }).eq('user_id', peer.id);
            assert.ok(studentCrossWriteError, 'A Student direct cross-user progress write must be rejected.');
            const { error: teacherDirectWriteError } = await teacherClient.from('student_progress_summary')
                .update({ total_xp: 999999 }).eq('user_id', student.id);
            assert.ok(teacherDirectWriteError, 'A Teacher direct progress write must use the domain RPC instead.');
        });

        await t.test('Realtime delivery, unsubscribe, resubscribe, and repeated application initialization are exact', async () => {
            const { data: original, error: originalError } = await admin.from('student_progress_summary')
                .select('version,total_xp').eq('user_id', student.id).single();
            if (originalError) throw originalError;
            const markerCounts = new Map();
            let lastMarker = 0;
            const recordMarker = progress => {
                const marker = Number(progress.version || 0);
                lastMarker = marker;
                markerCounts.set(marker, (markerCounts.get(marker) || 0) + 1);
            };
            let nextMarker = Number(original.version || 0);
            let nextXp = original.total_xp;
            const updateMarker = async ({ visible = true } = {}) => {
                nextMarker += 1;
                const marker = nextMarker;
                const { error } = await admin.from('student_progress_summary').update(
                    visible ? { version: marker, total_xp: ++nextXp } : { version: marker })
                    .eq('user_id', student.id);
                if (error) throw error;
                return marker;
            };
            const warmRealtimeStream = async label => {
                for (let attempt = 1; attempt <= 6; attempt += 1) {
                    const marker = await updateMarker();
                    try {
                        await waitFor(() => lastMarker === marker, 'Realtime stream did not warm up.', 1500);
                        markerCounts.clear();
                        lastMarker = 0;
                        return;
                    } catch {
                        // A freshly started Realtime service can join the WebSocket
                        // before its logical-replication stream is ready. Retry with
                        // a new marker, then measure exact delivery only after it is.
                    }
                }
                throw new Error('Realtime stream did not become ready.');
            };

            try {
                await withServiceClient(studentClient, async () => {
                    const unsubscribe = studentProgressRepository.subscribe(student.id, progress => {
                        recordMarker(progress);
                    });
                    await waitFor(() => channelJoined(studentClient), 'Realtime channel did not join.');
                    await warmRealtimeStream('initial');
                    const quietMarker = await updateMarker({ visible: false });
                    const deliveryMarker = await updateMarker();
                    await waitFor(() => lastMarker === deliveryMarker, 'Initial Realtime update was not delivered.');
                    await new Promise(resolve => setTimeout(resolve, 150));
                    assert.equal(markerCounts.get(deliveryMarker), 1);
                    assert.equal(markerCounts.has(quietMarker), false, 'A version-only save should stay quiet.');

                    await unsubscribe();
                    await waitFor(() => studentClient.getChannels().length === 0, 'Realtime channel was not removed.');
                    const unsubscribedMarker = await updateMarker();
                    await new Promise(resolve => setTimeout(resolve, 500));
                    assert.equal(markerCounts.get(unsubscribedMarker) || 0, 0,
                        'No callback may arrive after unsubscribe.');

                    const unsubscribeAgain = studentProgressRepository.subscribe(student.id, progress => {
                        recordMarker(progress);
                    });
                    await waitFor(() => channelJoined(studentClient), 'Resubscribed Realtime channel did not join.');
                    await warmRealtimeStream('resubscribe');
                    const resubscribeMarker = await updateMarker();
                    await waitFor(() => lastMarker === resubscribeMarker, 'Resubscribed update was not delivered.');
                    await new Promise(resolve => setTimeout(resolve, 150));
                    assert.equal(markerCounts.get(resubscribeMarker), 1);
                    await unsubscribeAgain();
                    await waitFor(() => studentClient.getChannels().length === 0, 'Resubscribed channel was not removed.');
                });

                const originalGlobals = {
                    window: globalThis.window,
                    document: globalThis.document,
                    navigator: globalThis.navigator,
                    sessionStorage: globalThis.sessionStorage
                };
                const applicationDeliveries = new Map();
                const previousStorageOwner = getActiveStudentStorageOwner();
                try {
                    const storage = new Map();
                    globalThis.sessionStorage = {
                        getItem: key => storage.get(key) || null,
                        setItem: (key, value) => storage.set(key, String(value))
                    };
                    globalThis.window = {
                        addEventListener() {}, removeEventListener() {},
                        setInterval: () => 1, clearInterval() {},
                        setTimeout, clearTimeout
                    };
                    globalThis.document = {
                        visibilityState: 'visible', addEventListener() {}, removeEventListener() {},
                        getElementById: () => ({ appendChild() {} }), querySelectorAll: () => []
                    };
                    Object.defineProperty(globalThis, 'navigator', {
                        configurable: true, value: { onLine: false }
                    });
                    const { StudentProgress } = await import('../js/student/studentProgress.js');
                    const progress = new StudentProgress({
                        authDisabled: false,
                        currentUser: { uid: student.id },
                        logStudentDomUpdate() {}
                    });
                    progress.cloud.applyRemoteCoinProgress = snapshot => {
                        const marker = Number(snapshot?.version || 0);
                        // The socket can deliver this marker before the HTTP update returns.
                        applicationDeliveries.set(marker, (applicationDeliveries.get(marker) || 0) + 1);
                    };
                    setActiveStudentStorageOwner(student.id);

                    await withServiceClient(studentClient, async () => {
                        progress.startCoinSync();
                        await waitFor(() => channelJoined(studentClient), 'Application Realtime channel did not join.');
                        progress.startCoinSync();
                        await waitFor(() => channelJoined(studentClient), 'Repeated initialization did not settle to one channel.');
                        assert.equal(studentClient.getChannels().length, 1);
                        for (let attempt = 1; attempt <= 6; attempt += 1) {
                            const marker = await updateMarker();
                            try {
                                await waitFor(() => applicationDeliveries.has(marker),
                                    'Application Realtime stream did not warm up.', 1500);
                                break;
                            } catch {
                                if (attempt === 6) throw new Error('Application Realtime stream did not become ready.');
                            }
                        }
                        const repeatedInitMarker = await updateMarker();
                        await waitFor(() => applicationDeliveries.has(repeatedInitMarker), 'Repeated initialization update was not delivered.');
                        await new Promise(resolve => setTimeout(resolve, 150));
                        assert.equal(applicationDeliveries.get(repeatedInitMarker), 1);
                        progress.stopCoinSync();
                        await waitFor(() => studentClient.getChannels().length === 0, 'Application teardown did not remove channels.');
                    });
                } finally {
                    setActiveStudentStorageOwner(previousStorageOwner);
                    globalThis.window = originalGlobals.window;
                    globalThis.document = originalGlobals.document;
                    globalThis.sessionStorage = originalGlobals.sessionStorage;
                    Object.defineProperty(globalThis, 'navigator', {
                        configurable: true, value: originalGlobals.navigator
                    });
                }
            } finally {
                await studentClient.removeAllChannels();
                await admin.from('student_progress_summary').update({ version: original.version, total_xp: original.total_xp }).eq('user_id', student.id);
            }
        });
    } finally {
        await cleanupAcceptanceData({ admin, peer, student: users.student, teacher:users.teacher, schoolId:seeded.schoolId, classroom:seeded.classroom, subject:seeded.subject, assignmentId });
        const acceptanceClients = [teacherClient, studentClient, peerClient, anonClient];
        for (const client of acceptanceClients) {
            await client.removeAllChannels();
            assert.equal(client.getChannels().length, 0,
                'Expected acceptance cleanup to remove every Realtime channel.');
        }
        for (const client of acceptanceClients) {
            await client.auth.signOut({ scope: 'local' });
        }
        // Release the shared query cache timers created by application initialization.
        serverStateQuery.clear();
        supabaseService.client = null;
        supabaseService.currentUser = null;
        supabaseService.currentSession = null;
    }
});
