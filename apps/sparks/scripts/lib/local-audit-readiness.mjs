// Probe only local services, before creating or updating any audit fixture.
// Auth health alone does not prove that PostgREST can query the database.
export async function assertLocalAuditReady(status, timeoutMs = 5000) {
    const base = new URL(status.API_URL);
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname) || base.username || base.password) {
        throw new Error('Audit readiness requires a local Supabase URL.');
    }
    const checks = [
        { label: 'Auth', path: '/auth/v1/health', method: 'GET', headers: {} },
        { label: 'database', path: '/rest/v1/teacher_allowlist?select=email&limit=1', method: 'HEAD',
            headers: { apikey: status.SERVICE_ROLE_KEY, authorization: `Bearer ${status.SERVICE_ROLE_KEY}` } }
    ];
    for (const check of checks) {
        let response;
        try {
            response = await fetch(new URL(check.path, base), {
                method: check.method, headers: check.headers, signal: AbortSignal.timeout(timeoutMs)
            });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
        } catch {
            // Do not attach fetch errors: they may retain server credentials.
            throw new Error(`Local Supabase ${check.label} is not ready. Check local service health before running audit fixtures.`);
        } finally { await response?.body?.cancel().catch(() => {}); }
    }
}
