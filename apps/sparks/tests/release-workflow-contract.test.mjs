import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GATED_TESTS, reachableScripts } from '../scripts/lib/testInventory.mjs';

const scripts = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')).scripts;
const workflow = await readFile(new URL('../../../.github/workflows/static.yml', import.meta.url), 'utf8');
const promotion = await readFile(new URL('../../../.github/workflows/promote-sparks-release.yml', import.meta.url), 'utf8');
const [validation, deployment] = workflow.split('\n  deploy:\n');

test('actual CI runs Sparks v2 migration lint, unit tests, catalog validation and audit', () => {
    assert.match(validation, /supabase start/);
    assert.match(validation, /supabase db lint --local --schema sparks/);
    assert.match(validation, /npm run test:unit && npm run catalog:validate/);
    assert.match(validation, /npm audit --include=dev --audit-level=high/);
});

test('built UI smoke checks run after the actual CI build', () => {
    const required = [
        ['LOADING_FIRST_PAINT_DIST', 'test:ui:loading-first-paint'],
        ['AUTH_LAYOUT_DIST', 'test:ui:auth-layout'],
        ['UI_SMOKE_DIST_REUSE', 'test:ui:smoke:dist']
    ];
    const build = validation.indexOf('run: npm run desktop:build:web');
    assert.ok(build >= 0);
    for (const [variable, name] of required) {
        const command = `${variable}=1 npm run ${name}`;
        assert.ok(validation.indexOf(`run: ${command}`) > build, `${name} must exercise the final build`);
        const step = validation.split('\n      - name: ').find(step => step.includes(`run: ${command}`));
        assert.doesNotMatch(step, /^\s*if:/m, `${name} cannot be skipped by a pilot flag`);
    }
    assert.ok(validation.indexOf('run: npm run test:ui:arcade-gameplay') > build);
});

test('hosted readiness executes only in publishing jobs before either Pages deployment', () => {
    const command = 'node apps/sparks/scripts/verify-owned-rpc-readiness.mjs';
    assert.ok(deployment, 'the static deployment job must exist');
    assert.doesNotMatch(validation, /verify-owned-rpc-readiness/);
    assert.match(deployment, /if:.*!inputs\.validation_only/);
    assert.equal(reachableScripts(scripts, 'test:release').has('verify:owned-rpc-readiness'), false);
    for (const job of [deployment, promotion]) {
        assert.ok(job.includes(command));
        assert.ok(job.indexOf(command) < job.indexOf('run: bash .github/scripts/publish-validated-pages.sh validated-site'));
        assert.match(job, /SUPABASE_URL: \$\{\{ secrets\.SUPABASE_URL \}\}/);
        assert.match(job, /SUPABASE_PUBLISHABLE_KEY: \$\{\{ secrets\.SUPABASE_PUBLISHABLE_KEY \}\}/);
        assert.match(job, /contents: write/);
        assert.match(job, /actions: read/);
        assert.match(job, /pages: write/);
        assert.match(job, /contents\/\$file\?ref=\$GITHUB_SHA/);
        assert.doesNotMatch(job, /id-token: write/);
        assert.match(job, /actions\/setup-node@820762786026740c76f36085b0efc47a31fe5020/);
        assert.match(job, /node-version: 22/);
        assert.doesNotMatch(job, /SUPABASE_(?:SERVICE_ROLE|SECRET|ACCESS_TOKEN)/);
    }
    assert.match(promotion, /\.conclusion == "success" and \.path == "\.github\/workflows\/static.yml"/);
    assert.match(promotion, /cmp "\$source_sha.json" "\$GITHUB_SHA.json"/);
});

test('release audits include development dependencies used to build and verify published code', () => {
    for (const source of [validation, scripts['test:release']]) {
        assert.match(source, /npm audit --include=dev --audit-level=high(?:\s*&&|\s*\n)/);
        assert.doesNotMatch(source, /npm audit[^\n&]*--omit(?:=|\s+)dev/);
    }
});

test('actual CI never allows pilot_publish to bypass validation gates', () => {
    assert.doesNotMatch(validation, /if:[^\n]*pilot_publish/);
});


test('actual production build validates copied catalog byte parity before packaging', async () => {
    assert.equal(scripts['desktop:build:web'], 'node scripts/build-web.mjs');
    const { WEB_BUILD_STEPS } = await import('../scripts/build-web.mjs');
    const copy = WEB_BUILD_STEPS.indexOf('copy-desktop-assets.mjs');
    assert.ok(copy >= 0);
    assert.ok(WEB_BUILD_STEPS.indexOf('validate-built-vocabulary-catalog.mjs') > copy);
    assert.ok(WEB_BUILD_STEPS.indexOf('validate-built-vocabulary-catalog.mjs') < WEB_BUILD_STEPS.indexOf('validate-game-build.mjs'));
});


