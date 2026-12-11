import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const zero = '00000000-0000-0000-0000-000000000000';
export const OWNED_RPC_SCHEMA = 'sparks';
export const OWNED_RPC_PROBES = Object.freeze({
    v2_save_class_response: Object.freeze({ p_expected_user_id: zero, p_assignment_id: zero, p_response: '', p_expected_revision: 0 }),
    v2_check_class_spark: Object.freeze({ p_expected_user_id: zero, p_assignment_id: zero, p_answers: {}, p_expected_revision: 0 }),
    v2_read_unit_draft: Object.freeze({ p_expected_user_id: zero, p_unit_key: 'readiness-probe' }),
    v2_save_unit_draft: Object.freeze({ p_expected_user_id: zero, p_unit_key: 'readiness-probe', p_expected_revision: 0, p_edit_id: zero, p_work: { states: {} } }),
    v2_resolve_unit_draft: Object.freeze({ p_expected_user_id: zero, p_unit_key: 'readiness-probe', p_expected_revision: 0, p_edit_id: zero, p_choice: 'server' }),
    v2_start_activity_attempt: Object.freeze({ p_expected_user_id: zero, p_unit_key: 'readiness-probe', p_vocabulary_id: 'readiness-probe', p_activity_type: 'flashcards' }),
    v2_submit_arcade_score: Object.freeze({ p_expected_user_id: zero, p_game_id: 'readiness-probe', p_score: 0, p_metadata: {} }),
    v2_start_arcade_minute: Object.freeze({ p_expected_user_id: zero, p_event_id: 'readiness-probe', p_game_id: 'readiness-probe', p_client_id: 'readiness-probe' }),
    v2_recover_arcade_minute: Object.freeze({ p_expected_user_id: zero, p_event_id: 'readiness-probe', p_game_id: 'readiness-probe', p_client_id: 'readiness-probe' }),
    v2_list_student_identity_roster_by_ids: Object.freeze({ p_expected_user_id: zero, p_school_id: zero, p_user_ids: [] }),
    v2_set_school_setting: Object.freeze({ p_expected_user_id: zero, p_school_id: zero, p_key: 'readiness-probe', p_value: {} }),
    v2_set_school_year: Object.freeze({ p_expected_user_id: zero, p_school_id: zero, p_year: 2026, p_label: 'readiness-probe', p_archived: false }),
    v2_teacher_set_assignment_grading: Object.freeze({ p_expected_user_id: zero, p_school_id: zero, p_assignment_id: zero, p_config: {}, p_expected_revision: 0 }),
    v2_teacher_publish_vocabulary_grades: Object.freeze({ p_expected_user_id: zero, p_school_id: zero, p_assignment_id: zero, p_expected_revision: 0 }),
    v2_teacher_class_progress: Object.freeze({ p_school_id: zero, p_class_id: zero, p_from: '2000-01-01', p_to: '2000-01-01', p_activity_type: 'flashcards' }),
    v2_teacher_class_gradebook: Object.freeze({ p_school_id: zero, p_class_id: zero, p_from: '2000-01-01', p_to: '2000-01-01' }),
    v2_my_class_vocabulary_grades: Object.freeze({ p_school_id: zero, p_class_id: zero }),
    v2_save_material: Object.freeze({ p_school_id: zero, p_slug: 'readiness-probe', p_kind: 1, p_title: 'probe', p_content: {} }),
    v2_vocabulary_publication_state: Object.freeze({ p_school_id: zero, p_material_id: 'readiness-probe' }),
    v2_preview_vocabulary_change: Object.freeze({ p_school_id: zero, p_material_id: 'readiness-probe', p_request: {} }),
    v2_apply_vocabulary_change: Object.freeze({ p_school_id: zero, p_material_id: 'readiness-probe', p_request: {}, p_preview_token: 'probe', p_request_key: zero }),
    v2_publish_class_material: Object.freeze({ p_class_ids: [zero], p_kind: 'vocabulary', p_material_id: 'probe', p_release_at: '2000-01-01T00:00:00Z', p_publication_key: zero, p_expected_revision: 0, p_due_at: null, p_close_at: null }),
    v2_audit_vocabulary_publications: Object.freeze({ p_school_id: zero }),
    v2_my_school_access: Object.freeze({})
});

