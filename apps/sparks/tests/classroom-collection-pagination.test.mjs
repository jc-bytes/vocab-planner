import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createClassroomRepository } from '../js/services/classroomRepository.js';

// Minimal PostgREST expression evaluator for the in-memory transport fixture.
function terms(text) {
    const result = []; let depth = 0, quoted = false, escaped = false, start = 0;
    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (escaped) { escaped = false; continue; }
        if (quoted && c === '\\') { escaped = true; continue; }
        if (c === '"') quoted = !quoted;
        if (quoted) continue;
        if (c === '(') depth++;
        if (c === ')') depth--;
        if (c === ',' && !depth) { result.push(text.slice(start, i)); start = i + 1; }
    }
    result.push(text.slice(start)); return result;
}
function matches(row, expression) {
    if (expression.startsWith('and(')) return terms(expression.slice(4, -1)).every(term => matches(row, term));
    const [, key, op, raw] = expression.match(/^(\w+)\.(not\.is|is|eq|gt|lt)\.(.*)$/s);
    const value = raw === 'null' ? null : raw.slice(1, -1).replace(/\\(.)/gs, '$1');
    if (op === 'is') return row[key] == null;
    if (op === 'not.is') return row[key] != null;
    if (op === 'eq') return row[key] === value;
    return row[key] != null && (op === 'gt' ? row[key] > value : row[key] < value);
}

function fixture({ cap = 1000, count = true, beforePage = () => {} } = {}) {
    const calls = [], tables = {}, controller = new AbortController();
    let scope = 'school-a', clientCalls = 0;
    const client = { auth: { getUser: async () => ({ data: { user: { id: 'teacher' } }, error: null }) }, from(table) {
        const call = { table, filters: [], orders: [] }; calls.push(call);
        const query = {
            select(columns, options) { call.columns = columns; call.count = options?.count; return query; },
            eq(key, value) { call.filters.push([key, value]); return query; },
            is(key, value) { call.filters.push([key, value]); return query; },
            in(key, values) { call.filters.push([key, values]); return query; },
            order(key, options) { call.orders.push([key, options?.ascending !== false]); return query; },
            or(expression) { call.cursor = expression; return query; },
            range(start, end) { call.start = start; call.end = end; return query; },
            abortSignal(signal) { call.signal = signal; return query; },
            then(resolve, reject) { return Promise.resolve().then(() => {
                beforePage(call, { controller, setScope: value => { scope = value; } });
                let rows = (tables[table] || []).filter(row => call.filters.every(([key, value]) => Array.isArray(value) ? value.includes(row[key]) : (row[key] ?? null) === value));
                if (call.cursor) rows = rows.filter(row => terms(call.cursor).some(term => matches(row, term)));
                rows = rows.toSorted((a, b) => { for (const [key, asc] of call.orders) { const comparison = a[key] == null ? (b[key] == null ? 0 : 1) : b[key] == null ? -1 : String(a[key]).localeCompare(String(b[key])); if (comparison) return asc ? comparison : -comparison; } return 0; });
                return { data: rows.slice(call.start, Math.min(call.end + 1, call.start + cap)), error: null,
                    count: count && call.count === 'exact' ? rows.length : null };
            }).then(resolve, reject); }
        }; return query;
    } };
    const repository = createClassroomRepository(async () => { clientCalls++; return client; }, () => scope);
    return { repository, calls, tables, controller, get clientCalls() { return clientCalls; } };
}
const rows = (n, extra = {}) => Array.from({ length: n }, (_, i) => ({ id: String(i).padStart(5, '0'), school_id: 'school-a', class_id: 'class-a', name: 'Same', title: 'Same', release_at: '2026-01-01', ...extra }));

test('review metadata batches assignment IDs and survives server caps without reading answers', async () => {
    const f = fixture({ cap: 7 });
    const ids = Array.from({ length: 53 }, (_, i) => `assignment-${i}`);
    f.tables.v_class_assignment_responses = ids.flatMap(assignment_id => rows(9).map(row => ({ assignment_id, student_id: row.id })));
    assert.equal((await f.repository.listReviewResponses(ids)).length, 53 * 9);
    assert.ok(f.calls.every(call => call.columns === 'assignment_id,student_id,revision,evaluation'));
    assert.ok(f.calls.every(call => call.filters[0][1].length <= 50));
    assert.deepEqual(await f.repository.listReviewResponses([]), []);
    f.controller.abort();
    await assert.rejects(f.repository.listReviewResponses(ids, { signal: f.controller.signal }), { name: 'AbortError' });
});

test('assignments beyond 1000 survive a lower server cap, tie ordering and captured school scope', async () => {
    const f = fixture({ cap: 123, beforePage: (_call, { setScope }) => setScope('school-b') });
    f.tables.v_class_assignments = [...rows(1201), ...rows(2, { school_id: 'school-b' })];
    const result = await f.repository.listAssignments(undefined, { signal: f.controller.signal });
    assert.equal(result.length, 1201); assert.equal(new Set(result.map(row => row.id)).size, 1201);
    assert.equal(result[0].id, '01200'); assert.equal(result.at(-1).id, '00000');
    assert.equal(f.clientCalls, 1);
    for (const call of f.calls) {
        assert.deepEqual(call.filters, [['school_id', 'school-a']]);
        assert.deepEqual(call.orders, [['release_at', false], ['id', false]]);
        assert.ok(call.signal instanceof AbortSignal);
        assert.equal(call.signal.aborted, false);
    }
    assert.equal(f.calls.filter(call => call.count === 'exact').length, 1);
});