test('actual CI lints the Sparks v2 schema', () => {
    assert.ok(validation.includes('supabase db lint --local --schema sparks'));
});


test('compiled CI checks inherit the same hosted public configuration as the build stamp', () => {
    const release = validation.indexOf('- name: Align compiled checks with hosted build configuration');
    const build = validation.indexOf('- name: Build site');
    assert.ok(release >= 0 && release < build);
    const step = validation.slice(release, build);
    for (const [variable, secret] of [['VITE_SUPABASE_URL', 'SUPABASE_URL'], ['VITE_SUPABASE_PUBLISHABLE_KEY', 'SUPABASE_PUBLISHABLE_KEY']]) {
        assert.ok(step.includes(variable + ': $' + '{{ secrets.' + secret + ' }}'));
        assert.ok(step.includes(`printf '${variable}=%s\\n' "$${variable}" >> "$GITHUB_ENV"`));
    }
});


test('compiled Word Hunt acceptance never starts the source-only component server with hosted build configuration', () => {
    const compiled = [...reachableScripts(scripts, 'test:ui:word-hunt-evidence:built')].map(name => scripts[name]).join('\n');
    assert.match(compiled, /UI_STUDENT_WORD_HUNT_EVIDENCE_DIST=1 node scripts\/ui-student-word-hunt-evidence-smoke\.mjs/);
    assert.doesNotMatch(compiled, /node scripts\/ui-word-hunt-evidence-smoke\.mjs/);
    assert.doesNotMatch(compiled, /ALLOW_PRODUCTION_SUPABASE_IN_DEV/);
    assert.ok(scripts['test:checks'].split(' && ').includes('node scripts/ui-word-hunt-evidence-smoke.mjs'),
        'source validation must keep the real canvas/component acceptance');
    assert.ok(scripts['test:checks'].split(' && ').includes('node scripts/ui-student-word-hunt-evidence-smoke.mjs'),
        'source validation must keep the real application evidence acceptance');
    assert.match(scripts['test:ui:word-hunt-evidence'], /node scripts\/ui-word-hunt-evidence-smoke\.mjs && node scripts\/ui-student-word-hunt-evidence-smoke\.mjs/,
        'the established source command retains both controls');
});


test('CI preserves production public configuration from the final build through compiled checks', async t => {
    const steps = validation.split('\n      - name: ');
    const configure = steps.findIndex(step => step.startsWith('Align compiled checks with hosted build configuration\n'));
    const build = steps.findIndex(step => step.includes('run: npm run desktop:build:web'));
    assert.ok(configure > 0 && configure < build, 'production configuration must precede the final build');
    const step = steps[configure];
    assert.match(step, /VITE_SUPABASE_URL: \$\{\{ secrets\.SUPABASE_URL \}\}/);
    assert.match(step, /VITE_SUPABASE_PUBLISHABLE_KEY: \$\{\{ secrets\.SUPABASE_PUBLISHABLE_KEY \}\}/);
    const script = step.split('        run: |\n')[1].split('\n').filter(Boolean).map(line => line.slice(10)).join('\n');
    const directory = await mkdtemp(join(tmpdir(), 'sparks-workflow-env-'));
    t.after(() => rm(directory, { recursive: true, force: true }));
    const envFile = join(directory, 'github-env');
    const production = { VITE_SUPABASE_URL: 'https://production.fixture.invalid', VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_production_fixture' };
    execFileSync('bash', ['-eu', '-c', script], { env: { ...process.env, ...production, GITHUB_ENV: envFile } });
    // GitHub applies GITHUB_ENV in later steps, superseding the earlier local build values.
    const inherited = { VITE_SUPABASE_URL: 'http://127.0.0.1:54321', VITE_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_local_fixture' };
    for (const line of (await readFile(envFile, 'utf8')).trim().split('\n')) {
        const index = line.indexOf('='); inherited[line.slice(0, index)] = line.slice(index + 1);
    }
    assert.deepEqual(inherited, production);
    for (const later of steps.slice(configure + 1)) {
        assert.doesNotMatch(later, /VITE_SUPABASE_(?:URL|PUBLISHABLE_KEY|ANON_KEY)/, 'later build/check steps must inherit the same public configuration');
        assert.doesNotMatch(later, /GITHUB_ENV/, 'later steps must not replace the persisted build configuration');
    }
});
