import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import test from 'node:test';
import { createLearningPostgres } from './helpers/learningPostgres.mjs';

const migrations = new URL('../supabase/migrations/', import.meta.url);
const migration = (await readdir(migrations)).find(name => name.endsWith('_type_class_reading_status.sql'));

test('reading status migration preserves teacher progress, JSON key presence, and view writes', async t => {
    const { db } = await createLearningPostgres({ beforeMigration: migration });
    t.after(() => db.close());
    const [teacher, school, subject, classroom, material, assignment] = Array.from({ length: 6 }, () => crypto.randomUUID());
    const scenarios = [
        { evaluation: { isComplete: true, needsTeacherReview: false, points: 250 }, flags: [true, false], completed: 1, review: 0 },
        { evaluation: { isComplete: true, points: 250 }, flags: [true, null], completed: 0, review: 1 },
        { evaluation: { isComplete: false, needsTeacherReview: false }, flags: [false, false], completed: 0, review: 0 },
        { evaluation: { isComplete: null, needsTeacherReview: null }, flags: [null, null], completed: 0, review: 1 },
        { evaluation: { isComplete: 'true', needsTeacherReview: 'false' }, flags: [null, null], completed: 0, review: 1 },
        { evaluation: { isComplete: false, needsTeacherReview: true }, flags: [false, true], completed: 0, review: 1 },
        { evaluation: null, flags: [null, null], completed: 0, review: 1 },
    ].map(scenario => ({ ...scenario, student: crypto.randomUUID() }));
    const query = async (sql, params = []) => (await db.query(sql, params)).rows;

    await db.exec(`
        grant usage on schema auth to authenticated;
        alter table auth.users disable trigger user;
        insert into auth.users(id) values ('${teacher}');
        insert into public.profiles(user_id,email) values ('${teacher}','${teacher}@example.invalid');
        insert into public.schools(id,name) values ('${school}','Status test school');
        insert into public.school_memberships(school_id,user_id) values ('${school}','${teacher}');
        insert into public.school_member_roles(school_id,user_id,role) values ('${school}','${teacher}','teacher');
        insert into public.school_academic_years(school_id,year,label) values ('${school}',2026,'2026');
        insert into public.teacher_subjects(id,owner_id,school_id,name) values ('${subject}','${teacher}','${school}','Science');
        insert into public.teaching_classes(id,owner_id,school_id,subject_id,name,school_year)
            values ('${classroom}','${teacher}','${school}','${subject}','Reading',2026);
        insert into public.weekly_sparks(id,owner_id,school_id,teacher_subject_id,title)
            values ('reading-status-fixture','${teacher}','${school}','${subject}','Reading status');
        insert into private.class_material_versions(id,owner_id,school_id,spark_id,student_content)
            values ('${material}','${teacher}','${school}','reading-status-fixture','{"checkMode":"required"}');
        insert into public.class_assignments(id,school_id,owner_id,class_id,version_id,title,kind,release_at,publication_key)
            values ('${assignment}','${school}','${teacher}','${classroom}','${material}','Reading','spark','2026-01-07',gen_random_uuid());
    `);

    const insert = ({ student, evaluation }) => query(`
        insert into public.class_assignment_responses(assignment_id,student_id,response,answers,evaluation,revision)
        values ($1,$2,'Original writing','{}',$3,1)
    `, [assignment, student, evaluation]);
    for (const scenario of scenarios) {
        const { student } = scenario;
        await db.exec(`
            insert into auth.users(id) values ('${student}');
            insert into public.profiles(user_id,email) values ('${student}','${student}@example.invalid');
            insert into public.school_memberships(school_id,user_id) values ('${school}','${student}');
            insert into public.school_member_roles(school_id,user_id,role) values ('${school}','${student}','student');
            insert into public.class_memberships(class_id,student_id) values ('${classroom}','${student}');
        `);
        await insert(scenario);
    }
    const read = () => query(`
        select student_id, encode(jsonb_send(to_jsonb(r)),'hex') as original
        from public.class_assignment_responses r where assignment_id=$1 order by student_id
    `, [assignment]);
    const progress = async () => {
        await query("select set_config('request.jwt.claim.sub',$1,false)", [teacher]);
        await db.exec('set role authenticated');
        try {
            const [row] = await query(`
                select public.teacher_class_progress_v2($1,$2,'2026-01-01','2026-01-31','') as report
            `, [school, classroom]);
            return row.report;
        } finally {
            await db.exec('reset role');
        }
    };
    const stored = async student => (await query(`
        select evaluation, reading_is_complete, reading_needs_teacher_review
        from private.class_response_records where assignment_id=$1 and student_id=$2
    `, [assignment, student]))[0];
    const before = await read();
    const report = await progress();
    for (const { student, completed, review } of scenarios) {
        const row = report.find(item => item.studentId === student);
        assert.equal(row.required, 1);
        assert.equal(row.completed, completed);
        assert.equal(row.review, review);
    }

    await db.exec(await readFile(new URL(migration, migrations), 'utf8'));
    assert.deepEqual(await read(), before);
    assert.deepEqual(await progress(), report);
    for (const { student, evaluation, flags } of scenarios) {
        const remaining = evaluation && Object.fromEntries(Object.entries(evaluation)
            .filter(([key, value]) => !(['isComplete', 'needsTeacherReview'].includes(key) && typeof value === 'boolean')));
        assert.deepEqual(await stored(student), {
            evaluation: remaining, reading_is_complete: flags[0], reading_needs_teacher_review: flags[1],
        });
    }

    const { student } = scenarios[0];
    await db.exec('set role service_role');
    try {
        await query(`
            update public.class_assignment_responses set evaluation='{"isComplete":false,"needsTeacherReview":true}'
            where assignment_id=$1 and student_id=$2
        `, [assignment, student]);
        assert.deepEqual(await stored(student), { evaluation: {}, reading_is_complete: false, reading_needs_teacher_review: true });
        await query('update public.class_assignment_responses set response=\'New writing\' where assignment_id=$1 and student_id=$2', [assignment, student]);
        assert.deepEqual(await stored(student), { evaluation: null, reading_is_complete: null, reading_needs_teacher_review: null });
        await query('delete from public.class_assignment_responses where assignment_id=$1 and student_id=$2', [assignment, student]);
        await insert({ student, evaluation: { isComplete: true, needsTeacherReview: false } });
        assert.deepEqual(await stored(student), { evaluation: {}, reading_is_complete: true, reading_needs_teacher_review: false });
    } finally {
        await db.exec('reset role');
    }
});
