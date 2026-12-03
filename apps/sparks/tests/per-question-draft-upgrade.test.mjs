import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile,readdir } from 'node:fs/promises';
import { createLearningPostgres } from './helpers/learningPostgres.mjs';
const id=()=>crypto.randomUUID();
test('older typed and unusual writing branches survive conversion to per-question rows',async t=>{
    const dir=new URL('../supabase/migrations/',import.meta.url);
    const migration=(await readdir(dir)).find(n=>n.endsWith('_store_regular_draft_questions_separately.sql'));
    assert.ok(migration);
    const {db}=await createLearningPostgres({beforeMigration:migration});t.after(()=>db.close());
    const student=id(), teacher=id(), school=id(), subject=id(), classroom=id(), assignment=id(), material=id();
    const one = async (sql, params=[]) => (await db.query(sql,params)).rows[0].v;
    const user = async owner => db.query("select set_config('request.jwt.claim.sub',$1,false)",[owner]);
    const questions=[
        {id:'mc',type:'multiple_choice',prompt:'Which material conducts?',options:['Copper','Glass'],correctOption:0},
        {id:'written',type:'short_text',prompt:'Explain your answer.'}
    ];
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


    const branches=[{q:'first',q2:'second'.repeat(333)},{q:'other',q2:'same'.repeat(180)},{response:'One paragraph'},['legacy entry'],{q:1,q2:'mixed'}];
    for (const body of branches){
        await db.query('insert into private.class_spark_writing_drafts(assignment_id,student_id,writer_id,version,edit_id,request_hash,response_revision,answers) values($1,$2,$3,1,$4,sha256(jsonb_send($5::jsonb)),0,$5::jsonb)',[assignment,student,id(),id(),JSON.stringify(body)]);
    }
    const snap=()=>one("select encode(jsonb_send(private.class_writing_snapshot_v1($1,$2,'ready')),'hex') v",[assignment,student]);
    const before=await snap();await db.exec(await readFile(new URL(migration,dir),'utf8'));
    assert.equal(await snap(),before);
    assert.equal(await one('select count(*)::int v from private.class_spark_writing_drafts where has_question_answers'),2);
    assert.equal(await one('select count(*)::int v from private.class_draft_question_answers'),4);
    assert.equal(await one("select has_table_privilege('authenticated','private.class_draft_question_answers','select,update,insert,delete') v"),false);
});