test('class-filtered assignments and empty collections preserve array interface', async () => {
    const f = fixture(); f.tables.v_class_assignments = [...rows(1001), ...rows(3, { class_id: 'other' })];
    assert.equal((await f.repository.listAssignments('class-a')).length, 1001);
    assert.ok(f.calls.every(call => call.filters[0][0] === 'class_id'));
    assert.deepEqual(await f.repository.listSubjects(), []);
});

test('responses paginate by student_id rather than a nonexistent id and tolerate absent count', async () => {
    const f = fixture({ cap: 100, count: false });
    f.tables.v_class_assignment_responses = rows(1001).map(({ id }) => ({ student_id: id, assignment_id: 'assignment', submitted_at: '2026-01-01' }));
    const result = await f.repository.listResponses('assignment');
    assert.equal(result.length, 1001); assert.equal(result.at(-1).student_id, '01000');
    assert.ok(f.calls.every(call => JSON.stringify(call.orders) === JSON.stringify([['submitted_at', true], ['student_id', true]])));
});

test('materials and subjects return complete scoped collections with stable ties', async () => {
    const f = fixture(); for (const table of ['v_teacher_subjects', 'v_vocabularies', 'v_weekly_sparks']) f.tables[table] = rows(1001);
    assert.equal((await f.repository.listSubjects()).length, 1001);
    const materials = await f.repository.listOwnMaterials({ signal: f.controller.signal });
    assert.equal(materials.length, 2002); assert.equal(materials[0].kind, 'vocabulary'); assert.equal(materials[1001].kind, 'spark');
    assert.ok(f.calls.every(call => call.orders.at(-1)[0] === 'id'));
});

test('pre-aborted reads do not initialize the client', async () => {
    for (const method of ['listSubjects', 'listOwnMaterials', 'listAssignments', 'listResponses']) {
        const f = fixture(); f.controller.abort();
        const args = method === 'listAssignments' || method === 'listResponses' ? ['x', { signal: f.controller.signal }] : [{ signal: f.controller.signal }];
        await assert.rejects(f.repository[method](...args), { name: 'AbortError' }); assert.equal(f.clientCalls, 0);
    }
});

test('later-page cancellation rejects instead of returning partial results', async () => {
    const f = fixture({ beforePage: (call, { controller }) => { if (call.cursor) controller.abort(); } });
    f.tables.v_class_assignments = rows(1200);
    await assert.rejects(f.repository.listAssignments(undefined, { signal: f.controller.signal }), { name: 'AbortError' });
    assert.equal(f.calls.length, 2);
    assert.equal(f.calls.at(-1).signal.aborted, true);
});

test('later-page failures reject instead of returning partial results', async () => {
    const failure = new Error('Page failed');
    const f = fixture({ beforePage: call => { if (call.cursor) throw failure; } }); f.tables.v_class_assignments = rows(1200);
    await assert.rejects(f.repository.listAssignments(), error => error === failure);
});

test('assignment repository is loaded only inside the optional student assignment branch', async () => {
    const source = await readFile(new URL('../js/student/studentActivityVocabularyDataMethods.js', import.meta.url), 'utf8');
    assert.doesNotMatch(source, /^import .*classroomRepository.*from/m);
    assert.match(source, /if \(vocabMeta.assignmentId\) \{\s*try \{\s*const \{ classroomRepository, assignmentVocabulary \} = await import\('\.\.\/services\/classroomRepository.js'\);\s*if \(!isCurrentLoad\(\)\) return;\s*const detail = await classroomRepository.readAssignment/);
});


test('inserts and deletes before the cursor do not duplicate or omit existing assignments', async () => {
    for (const operation of ['insert', 'delete']) {
        let f, pages = 0;
        f = fixture({ cap: 2, beforePage: () => {
            if (++pages !== 2) return;
            if (operation === 'insert') f.tables.v_class_assignments.push(...rows(1, { id: '99999' }));
            else f.tables.v_class_assignments = f.tables.v_class_assignments.filter(row => row.id !== '00004');
        } });
        f.tables.v_class_assignments = rows(5);
        const result = await f.repository.listAssignments('class-a');
        assert.deepEqual(result.map(row => row.id), ['00004', '00003', '00002', '00001', '00000']);
    }
});

test('cursor values preserve punctuation and null dates without skipping tied rows', async () => {
    const f = fixture({ cap: 1 });
    f.tables.v_teacher_subjects = [
        { id: 'a', school_id: 'school-a', name: 'A,\n(quoted) "subject" \\ name' },
        { id: 'b', school_id: 'school-a', name: 'A,\n(quoted) "subject" \\ name' },
        { id: 'c', school_id: 'school-a', name: 'Z' },
        { id: 'd', school_id: 'school-a', name: null }
    ];
    assert.deepEqual((await f.repository.listSubjects()).map(row => row.id), ['a', 'b', 'c', 'd']);
    f.tables.v_class_assignment_responses = ['a', 'b', 'c'].map((student_id, i) => ({
        assignment_id: 'assignment', student_id, submitted_at: i ? null : '2026-01-01'
    }));
    assert.deepEqual((await f.repository.listResponses('assignment')).map(row => row.student_id), ['a', 'b', 'c']);
});
