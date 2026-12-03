-- Run on a local migrated database. All fixture changes roll back.
begin;
-- Fictional fixture. This is used in disposable databases only.
grant usage on schema auth to authenticated;
alter table auth.users disable trigger user;
insert into auth.users(id) select md5('shared-board-'||k)::uuid from unnest(array['teacher','student','other']) k;
alter table auth.users enable trigger user;
insert into public.profiles(user_id,email) select md5('shared-board-'||k)::uuid,'board-'||k||'@example.invalid' from unnest(array['teacher','student','other']) k;
insert into public.schools(id,name) values(md5('shared-board-school')::uuid,'Fixture school');
insert into public.school_memberships(school_id,user_id) select md5('shared-board-school')::uuid,md5('shared-board-'||k)::uuid from unnest(array['teacher','student','other']) k;
insert into public.school_member_roles(school_id,user_id,role) select md5('shared-board-school')::uuid,md5('shared-board-'||k)::uuid,case when k='teacher' then 'teacher' else 'student' end from unnest(array['teacher','student','other']) k;
insert into public.school_academic_years(school_id,year,label) values (md5('shared-board-school')::uuid,2026,'Fixture 2026');
insert into public.teacher_subjects(id,owner_id,school_id,name) values (md5('shared-board-subject')::uuid,md5('shared-board-teacher')::uuid,md5('shared-board-school')::uuid,'Science');
insert into public.teaching_classes(id,owner_id,school_id,subject_id,name,school_year) values
(md5('shared-board-class')::uuid,md5('shared-board-teacher')::uuid,md5('shared-board-school')::uuid,md5('shared-board-subject')::uuid,'Grade 6',2026);
insert into public.class_memberships(class_id,student_id) values(md5('shared-board-class')::uuid,md5('shared-board-student')::uuid);
insert into public.vocabularies(id,owner_id,school_id,teacher_subject_id) values('shared-board-vocab',md5('shared-board-teacher')::uuid,md5('shared-board-school')::uuid,md5('shared-board-subject')::uuid);
insert into private.class_material_versions(id,owner_id,school_id,vocabulary_id,student_content,assessment_key) values
(md5('shared-board-edition')::uuid,md5('shared-board-teacher')::uuid,md5('shared-board-school')::uuid,'shared-board-vocab','{"words":[{"word":"Cell","definition":"A place in a table"}],"activitySettings":{"requiredActivities":["matching"]}}','{}');
insert into public.class_assignments(id,owner_id,school_id,class_id,version_id,title,kind,release_at,publication_key) values
(md5('shared-board-assignment')::uuid,md5('shared-board-teacher')::uuid,md5('shared-board-school')::uuid,md5('shared-board-class')::uuid,md5('shared-board-edition')::uuid,'Fixture assignment','vocabulary','2026-01-01',gen_random_uuid());
insert into public.student_unit_progress(user_id,unit_key,unit_id) values(md5('shared-board-student')::uuid,'assignment:'||md5('shared-board-assignment')::uuid,'shared-board-vocab');
insert into public.student_activity_state(user_id,unit_key,activity_type,state_data) values(md5('shared-board-student')::uuid,'assignment:'||md5('shared-board-assignment')::uuid,'matching','{"round":3.00}');
insert into private.student_activity_attempts(id,user_id,vocabulary_id,unit_key,assignment_id,activity_type,started_at,finished_at,score,state_snapshot)
values(md5('shared-board-attempt')::uuid,md5('shared-board-student')::uuid,'shared-board-vocab','assignment:'||md5('shared-board-assignment')::uuid,md5('shared-board-assignment')::uuid,'matching',now()-interval '2 minutes',now(),81,'{"round":3.00}');
insert into public.student_activity_progress(user_id,unit_key,activity_type,latest_attempt_id,best_attempt_id,score,verified) values
(md5('shared-board-student')::uuid,'assignment:'||md5('shared-board-assignment')::uuid,'matching',md5('shared-board-attempt')::uuid,md5('shared-board-attempt')::uuid,81,true);
create function pg_temp.expect_board(ok boolean, label text) returns void language plpgsql as $$
begin if ok is distinct from true then raise exception 'Finished-board check failed: %',label; end if; end $$;
select pg_temp.expect_board((select checkpoint_owner is not null and state_snapshot is null and (private.student_activity_attempt_json(a)->'state'->>'round')='3.00' from private.student_activity_attempts a where id=md5('shared-board-attempt')::uuid),'stored one board');
set local role authenticated;
select set_config('request.jwt.claim.sub',md5('shared-board-student')::uuid::text,true);
select pg_temp.expect_board(public.read_student_unit_draft_owned_v1(md5('shared-board-student')::uuid,'assignment:'||md5('shared-board-assignment')::uuid)#>>'{work,states,matching,round}'='3.00','student resumes original board');
select set_config('request.jwt.claim.sub',md5('shared-board-teacher')::uuid::text,true);
select pg_temp.expect_board(public.teacher_student_attempts_v1(md5('shared-board-school')::uuid,md5('shared-board-student')::uuid,md5('shared-board-assignment')::uuid,'matching')#>>'{attempts,0,state,round}'='3.00','teacher sees original evidence');
select set_config('request.jwt.claim.sub',md5('shared-board-other')::uuid::text,true);
select pg_temp.expect_board(not exists(select from public.student_activity_state where user_id=md5('shared-board-student')::uuid),'other student cannot read board');
select pg_temp.expect_board(not has_table_privilege(current_user,'private.student_activity_attempts','select')
 and not has_function_privilege(current_user,'private.student_activity_attempt_board_v1(private.student_activity_attempts)','execute')
 and not has_function_privilege(current_user,'private.try_share_finished_board_v1(uuid,text,text,uuid)','execute'),'private backing API inaccessible');
reset role;
do $test$
declare u uuid:=md5('shared-board-student')::uuid; a uuid:=md5('shared-board-assignment')::uuid; k text:='assignment:'||a;
 f uuid:=md5('shared-board-attempt')::uuid; g uuid:=gen_random_uuid(); original_tid tid; unrelated uuid:=md5('shared-board-other')::uuid;
begin
 select ctid into original_tid from private.student_activity_state where user_id=u and unit_key=k and activity_type='matching';
 update public.student_activity_progress set latest_attempt_id=f where user_id=u and unit_key=k and activity_type='matching';
 perform pg_temp.expect_board((select ctid=original_tid from private.student_activity_state where user_id=u and unit_key=k and activity_type='matching'),'replay leaves checkpoint tuple untouched');
 -- A subsequent try can finish on the same board. The first grade remains frozen.
 insert into private.student_activity_attempts(id,user_id,unit_key,vocabulary_id,assignment_id,activity_type,finished_at,state_snapshot,score)
 values(g,u,k,'shared-board-vocab',a,'matching',now(),'{"round":3.00}',22);
 update public.student_activity_progress set latest_attempt_id=g where user_id=u and unit_key=k and activity_type='matching';
 perform pg_temp.expect_board((select count(*)=2 from private.student_activity_attempts where id in(f,g) and checkpoint_owner=u),'both attempts share');
 -- Changing just a decimal spelling is a genuine change in the original contract.
 update public.student_activity_state set state_data='{"round":3}' where user_id=u and unit_key=k and activity_type='matching';
 perform pg_temp.expect_board((select count(*)=2 from private.student_activity_attempts where id in(f,g) and checkpoint_owner is null and state_snapshot->>'round'='3.00'),'changing resume preserves both grades');
 update public.student_activity_state set state_data='{"round":3.00}' where user_id=u and unit_key=k and activity_type='matching';
 perform pg_temp.expect_board((select checkpoint_owner=u from private.student_activity_attempts where id=g),'new matching source links from checkpoint save');
 perform pg_temp.expect_board((select checkpoint_owner is null from private.student_activity_attempts where id=f),'older inline attempt stays inline');
 update private.student_activity_attempts set state_snapshot='{"round":5}' where id=g;
 perform pg_temp.expect_board((select checkpoint_owner is null and state_snapshot->>'round'='5' from private.student_activity_attempts where id=g),'teacher correction becomes independent');
 perform pg_temp.expect_board((select state_data->>'round'='3.00' from public.student_activity_state where user_id=u and unit_key=k and activity_type='matching'),'teacher correction preserves resume');
 begin
  update private.student_activity_attempts set checkpoint_owner=unrelated,state_snapshot=null where id=g;
  raise exception 'foreign student link accepted';
 exception when check_violation then null; end;
 begin
  update private.student_activity_attempts set checkpoint_owner=u,state_snapshot=null where id=g;
  raise exception 'different board accepted';
 exception when check_violation then null; end;
 update private.student_activity_attempts set state_snapshot='{"round":3.00}' where id=g;
 perform pg_temp.expect_board((select checkpoint_owner=u from private.student_activity_attempts where id=g),'late arriving evidence can share');
 delete from public.student_activity_state where user_id=u and unit_key=k and activity_type='matching';
 perform pg_temp.expect_board((select state_snapshot->>'round'='3.00' and checkpoint_owner is null from private.student_activity_attempts where id=g),'deleting resume preserves grade');
 insert into public.student_activity_state(user_id,unit_key,activity_type,state_data) values(u,k,'matching','{"round":3.00}');
 update private.student_activity_attempts set state_snapshot=null where id=g;
 perform pg_temp.expect_board((select checkpoint_owner is null and state_snapshot is null from private.student_activity_attempts where id=g),'explicit correction to null');
 update private.student_activity_attempts set state_snapshot='{"round":3.00}' where id=g;
 delete from private.student_activity_attempts where id=g;
 perform pg_temp.expect_board((select state_data->>'round'='3.00' from public.student_activity_state where user_id=u and unit_key=k and activity_type='matching'),'deleting attempt preserves resume');
 begin
  truncate public.student_activity_state cascade;
  raise exception 'bulk deletion accepted while there is grading history';
 exception when wrong_object_type then null; end;
 begin
  truncate private.student_activity_state cascade;
  raise exception 'physical bulk deletion accepted while there is grading history';
 exception when object_not_in_prerequisite_state then null; end;
 perform pg_temp.expect_board((select count(*)>0 from private.student_activity_attempts where id=f),'bulk deletion guard preserved unrelated attempts');
 set constraints all immediate;
end $test$;
rollback;
