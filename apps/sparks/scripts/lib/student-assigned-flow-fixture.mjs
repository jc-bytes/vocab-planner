import {createHash} from 'node:crypto';
import {canonical} from '../../js/learningResults/contract.js';
import { seedReturningStudentGuidePreferences } from './student-guide-fixture.mjs';

export const studentFlowIds = { user: '11111111-1111-4111-8111-111111111111', school: '22222222-2222-4222-8222-222222222222',
    class: '33333333-3333-4333-8333-333333333333', assignment: '44444444-4444-4444-8444-444444444444', vocabulary: '55555555-5555-4555-8555-555555555555' };

// Only the network boundary is synthetic. The real HTML, auth, manager and activity modules run unchanged.
export async function installStudentAssignedFlowFixture(page, { startEnrolled = true, completeRequiredActivities = false, publishedLearning = false, startSignedIn = true, studentId = studentFlowIds.user } = {}) {
    const ids = { ...studentFlowIds, user: studentId }, calls = [], errors = [];
    await seedReturningStudentGuidePreferences(page, ids.user);
    const user = { id: ids.user, aud: 'authenticated', role: 'authenticated', email: 'student@fixture.invalid', app_metadata: {}, user_metadata: {} };
    const words = ['Source', 'Hoax', 'Evidence', 'Verify', 'Claim', 'Author', 'Fact', 'Opinion', 'Reliable', 'Bias'].map(word => ({ word, definition: `Meaning of ${word.toLowerCase()}`, emoji: '📘' }));
    const detail = { id: ids.assignment, kind: 'vocabulary', school_id: ids.school, class_id: ids.class, materialId: ids.vocabulary,
        release_at: '2026-10-01T12:00:00Z', vocabularyPlacement: { trimester: 'IIIT', month: 'october', assignedDate: '2026-10-01' }, title: 'G9 T3 W05 - Hoaxes and Fakes', className: 'Technology 9A',
        content: { words, activitySettings: { requiredActivities: ['flashcards', 'matching', 'fill-in-blank'] } } };
    const assignment = { id: ids.assignment, class_id: ids.class, kind: 'vocabulary', title: detail.title, release_at: '2026-10-01T12:00:00Z', due_at: null, close_at: null };
    const progress = { user_id: ids.user, coins: 0, coinData: { balance: 0, giftCoins: 0, totalEarned: 0, totalSpent: 0, totalGifted: 0 }, coinHistory: [],
        studentProfile: { firstName: 'Fixture', lastName: 'Student', grade: '9', group: 'A' },
        units: { [`assignment:${ids.assignment}`]: { scores: Object.fromEntries(
            (completeRequiredActivities ? ['flashcards', 'matching', 'fill-in-blank'] : ['flashcards'])
                .map(type => [type, { score: 100, isComplete: true, verified: true }])), states: {}, images: {}, wordHunt: {} } } };
    const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
    const expires_at = Math.floor(Date.now() / 1000) + 3600;
    const session = {
        access_token: `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({ sub: ids.user, aud: 'authenticated', role: 'authenticated', exp: expires_at })}.fixture`,
        refresh_token: 'fixture', token_type: 'bearer', expires_in: 3600, expires_at, user
    };
    await page.addInitScript(({ session, startSignedIn }) => {
        window.SUPABASE_CONFIG = { url: 'https://fixture.supabase.co', publishableKey: 'sb_publishable_fixture' };
        if (startSignedIn) localStorage.setItem('sparks-fixture-supabase-co-student-auth-token', JSON.stringify(session));
    }, { session, startSignedIn });
    page.on('pageerror', error => errors.push(error.message));
    let releaseRead, holdRead = false, enrolled = startEnrolled;
    await page.route('https://fixture.supabase.co/**', async route => {
        const request = route.request(), url = new URL(request.url()), name = url.pathname.split('/').at(-1), args = request.postDataJSON?.() || {};
        calls.push({ path: url.pathname, name, args, method: request.method() });
        let data = null;
        if (url.pathname.startsWith('/auth/v1/')) data = name === 'user' ? user : name === 'token' ? session : { user };
        else if (name === 'profiles' || name === 'v_profiles') data = { user_id: ids.user, role: 'student', first_name: 'Fixture', last_name: 'Student', email: user.email, must_change_password: false };
        else if (name === 'class_assignments' || name === 'v_class_assignments') data = Number(url.searchParams.get('offset')) > 0 ? [] : [assignment];
        else if (name === 'my_school_access_v1' || name === 'v2_my_school_access') data = { platformAdmin: false, schools: [{ id: ids.school, name: 'Fixture school', timezone: 'America/Panama', active: true, roles: ['student'], grade: '9', section: 'A' }] };
        else if (name === 'my_teaching_classes_v1' || name === 'v2_my_teaching_classes') data = enrolled ? [{ id: ids.class, schoolId: ids.school, name: '9A', subjectName: 'Technology', schoolYear: 2026 }] : [];
        else if (name === 'my_class_invitations_v1' || name === 'v2_my_class_invitations') data = enrolled ? [] : [{ id: '77777777-7777-4777-8777-777777777777', schoolId: ids.school,
            subjectName: 'Technology', className: '9A', teacherName: 'Fixture teacher', schoolYear: 2026 }];
        else if (name === 'accept_class_invitation_v1' || name === 'v2_accept_class_invitation') { enrolled = true; data = { classId: ids.class }; }
        else if (name === 'read_class_assignment_v1' || name === 'v2_read_class_assignment') { if (holdRead) await new Promise(resolve => { releaseRead = resolve; }); data = detail; }
        else if (name === 'get_own_student_progress_v2' || name === 'get_own_student_progress_summary_v2' || name === 'v2_get_own_student_progress' || name === 'v2_get_own_summary' || name === 'v2_get_own_progress' || name === 'v2_get_own_progress_summary') data = progress;
        else if (name === 'my_class_vocabulary_grades_v1' || name === 'v2_my_class_vocabulary_grades') data = { grades: [] };
        else if (name === 'get_own_arcade_time_v1' || name === 'v2_get_own_arcade_time') data = { seconds: 0, balance: 0 };
        else if (name === 'start_versioned_activity_progress_owned_v1' || name === 'v2_start_activity_attempt' || name === 'v2_start_activity_session') data = {
            attemptId: '66666666-6666-4666-8666-666666666666', minimumSeconds: 0, progressProtocol: 1, progressRevision: 0
        };
        else if (name === 'start_student_activity_attempt_owned_v1') data = { attemptId: '66666666-6666-4666-8666-666666666666', minimumSeconds: 0 };
        else if (name === 'v2_read_unit_draft') data = { status: 'ready', revision: 0, work: { states: {}, wordHunt: {} } };
        else if (/invitations/.test(name)) data = [];
        else if (name === 'get_school_settings_v1' || name === 'v2_get_school_settings') data = { schoolCalendar: { schoolYear: 2026 } };
        else if (name === 'vocabularies' || name === 'v_vocabularies' || name === 'subjects' || name === 'v_subjects' || name === 'teacher_subjects' || name === 'v_teacher_subjects' || name === 'weekly_sparks' || name === 'v_weekly_sparks' || name === 'class_assignment_responses' || name === 'v_class_assignment_responses') data = [];
        else if (/get_|load_|list_/.test(name)) data = null;
        else if (/submit_|claim_|report_|spend_|start_/.test(name)) data = {};
        const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,POST,PATCH,OPTIONS',
            'access-control-expose-headers': 'content-range', 'content-type': 'application/json', 'content-range': data?.length ? `0-${data.length - 1}/${data.length}` : '0-0/0' };
        if (publishedLearning && (name === 'get_student_learning_result_owned_v1' || name === 'v2_learning_get_student_result')) {
            await route.fulfill({status:200,headers,body:JSON.stringify({status:'ok',attempts:[],nextAfterId:null})});return;
        }
        if (publishedLearning && (name === 'prepare_student_learning_task_owned_v1' || name === 'v2_learning_prepare')) {
            const task={id:'88888888-8888-4888-8888-888888888888',contractVersion:'learning-results-v1',activity:'matching',sharedTargetMilliseconds:60000,appearances:5,words:words.map((word,index)=>({...word,id:`word-${index}`}))};
            const content={task,source:detail.content,contextKey:`assignment:${ids.assignment}`,target:80,startContext:{},writing:null};
            const preparationId='99999999-9999-4999-8999-999999999999';
            await route.fulfill({status:200,headers,body:JSON.stringify({preparationId,ownerUserId:ids.user,task,content,manifestHash:createHash('sha256').update(canonical(content)).digest('hex'),passingTarget:80,startContext:{}})});return;
        }
        if (publishedLearning && /(?:claim_student_learning_attempt|save_student_learning_checkpoint|submit_student_learning_result)_owned_v1|^v2_learning_(?:claim|checkpoint|submit)$/.test(name)) {
            await route.fulfill({status:503,headers,body:JSON.stringify({code:'FIXTURE_OFFLINE_DELIVERY',message:'This launch fixture leaves evidence pending; SQL delivery is verified separately.'})});return;
        }
        if (name === 'get_student_learning_result_owned_v1' || name === 'prepare_student_learning_task_owned_v1' || name === 'v2_learning_get_student_result' || name === 'v2_learning_prepare') {
            await route.fulfill({ status: 404, headers, body: JSON.stringify({ code: 'PGRST202', message: 'Learning results are not installed in this legacy-flow fixture.' }) });
            return;
        }
        await route.fulfill({ status: 200, headers, body: JSON.stringify(data) });
    });
    return { ids, calls, errors, detail, progress, holdReads() { holdRead = true; }, releaseRead() { holdRead = false; releaseRead?.(); }, hasPendingRead: () => Boolean(releaseRead) };
}
