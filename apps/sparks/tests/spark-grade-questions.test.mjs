import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { normalizeSparkRecord } from '../js/sparkModel.js';
import { getSparkQuestionsForGrade, hasSparkGradeQuestionSets, normalizeSparkQuestions } from '../js/sparkCheckModel.js';

const choice = { id: 'six-choice', type: 'multiple_choice', prompt: 'Which option?', options: ['First', 'Second'], correctOption: 1 };
const written = { id: 'nine-written', type: 'short_text', prompt: 'Explain your decision.', options: [], correctOption: 0 };

test('long shared and per-grade question sets retain every question in order', () => {
    const questions = Array.from({ length: 30 }, (_, index) => ({ ...choice, id: `question-${index + 1}` }));
    assert.deepEqual(normalizeSparkQuestions(questions), questions);
    assert.deepEqual(getSparkQuestionsForGrade(normalizeSparkRecord({ questions }), '6'), questions);
    assert.deepEqual(getSparkQuestionsForGrade(normalizeSparkRecord({ gradeQuestions: { 6: questions } }), '6'), questions);
});

test('grade sets retain types and IDs without turning arrays into text', () => {
    const spark = normalizeSparkRecord({ grade_questions: { 6: [choice], 9: [written] } });
    assert.equal(hasSparkGradeQuestionSets(spark), true);
    assert.deepEqual(getSparkQuestionsForGrade(spark, 'Grade 6'), [choice]);
    assert.deepEqual(getSparkQuestionsForGrade(spark, '9'), [written]);
    assert.deepEqual(getSparkQuestionsForGrade({ ...spark, question: 'Old fallback', questions: [choice] }, '7'), []);
    assert.deepEqual(getSparkQuestionsForGrade({ ...spark, checkMode: 'reading_only' }, '6'), []);
});

test('legacy shared and grade text questions keep their original precedence', () => {
    const spark = normalizeSparkRecord({ question: 'Fallback', gradeQuestions: { 6: 'Sixth grade' }, questions: [choice] });
    assert.deepEqual(getSparkQuestionsForGrade(spark, '6'), [choice]);
    spark.questions = [];
    assert.equal(getSparkQuestionsForGrade(spark, '6')[0].prompt, 'Sixth grade');
    assert.equal(getSparkQuestionsForGrade(spark, '7')[0].prompt, 'Fallback');
    assert.equal(getSparkQuestionsForGrade(spark, '6')[0].id, 'legacy-question');
    assert.deepEqual(normalizeSparkRecord({ gradeQuestions: { 6: { prompt: 'Invalid object' } } }).gradeQuestions, {});
});

