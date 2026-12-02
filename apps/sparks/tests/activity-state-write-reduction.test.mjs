import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createLearningPostgres } from './helpers/learningPostgres.mjs';

const migration = '20261202122909_avoid_identical_activity_state_updates.sql';

test('full unit saves only rewrite changed resume rows and keep the unit save time and grade', async t => {
    const { db } = await createLearningPostgres({ beforeMigration: migration });
    t.after(() => db.close());
    const [teacher, student, school, subject, classroom, version, assignment] =
        Array.from({ length: 7 }, () => crypto.randomUUID());
    const unit = 'assignment:' + assignment;
    await db.exec(`grant usage on schema auth to authenticated;
        alter table auth.users disable trigger user;
        insert into auth.users(id) values ('${student}'), ('${teacher}');
        alter table auth.users enable trigger user;
        insert into public.profiles(user_id,email) values ('${student}','student@example.invalid'), ('${teacher}','teacher@example.invalid');
        insert into public.schools(id,name) values ('${school}','Test school');
        insert into public.school_memberships(school_id,user_id) values ('${school}','${student}'), ('${school}','${teacher}');
        insert into public.school_member_roles(school_id,user_id,role) values ('${school}','${student}','student'), ('${school}','${teacher}','teacher');
        insert into public.school_academic_years(school_id,year,label) values ('${school}',2026,'2026');
        insert into public.teacher_subjects(id,owner_id,school_id,name) values ('${subject}','${teacher}','${school}','Science');
        insert into public.teaching_classes(id,owner_id,school_id,subject_id,name,school_year)
            values ('${classroom}','${teacher}','${school}','${subject}','Grade 6',2026);
        insert into public.class_memberships(class_id,student_id) values ('${classroom}','${student}');
        insert into public.vocabularies(id,owner_id,school_id,teacher_subject_id) values ('resume-test','${teacher}','${school}','${subject}');
        insert into private.class_material_versions(id,owner_id,school_id,vocabulary_id,student_content,assessment_key)
            values ('${version}','${teacher}','${school}','resume-test','{"words":[{"word":"cell","definition":"One place in a table"}],"activitySettings":{"requiredActivities":["flashcards","matching"]}}','{}');
        insert into public.class_assignments(id,owner_id,school_id,class_id,version_id,title,kind,release_at,publication_key)
            values ('${assignment}','${teacher}','${school}','${classroom}','${version}','Resume test','vocabulary','2026-01-01T12:00Z',gen_random_uuid());`);

    const one = async (sql, args = []) => (await db.query(sql, args)).rows[0];
    const as = async actor => {
        await db.exec('reset role; set role authenticated');
        await db.query("select set_config('request.jwt.claim.sub',$1,false)", [actor]);
    };
    const save = async (event, patch, legacy = false) => {
        await as(student);
        const query = legacy
            ? "select public.sync_student_unit_work_v2($1,$2,'{}',$3::jsonb) as reply"
            : "select public.sync_student_unit_work_owned_v1($4,$1,$2,'{}',$3::jsonb) as reply";
        const args = [event, unit, typeof patch === 'string' ? patch : JSON.stringify(patch)];
        if (!legacy) args.push(student);
        return (await one(query, args)).reply;
    };
    const states = async () => {
        await db.exec('reset role');
        const { rows } = await db.query(`select activity_type, ctid::text as tuple, updated_at::text as stamp
            from public.student_activity_state where user_id=$1 and unit_key=$2`, [student, unit]);
        return Object.fromEntries(rows.map(({ activity_type, ...row }) => [activity_type, row]));
    };
    const grade = async () => {
        await as(teacher);
        const { result } = await one("select public.teacher_class_gradebook_v1($1,$2,'2026-01-01','2026-01-02') as result", [school, classroom]);
        return result.students.find(s => s.studentId === student).grades.find(g => g.assignmentId === assignment);
    };

    const initial = { states: { matching: { pairs: 1 }, quiz: [1, 2], flashcards: { version: 2, card: 1 } } };
    const original = await save('initial-unit', initial, true);
    await db.exec('reset role');
    // Older releases retained a full response in this receipt.
    await db.query("update private.student_progress_event_receipts set response_data=$1::jsonb where user_id=$2 and event_id='initial-unit'", [original, student]);
    await db.query(`insert into public.student_activity_progress(user_id,unit_key,activity_type,score,is_complete,verified)
        values ($1,$2,'matching',100,true,true)`, [student, unit]);
    await as(teacher);
    await db.query(`select public.teacher_set_assignment_grading_v1($1,$2,
        '{"enabled":true,"maxPoints":80,"bonusPerActivity":0,"bonusCap":0,"capAtMaxPoints":true}',0,$3)`, [school, assignment, teacher]);
    const originalGrade = await grade();
    assert.equal(originalGrade.earnedPoints, 40);
    const oldRows = await states();
    await db.exec(await readFile(new URL('../supabase/migrations/' + migration, import.meta.url), 'utf8'));
    assert.deepEqual(await states(), oldRows);
    const rights = await one(`select has_table_privilege('authenticated','public.student_activity_state','update') as direct_write,
        has_function_privilege('authenticated','private.upsert_student_unit_work_v3(uuid,text,jsonb,jsonb)','execute') as helper,
        has_function_privilege('anon','public.sync_student_unit_work_owned_v1(uuid,text,text,jsonb,jsonb)','execute') as anonymous`);
    assert.deepEqual(rights, { direct_write: false, helper: false, anonymous: false });

    const duplicate = await save('new-event-same-unit', initial);
    assert.deepEqual(duplicate.unit, original.unit);
    assert.equal(duplicate.version, original.version + 1);
    assert.ok(Date.parse(duplicate.updatedAt) > Date.parse(original.updatedAt));
    const { advanced } = await one('select updated_at > $3::timestamptz as advanced from public.student_unit_progress where user_id=$1 and unit_key=$2', [student, unit, original.updatedAt]);
    assert.equal(advanced, true);
    assert.deepEqual(await states(), oldRows);
    assert.deepEqual(await save('new-event-same-unit', initial), duplicate);
    await assert.rejects(save('new-event-same-unit', { states: {} }), /different|conflict|reused/i);

    const changed = structuredClone(initial);
    changed.states.flashcards.card = 2;
    const answer = await save('one-card-changed', changed, true);
    const newRows = await states();
    assert.deepEqual(answer.unit.states, changed.states);
    assert.deepEqual(newRows.quiz, oldRows.quiz);
    assert.deepEqual(newRows.matching, oldRows.matching);
    assert.notEqual(newRows.flashcards.tuple, oldRows.flashcards.tuple);
    assert.notEqual(newRows.flashcards.stamp, oldRows.flashcards.stamp);
    assert.deepEqual((await save('new-event-same-unit', initial)).unit, answer.unit);
    assert.deepEqual(await states(), newRows);
    assert.deepEqual(await save('initial-unit', initial, true), original);
    await assert.rejects(one("select public.sync_student_unit_work_owned_v1($1,'wrong-owner-event',$2,'{}','{}')", [teacher, unit]), /owner/);

    const omit = await save('notes-only-unit', { notes: 'I reviewed the cards.' });
    assert.deepEqual(omit.unit.states, changed.states);
    assert.deepEqual(await states(), newRows);
    // JSONB equality considers 1 and 1.00 equal, but the RPC also supports the original numeric representation.
    await save('decimal-state-update', '{"states":{"matching":{"pairs":1.00},"quiz":[1,2],"flashcards":{"version":2,"card":2}}}');
    assert.notEqual((await states()).matching.tuple, oldRows.matching.tuple);
    assert.equal((await one("select state_data->>'pairs' as value from public.student_activity_state where user_id=$1 and activity_type='matching'", [student])).value, '1.00');
    const shrink = await save('omit-one-activity', { states: { quiz: [1, 2] } });
    assert.deepEqual(shrink.unit.states, { quiz: [1, 2] });
    assert.deepEqual(await states(), { quiz: oldRows.quiz });
    const cleared = await save('clear-unit-states', { states: {} });
    assert.deepEqual(cleared.unit.states, {});
    assert.equal(cleared.unit.notes, omit.unit.notes);
    assert.deepEqual(await grade(), originalGrade);
});
