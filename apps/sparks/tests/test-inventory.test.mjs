import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { GATED_TESTS, LOCAL_SERVICE_CHECKS, discoverTestFiles, partitionPortableTests, selectPortableTests, selectVmFreeChecks, reachableScripts } from '../scripts/lib/testInventory.mjs';

const files = await discoverTestFiles(fileURLToPath(new URL('./', import.meta.url)));
const scripts = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')).scripts;

test('portable discovery includes every ordinary test once, including newly added nested tests', () => {
    const selected = selectPortableTests([...files, 'nested/new-regression.test.mjs', files[0]]);
    assert.ok(selected.includes('nested/new-regression.test.mjs'));
    assert.equal(new Set(selected).size, selected.length);
    assert.deepEqual(selected.filter(name => Object.hasOwn(GATED_TESTS, name)), []);
    assert.equal(selected.length, files.length - Object.keys(GATED_TESTS).length + 1);
});

test('gated tests cannot silently disappear or run as portable tests without classification', () => {
    assert.throws(() => selectPortableTests(files.filter(name => name !== Object.keys(GATED_TESTS)[0])), /gated test is missing/);
    assert.throws(() => selectPortableTests([...files, 'new-database.test.mjs']), /Classify/);
    assert.throws(() => selectPortableTests([...files, 'nested/new-acceptance.test.mjs']), /Classify/);
});

test('every gated suite is reachable from the release command and executes its registered files', async () => {
    const release = reachableScripts(scripts, 'test:release');
    for (const [file, gate] of Object.entries(GATED_TESTS)) {
        assert.ok(release.has(gate), `${file} must have a release gate: ${gate}`);
        const commands = [...reachableScripts(scripts, gate)].map(name => scripts[name]).join('\n');
        if (commands.includes(file)) continue;
        const harnesses = [...commands.matchAll(/node (scripts\/[\w/.-]+\.mjs)/g)];
        const sources = await Promise.all(harnesses.map(([, path]) => readFile(new URL(`../${path}`, import.meta.url), 'utf8')));
        assert.ok(sources.some(source => source.includes(file)), `${gate} must execute ${file}`);
    }
    assert.ok(release.has('test:ui:arcade-gameplay'));
    assert.ok(release.has('test:ui:worker-lifecycle'));
    assert.ok(release.has('test:arcade-purchase:database'));
    assert.ok(release.has('test:student-mutation-ownership:database'));
    assert.ok(release.has('test:ui:arcade-purchase-recovery'));
    assert.ok(release.has('test:ui:password-isolation'));
    assert.match(scripts['test:release'], /UI_PASSWORD_ISOLATION_DIST=1 npm run test:ui:password-isolation/);
});