test('Postgres publishes sanitized sets and checks only the student grade against an immutable snapshot', async context => {
    if (!process.env.SPARKS_PGLITE_MODULE) { context.skip('Set SPARKS_PGLITE_MODULE for isolated PostgreSQL verification.'); return; }
    const { PGlite } = await import(process.env.SPARKS_PGLITE_MODULE);
    const db = new PGlite();
    const teacher = '00000000-0000-0000-0000-000000000001';
    const student = '00000000-0000-0000-0000-000000000002';
    const school = '00000000-0000-0000-0000-000000000003';
    const classId = '00000000-0000-0000-0000-000000000004';
    const subject = '00000000-0000-0000-0000-000000000005';
    try {
        await db.exec(`create role anon; create role authenticated; create schema private; create schema auth;
            create function auth.uid() returns uuid language sql stable as $$select current_setting('test.uid')::uuid$$;
            create table public.profiles(user_id uuid primary key,grade_level integer,role text);
            create table public.schools(id uuid primary key);
            create table public.teacher_subjects(id uuid primary key,name text);
            create table public.teaching_classes(id uuid primary key,school_id uuid,name text,subject_id uuid,archived boolean default false);
            create table public.weekly_sparks(id text primary key,school_id uuid,title text,spark_text text,why_it_matters text,question text,
                grade_questions jsonb,check_mode text,questions jsonb,source_title text,source_url text,status text,scheduled_date date,target_grades text[]);
            create table private.class_material_versions(id uuid primary key default gen_random_uuid(),school_id uuid,owner_id uuid,vocabulary_id text,spark_id text,student_content jsonb,assessment_key jsonb);
            create table public.class_assignments(id uuid primary key default gen_random_uuid(),school_id uuid,owner_id uuid,class_id uuid,version_id uuid,title text,kind text,release_at timestamptz,due_at timestamptz,close_at timestamptz,publication_key uuid,vocabulary_placement jsonb);
            create table public.class_assignment_responses(assignment_id uuid,student_id uuid,response text,answers jsonb,evaluation jsonb,revision integer,primary key(assignment_id,student_id));
            create table public.student_spark_responses(user_id uuid,spark_id text,answers jsonb,question_snapshot jsonb,evaluation jsonb,is_complete boolean,completed_at timestamptz,created_at timestamptz default now(),updated_at timestamptz,primary key(user_id,spark_id));
            create function private.can_teach_class(id uuid) returns boolean language sql stable as $$select auth.uid()='${teacher}'::uuid$$;
            create function private.can_read_class_assignment(id uuid) returns boolean language sql stable as $$select current_setting('test.access',true) is distinct from 'denied'$$;
            create function private.assert_assignment_work_access(id text) returns void language plpgsql as $$begin if not private.can_read_class_assignment(null) then raise exception 'Assignment unavailable.'; end if; end;$$;
            create function private.assignment_replacement_credits(ids uuid[],student uuid) returns table(activity_type text,source_title text,completed_at timestamptz) language sql stable as $$select null::text,null::text,null::timestamptz where false$$;
            create function private.save_class_response_v1(id uuid,answer text,expected integer) returns void language plpgsql as $$begin
                if coalesce((select revision from public.class_assignment_responses where assignment_id=id and student_id=auth.uid()),0)<>expected then raise exception 'Revision changed'; end if;
                insert into public.class_assignment_responses values(id,auth.uid(),answer,null,null,expected+1)
                on conflict(assignment_id,student_id) do update set response=excluded.response,revision=excluded.revision;
            end;$$;
            insert into public.schools values('${school}');
            insert into public.teacher_subjects values('${subject}','Technology');
            insert into public.teaching_classes(id,school_id,name,subject_id) values('${classId}','${school}','6A','${subject}');
            insert into public.profiles values('${teacher}',null,'teacher'),('${student}',6,'student');
            set test.uid='${teacher}';`);
        await assert.rejects(db.query('insert into public.weekly_sparks(id,grade_questions_version) values($1,1)', ['old-backend']), /does not exist/);
        assert.equal((await db.query('select count(*)::integer total from public.weekly_sparks')).rows[0].total, 0);
        const migration = await readFile(new URL('../supabase/migrations/20261115150000_spark_grade_question_sets.sql', import.meta.url), 'utf8');
        await db.exec(migration);
        await db.exec(await readFile(new URL('../supabase/migrations/20261115163000_remove_spark_question_count_limit.sql', import.meta.url), 'utf8'));
        const sets = { 6: [choice], 9: [written] };
        await db.query(`insert into public.weekly_sparks(id,school_id,title,spark_text,question,grade_questions,check_mode,questions,status,scheduled_date,target_grades)
            values('spark',$1,'Spark','Read this.','',$2,'required','[]','scheduled',current_date,array['6','7','8','9'])`, [school, sets]);
        const published = (await db.query(`select private.publish_class_material_v1(array[$1::uuid],'spark','spark',now(),gen_random_uuid()) result`, [classId])).rows[0].result;
        const assignmentId = published[0].id;
        const version = (await db.query('select * from private.class_material_versions')).rows[0];
        assert.equal(JSON.stringify(version.student_content).includes('correctOption'), false);
        assert.equal(version.assessment_key.gradeQuestions['6'][0].correctOption, 1);
        await db.exec(`set test.uid='${student}';`);
        const read = async () => (await db.query('select private.read_class_assignment_v1($1::uuid) result', [assignmentId])).rows[0].result;
        assert.equal((await read()).content.questions[0].id, choice.id);
        assert.equal((await read()).content.gradeQuestions, undefined);
        const check = async (answers, revision) => (await db.query('select private.check_class_spark_v1($1::uuid,$2::jsonb,$3) result', [assignmentId, answers, revision])).rows[0].result;
        assert.equal((await check({ [choice.id]: 1 }, 0)).evaluation.correct, 1);
        await assert.rejects(check({ [written.id]: 'A valid written answer.' }, 1), /Choose an answer/);
        await assert.rejects(check({ [choice.id]: 1 }, 0), /Revision changed/);
        await db.exec(`update public.profiles set grade_level=9 where user_id='${student}';`);
        assert.equal((await read()).content.questions[0].id, written.id);
        const ninth = await check({ [written.id]: 'A valid written answer.' }, 1);
        assert.equal(ninth.evaluation.needsTeacherReview, true);
        assert.match(ninth.response, /Explain your decision/);
        await db.exec(`update public.profiles set grade_level=7 where user_id='${student}';`);
        assert.equal((await read()).content.checkMode, 'reading_only');
        await assert.rejects(check({}, 2), /written response/);
        await db.exec(`update public.profiles set grade_level=6 where user_id='${student}';`);
        const standalone = (await db.query(`select private.submit_student_spark_response('spark',$1) result`, [{ [choice.id]: 1 }])).rows[0].result;
        assert.equal(standalone.evaluation.correct, 1);
        assert.equal(standalone.questionSnapshot[0].id, choice.id);
        await db.query(`update public.weekly_sparks set grade_questions=$1 where id='spark'`, [{ 6: [{ ...choice, correctOption: 0 }] }]);
        assert.equal((await check({ [choice.id]: 1 }, 2)).evaluation.correct, 1);
        assert.deepEqual((await db.query('select student_content from private.class_material_versions')).rows[0].student_content, version.student_content);
        await db.query(`update private.class_material_versions set student_content=$1,assessment_key=$2`, [{ questions: [written], question: 'Legacy', checkMode: 'required' }, { questions: [written] }]);
        assert.equal((await read()).content.question, 'Legacy');
        assert.equal((await check({ [written.id]: 'A legacy written answer.' }, 3)).evaluation.needsTeacherReview, true);
        const longQuestions = Array.from({ length: 30 }, (_, index) => ({ ...choice, id: `long-${index + 1}` }));
        const longAnswers = Object.fromEntries(longQuestions.map(question => [question.id, 1]));
        await db.query(`update public.weekly_sparks set questions=$1,grade_questions='{}' where id='spark'`, [longQuestions]);
        await assert.rejects(db.query(`update public.weekly_sparks set questions='{}' where id='spark'`), /weekly_sparks_questions_array_check/);
        const submitLong = async () => (await db.query(`select private.submit_student_spark_response('spark',$1) result`, [longAnswers])).rows[0].result;
        assert.equal((await submitLong()).questionSnapshot.length, 30);
        await db.query(`update public.weekly_sparks set questions='[]',grade_questions=$1 where id='spark'`, [{ 6: longQuestions }]);
        const longStandalone = await submitLong();
        assert.equal(longStandalone.evaluation.correct, 30);
        assert.deepEqual(longStandalone.questionSnapshot.map(question => question.id), longQuestions.map(question => question.id));
        const incompleteStandalone = (await db.query(`select private.submit_student_spark_response('spark',$1) result`, [Object.fromEntries(longQuestions.slice(0, 3).map(question => [question.id, 1]))])).rows[0].result;
        assert.equal(incompleteStandalone.isComplete, false);
        assert.equal(incompleteStandalone.questionSnapshot.length, 30);
        await db.exec(`set test.uid='${teacher}';`);
        const longPublished = (await db.query(`select private.publish_class_material_v1(array[$1::uuid],'spark','spark',now(),gen_random_uuid()) result`, [classId])).rows[0].result;
        await db.exec(`set test.uid='${student}';`);
        const longRead = (await db.query('select private.read_class_assignment_v1($1::uuid) result', [longPublished[0].id])).rows[0].result;
        assert.equal(longRead.content.questions.length, 30);
        assert.equal(JSON.stringify(longRead.content).includes('correctOption'), false);
        await assert.rejects(db.query('select private.check_class_spark_v1($1::uuid,$2::jsonb,0)', [longPublished[0].id, Object.fromEntries(longQuestions.slice(0, 3).map(question => [question.id, 1]))]), /Choose an answer/);
        const longCheck = (await db.query('select private.check_class_spark_v1($1::uuid,$2::jsonb,0) result', [longPublished[0].id, longAnswers])).rows[0].result;
        assert.equal(longCheck.evaluation.correct, 30);
        await db.exec(`set test.access='denied';`);
        await assert.rejects(read(), /Assignment unavailable/);
        await assert.rejects(check({ [written.id]: 'Another valid answer.' }, 4), /Assignment unavailable/);
        assert.equal((await db.query(`select has_function_privilege('authenticated','private.spark_questions_for_grade_v1(jsonb,text)','execute') allowed`)).rows[0].allowed, false);
    } finally { await db.close(); }
});
