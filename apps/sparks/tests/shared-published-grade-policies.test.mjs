import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile,readdir } from 'node:fs/promises';
import { createLearningPostgres } from './helpers/learningPostgres.mjs';
const id=()=>crypto.randomUUID();
test('issued marks retain their exact settings, including historical exceptions', async t => {
    const dir=new URL('../supabase/migrations/',import.meta.url);
    const name=(await readdir(dir)).find(n=>n.endsWith('_share_publication_grading_rules.sql'));
    assert.ok(name);
    const {db}=await createLearningPostgres({beforeMigration:name});
    t.after(()=>db.close());
    const student=id(), teacher=id(), school=id(), subject=id(), classroom=id(), assignment=id(), material=id();
    const questions=[{id:'q1',type:'short_text',prompt:'Which example fits?'}];
    await db.exec(`grant usage on schema auth to authenticated;
        alter table auth.users disable trigger user;
        insert into auth.users(id) values('${student}'),('${teacher}');
        alter table auth.users enable trigger user;
        insert into public.profiles(user_id,email) values('${student}','student@example.invalid'),('${teacher}','teacher@example.invalid');
        insert into public.schools(id,name) values('${school}','Reading school');
        insert into public.school_memberships(school_id,user_id,grade) values('${school}','${student}','7'),('${school}','${teacher}',null);
        insert into public.school_member_roles(school_id,user_id,role) values('${school}','${student}','student'),('${school}','${teacher}','teacher');
        insert into public.school_academic_years(school_id,year,label) values('${school}',2026,'2026');
        insert into public.teacher_subjects(id,owner_id,school_id,name) values('${subject}','${teacher}','${school}','Science');
        insert into public.teaching_classes(id,owner_id,school_id,subject_id,name,school_year) values('${classroom}','${teacher}','${school}','${subject}','Class',2026);
        insert into public.class_memberships(class_id,student_id) values('${classroom}','${student}');`);
    await db.query("insert into public.weekly_sparks(id,school_id,teacher_subject_id,target_grades,status,scheduled_date,check_mode,questions) values('conductivity',$1,$2,array['7'],'scheduled','2020-01-01','required',$3)",[school,subject,JSON.stringify(questions)]);
    await db.query("insert into private.class_material_versions(id,school_id,owner_id,spark_id,student_content,assessment_key) values($1,$2,$3,'conductivity',$4,$5)",[material,school,teacher,{kind:'spark',title:'Conductors',sparkText:'Compare copper with glass.',checkMode:'required',questions},{questions}]);
    await db.query("insert into public.class_assignments(id,school_id,owner_id,class_id,version_id,title,kind,release_at,publication_key) values($1,$2,$3,$4,$5,'Conductors','spark','2020-01-01',$6)",[assignment,school,teacher,classroom,material,id()]);


    const publications=[id(),id(),id(),id(),id()];
    const grades=['{"enabled":true,"earnedPoints":19,"grading":{"factor":1}}','{"enabled":true,"earnedPoints":20}',
        '{"enabled":true,"earnedPoints":21,"grading":{"factor":1.00}}','{"enabled":true,"earnedPoints":22,"grading":null}',
        '{"enabled":true,"earnedPoints":23,"grading":{"factor":2}}'];
    for(let i=0;i<grades.length;i++){
        await db.query(`insert into private.vocabulary_grade_publications(id,assignment_id,school_id,settings_revision,grading,published_by)
          values($1,$2,$3,$4,'{"factor":1}',$5)`,[publications[i],assignment,school,i+1,teacher]);
        await db.query('insert into private.published_vocabulary_grades(publication_id,student_id,grade) values ($1,$2,$3::jsonb)',
            [publications[i],student,grades[i]]);
    }
    const listed=expr=>db.query(`select p.settings_revision,encode(jsonb_send(${expr}),'hex') as issued
        from private.published_vocabulary_grades g join private.vocabulary_grade_publications p on p.id=g.publication_id
        where p.assignment_id=$1 order by p.settings_revision`,[assignment]);
    const mine=async()=>{
        await db.query("select set_config('request.jwt.claim.sub',$1,false)",[student]);
        await db.exec('set role authenticated');
        try { return (await db.query('select public.my_class_vocabulary_grades_v1($1,$2) as issued',[school,classroom])).rows[0].issued; }
        finally { await db.exec('reset role'); }
    };
    const originalStudentGrade=await mine();
    assert.equal(originalStudentGrade.grades[0].earnedPoints,23);
    const before=(await listed('g.grade')).rows;
    await db.exec(await readFile(new URL(name,dir),'utf8'));
    assert.deepEqual((await listed('private.published_grade_with_policy_v1(g,p)')).rows,before);
    assert.deepEqual(await mine(),originalStudentGrade);
    const rows=(await db.query(`select shares_publication_grading as linked, grade ? 'grading' as inline
        from private.published_vocabulary_grades g join private.vocabulary_grade_publications p on p.id=g.publication_id
        where p.assignment_id=$1 order by p.settings_revision`,[assignment])).rows;
    assert.deepEqual(rows.map(r=>[r.linked,r.inline]),[[true,false],[false,false],[false,true],[false,true],[false,true]]);
    await assert.rejects(db.query(`update private.vocabulary_grade_publications set grading='{"factor":1.00}' where id=$1`,[publications[0]]),/frozen/);
    await db.query('update private.vocabulary_grade_publications set grading=grading where id=$1',[publications[0]]);
    await db.query(`insert into private.vocabulary_grade_publications(assignment_id,school_id,settings_revision,grading,published_by)
        values($1,$2,6,'{"factor":2}',$3)`,[assignment,school,teacher]);
    assert.deepEqual((await listed('private.published_grade_with_policy_v1(g,p)')).rows,before);
});