function isAnonymousBrowserKey(key) {
    if (/^sb_publishable_[A-Za-z0-9_-]+$/.test(key)) return true;
    if (!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(key)) return false;
    try {
        const [header, payload] = key.split('.').slice(0, 2)
            .map(part => JSON.parse(Buffer.from(part, 'base64url').toString('utf8')));
        return header && typeof header.alg === 'string' && header.alg.length > 0 && header.alg !== 'none'
            && payload?.role === 'anon';
    } catch { return false; }
}

function projectUrl(value) {
    try {
        const url = new URL(value);
        const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
        if (url.username || url.password || url.search || url.hash || url.pathname !== '/'
            || url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) throw new Error();
        return url;
    } catch { throw new Error('RPC readiness requires an HTTPS project URL or a loopback HTTP URL, without credentials, query or path.'); }
}

// This is a deployment compatibility check, not an authenticated acceptance test.
// Valid dummy arguments resolve each Sparks v2 endpoint over the sparks schema.
// An anonymous 42501 denial proves the sparks schema is exposed and anon cannot enter it.
export async function verifyOwnedRpcReadiness({ url, key, fetch: request = globalThis.fetch, timeoutMs = 5000 } = {}) {
    const browserKey = typeof key === 'string' ? key.trim() : '';
    if (!isAnonymousBrowserKey(browserKey)) {
        throw new Error('RPC readiness requires a publishable key or a legacy anon key. Secret, service-role and signed-in user keys are not allowed.');
    }
    const base = projectUrl(url);
    const timeout = Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.min(timeoutMs, 10000) : 5000;
    const verified = [];
    for (const [name, args] of Object.entries(OWNED_RPC_PROBES)) {
        const controller = new AbortController();
        let timer;
        try {
            const deadline = new Promise((_, reject) => {
                timer = setTimeout(() => { controller.abort(); reject(new Error('RPC readiness timeout')); }, timeout);
            });
            await Promise.race([deadline, (async () => {
                const response = await request(new URL(`/rest/v1/rpc/${name}`, base), {
                    method: 'POST', redirect: 'error', signal: controller.signal,
                    headers: {
                        apikey: browserKey,
                        'Content-Type': 'application/json',
                        'Accept-Profile': OWNED_RPC_SCHEMA,
                        'Content-Profile': OWNED_RPC_SCHEMA
                    },
                    body: JSON.stringify(args)
                });
                const result = await response.json();
                const expectedMessages = new Set([
                    `permission denied for function ${name}`,
                    `permission denied for schema ${OWNED_RPC_SCHEMA}`
                ]);
                if (![401, 403].includes(response.status) || result?.code !== '42501'
                    || !expectedMessages.has(result.message)) throw new Error();
            })()]);
            verified.push(name);
        } catch {
            // Never echo an untrusted response, request URL, key, or fetch error.
            throw new Error(`Required RPC ${name} did not return its anonymous execution denial. Apply the required database migrations and refresh the API schema cache before publishing.`);
        } finally { clearTimeout(timer); }
    }
    return { verified };
}

export async function runReadinessCli(env = process.env, output = console) {
    try {
        const { verified } = await verifyOwnedRpcReadiness({ url: env.SUPABASE_URL, key: env.SUPABASE_PUBLISHABLE_KEY });
        output.log(`Verified anonymous execution denial for ${verified.length} required Sparks v2 RPCs.`);
        return 0;
    } catch (error) {
        output.error(error.message);
        return 1;
    }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    process.exitCode = await runReadinessCli();
}
