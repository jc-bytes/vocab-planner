import test from 'node:test';
import assert from 'node:assert/strict';
import { createLearningPostgres } from './helpers/learningPostgres.mjs';

const id = () => crypto.randomUUID();
test('regular writing drafts preserve offline alternatives independently of official submissions', async (t) => {
    const { db } = await createLearningPostgres();
    t.after(() => db.close());
    const student = id(),
        teacher = id(),
        school = id(),
        subject = id(),
        classroom = id(),
        outsider = id();
    const one = async (sql, params = []) => (await db.query(sql, params)).rows[0].v;
    const auth = (owner) => db.query("select set_config('request.jwt.claim.sub',$1,false)", [owner]);
    await db.exec(`grant usage on schema auth to authenticated;
        alter table auth.users disable trigger user;
        insert into auth.users(id) values('${student}'),('${teacher}'),('${outsider}');
        alter table auth.users enable trigger user;
        insert into public.profiles(user_id,email) values('${student}','student@example.invalid'),('${teacher}','teacher@example.invalid'),('${outsider}','other@example.invalid');
        insert into public.schools(id,name) values('${school}','Writing school');
        insert into public.school_memberships(school_id,user_id,grade) values('${school}','${student}','7'),('${school}','${teacher}',null);
        insert into public.school_member_roles(school_id,user_id,role) values('${school}','${student}','student'),('${school}','${teacher}','teacher');
        insert into public.school_academic_years(school_id,year,label) values('${school}',2026,'2026');
        insert into public.teacher_subjects(id,owner_id,school_id,name) values('${subject}','${teacher}','${school}','Science');
        insert into public.teaching_classes(id,owner_id,school_id,subject_id,name,school_year) values('${classroom}','${teacher}','${school}','${subject}','Class',2026);
        insert into public.class_memberships(class_id,student_id) values('${classroom}','${student}');`);
    for (const structured of [false, true, 2]) {
        await auth('');
        const assignment = id(),
            material = id(),
            spark = id();
        const questions = structured ? [{ id: 'q', type: 'short_text', prompt: 'Explain your answer.' }] : [];
        if (structured===2) questions.push({id:'q2',type:'short_text',prompt:'Tell me about a second example.'});
        await db.query(
            "insert into public.weekly_sparks(id,school_id,teacher_subject_id,target_grades,status,scheduled_date,check_mode,questions) values($1,$2,$3,array['7'],'scheduled','2020-01-01','required',$4)",
            [spark, school, subject, JSON.stringify(questions)],
        );
        await db.query(
            'insert into private.class_material_versions(id,school_id,owner_id,spark_id,student_content,assessment_key) values($1,$2,$3,$4,$5,$6)',
            [
                material,
                school,
                teacher,
                spark,
                {
                    kind: 'spark',
                    title: 'Write',
                    sparkText: 'Describe the example.',
                    checkMode: 'required',
                    questions,
                },
                { questions },
            ],
        );
        await db.query(
            "insert into public.class_assignments(id,school_id,owner_id,class_id,version_id,title,kind,release_at,publication_key) values($1,$2,$3,$4,$5,'Write','spark','2020-01-01',$6)",
            [assignment, school, teacher, classroom, material, id()],
        );
        const read = (owner) =>
            one('select public.read_class_writing_drafts_owned_v1($1,$2) v', [owner, assignment]);
        const answers = (s) => ({ [structured ? 'q' : 'response']: s, ...(structured===2?{q2:'A separate example. '.repeat(120).trim()}:{}) });
        const a = answers('First complete answer.'),
            b = answers('A second, independent answer.'),
            third = answers('Preserve this third version.');
        const aa = id(),
            bb = id(),
            cc = id(),
            dd = id(),
            op = id();
        const save = (writer, version, body, seen = [], rev = 0, resolve = false, edit = id()) =>
            one('select public.save_class_writing_draft_owned_v1($1,$2,$3,$4,$5,$6,$7,$8,$9) v', [
                student,
                assignment,
                writer,
                version,
                edit,
                body,
                JSON.stringify(seen),
                rev,
                resolve,
            ]);
        const submit = (value, revision) =>
            structured
                ? one('select public.check_class_spark_owned_v1($1,$2,$3,$4) v', [
                      student,
                      assignment,
                      value,
                      revision,
                  ])
                : one('select public.save_class_response_owned_v1($1,$2,$3,$4) v', [
                      student,
                      assignment,
                      value.response,
                      revision,
                  ]);
        const refs = (rows) => rows.map(({ id, version }) => ({ id, version }));
        await db.exec('set role authenticated');
        await auth(student);
        assert.deepEqual((await read(student)).drafts, []);
        await save(aa, 1, a, [], 0, false, op);
        if(structured===2) {
            const originalText='An independent detail about circuits. '.repeat(65);
            const changedBody={...a,q:originalText};
            const readPosition=()=>one("select xmin::text||'/'||ctid::text v from private.class_draft_question_answers where assignment_id=$1 and student_id=$2 and writer_id=$3 and question_id='q2'",[assignment,student,aa]);
            await db.exec('reset role');
            const held=await readPosition();
            await db.exec('set role authenticated');
            await save(aa,2,changedBody);
            assert.deepEqual((await read(student)).drafts[0].answers,changedBody);
            await save(aa,3,a);
            await db.exec('reset role');
            assert.equal(await readPosition(),held,'no new row version for the unchanged long answer');
            assert.equal(await one('select answers is null and has_question_answers v from private.class_spark_writing_drafts where assignment_id=$1 and writer_id=$2',[assignment,aa]),true);
            await db.exec('set role authenticated');
        }
        await save(bb, 1, b);
        let response = await save(cc, 1, third);
        assert.equal(response.drafts.length, 3);
        await auth(teacher);
        assert.equal(
            await one('select count(*)::int v from public.class_assignment_responses where assignment_id=$1', [
                assignment,
            ]),
            0,
        );
        await assert.rejects(read(student), /OWNER_CHANGED/);
        await auth(outsider);
        await assert.rejects(read(outsider), /unavailable/i);
        await auth(student);
        const official = await submit(a, 0);
        assert.equal(official.revision, 1);
        response = await read(student);
        assert.deepEqual(response.submitted, a);
        assert.deepEqual(
            response.drafts
                .map((x) => x.answers)
                .sort((x, y) => JSON.stringify(x).localeCompare(JSON.stringify(y))),
            [b, third],
        );
        assert.equal((await submit(a, 0)).revision, 1);
        assert.deepEqual((await save(aa, 1, a, [], 0, false, op)).drafts, response.drafts);
        if(structured!==2) await assert.rejects(save(aa, 1, b, [], 0, false, op), /edit ID changed/i);
        await assert.rejects(submit(b, 0), /changed/);
        const original = refs(response.drafts);
        const branch = response.drafts.find((r) => r.id === bb);
        await save(bb, 2, answers('Updated alternate answer.'), [refs([branch])[0]]);
        const stale = await save(dd, 1, third, original, 1, true);
        assert.equal(stale.status, 'needs_refresh');
        assert.equal(stale.drafts.length, 2);
        const latest = await read(student);
        const chosen = await save(dd, 2, third, refs(latest.drafts), 1, true);
        assert.equal(chosen.status, 'resolved');
        assert.deepEqual(
            chosen.drafts.map((r) => r.answers),
            [third],
        );
        assert.deepEqual((await read(student)).submitted, a);
        const second = await submit(third, 1);
        assert.equal(second.revision, 2);
        assert.deepEqual((await read(student)).drafts, []);
        assert.deepEqual((await save(aa, 1, a, [], 0, false, op)).drafts, []);
        const late = await save(cc, 2, b, [], 0);
        assert.deepEqual(late.submitted, third);
        assert.deepEqual(
            late.drafts.map((r) => r.answers),
            [b],
        );
        const decline = await save(dd, 3, third, refs(late.drafts), 2, true);
        assert.deepEqual(decline.drafts, []);
        await db.exec('reset role');
        assert.equal(
            await one(
                'select count(*)::int v from private.class_spark_writing_drafts where assignment_id=$1 and answers is not null',
                [assignment],
            ),
            0,
        );
        const stillPrivate = await save(aa, 4, a, [], 2);
        assert.equal(stillPrivate.drafts.length, 1);
        await auth(teacher);
        assert.equal(
            await one('select revision v from public.class_assignment_responses where assignment_id=$1', [
                assignment,
            ]),
            2,
        );
        await db.query("update public.class_assignments set close_at=now()-interval '1 hour' where id=$1", [
            assignment,
        ]);
        await auth(student);
        const closed = await read(student);
        assert.deepEqual(closed.submitted, third);
        assert.deepEqual(
            closed.drafts.map((row) => row.answers),
            [a],
        );
        await assert.rejects(save(aa, 5, b), /unavailable|accepting|closed/i);
        await auth(teacher);
        await db.query('update public.class_assignments set withdrawn=true where id=$1', [assignment]);
        await auth(student);
        await assert.rejects(save(aa, 4, a), /unavailable|accepting/i);
    }
    const cleanup = await one("select command v from cron.job where jobname='sparks-daily-class-writing-cleanup'");
    for (const table of [
        'class_response_records',
        'prepare_writing_references',
        'prepared_answer_archives',
        'class_spark_writing_drafts',
    ])
        assert.ok(cleanup.includes('private.' + table));
});