test('default validation keeps established script checks, insight, and worker upgrades', () => {
    const checks = scripts['test:checks'].split(' && ');
    const expected = [
        'ui-learning-results-local', 'ui-school-admin-smoke', 'ui-school-shell-smoke', 'ui-teacher-loading-smoke', 'ui-school-account-access-smoke',
        'ui-student-class-selector-smoke', 'ui-student-loading-smoke', 'ui-student-school-context-smoke', 'ui-student-units-flow-smoke', 'ui-student-spark-library-smoke',
        'ui-teacher-class-workspace-smoke', 'ui-teacher-class-home-smoke', 'ui-teacher-assignments-smoke', 'ui-teacher-class-progress-smoke', 'ui-teacher-vocabulary-gradebook-smoke', 'ui-vocabulary-grading-settings-smoke', 'ui-progress-grading-flow-smoke',
        'ui-weekly-vocabulary-smoke', 'ui-teacher-data-management-smoke', 'ui-teacher-student-progress-smoke',
        'ui-teacher-groups-smoke', 'ui-teacher-quiz-smoke', 'ui-teacher-sparks-smoke', 'ui-teacher-student-libraries-smoke',
        'ui-teacher-word-hunt-smoke', 'ui-library-toolbar-startup-smoke', 'ui-teacher-pages-smoke', 'ui-teacher-unit-preview-smoke', 'ui-teacher-preview-startup-smoke', 'ui-activity-registry-smoke',
        'package-refactor-tests', 'galactic-breaker-tests', 'student-shell-regression-tests',
        'ui-smoke', 'ui-game-sandbox-smoke', 'ui-teacher-student-insight-smoke', 'ui-student-worker-lifecycle-smoke', 'ui-auth-layout-smoke', 'ui-loading-first-paint-smoke',
        'ui-activity-startup-recovery-smoke', 'ui-arcade-purchase-recovery-smoke', 'ui-password-session-isolation',
        'ui-student-active-runtime-smoke', 'ui-teacher-catalog-delivery-smoke', 'ui-teacher-progress-feature-smoke', 'ui-student-units-lazy-smoke', 'ui-student-navigation-recovery-smoke', 'ui-student-arcade-eligibility-smoke', 'ui-student-arcade-layout-smoke',
        'ui-word-hunt-evidence-smoke', 'ui-student-word-hunt-evidence-smoke', 'ui-teacher-quiz-replacement-smoke', 'ui-student-unit-workspace-smoke', 'ui-student-home-spark-scope-smoke', 'ui-student-home-presentation-smoke', 'ui-student-library-styles-smoke', 'ui-teacher-vocabulary-browser-smoke', 'ui-teacher-vocabulary-saves-smoke', 'ui-teacher-local-copies-smoke', 'ui-teacher-material-actions-smoke', 'ui-teacher-preview-layout-smoke', 'ui-teacher-preview-content-security-smoke', 'ui-section-recovery-smoke', 'ui-vocabulary-availability-smoke', 'ui-vocabulary-content-lifecycle-smoke',
        'ui-teacher-completion-board-smoke'
    ].map(name => `node scripts/${name}.mjs`);
    assert.deepEqual([...checks].sort(), expected.sort());
    const defaults = reachableScripts(scripts, 'test');
    assert.ok(defaults.has('test:unit'));
    assert.ok(defaults.has('catalog:validate'));
    assert.ok(defaults.has('test:checks'));
});

test('VM-free validation keeps every ordinary source check and explicitly excludes only service-backed checks', async () => {
    const commands = scripts['test:checks'].split(' && ');
    const selected = selectVmFreeChecks(commands);
    assert.equal(selected.length, commands.length - LOCAL_SERVICE_CHECKS.length);
    assert.ok(selected.includes('node scripts/ui-teacher-completion-board-smoke.mjs'));
    const sourceBacked = [];
    for (const command of commands) {
        const path = command.replace('node ', '');
        const source = await readFile(new URL(`../${path}`, import.meta.url), 'utf8');
        if (source.includes('local-supabase-audit')) sourceBacked.push(path.split('/').at(-1));
    }
    assert.deepEqual(sourceBacked.sort(), [...LOCAL_SERVICE_CHECKS].sort());
    assert.ok(!reachableScripts(scripts, 'test:vm-free').has('test:completion-board:database'));
    assert.throws(() => selectVmFreeChecks(commands.filter(command => !command.includes('ui-section-recovery'))), /Registered local-service check is missing/);
    assert.throws(() => selectVmFreeChecks([...commands, 'unclassified custom command']), /Classify/);
});

test('portable fast/heavy partition covers every portable test exactly once without overlap', async () => {
    const directory = fileURLToPath(new URL('./', import.meta.url));
    const portable = selectPortableTests(files);
    const { fast, heavy } = await partitionPortableTests(directory, files);
    assert.ok(fast.length > 0);
    assert.ok(heavy.length > 0);
    assert.deepEqual([...fast, ...heavy].sort(), portable);
    const heavySet = new Set(heavy);
    assert.deepEqual(fast.filter(name => heavySet.has(name)), []);
});
