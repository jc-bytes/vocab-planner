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

-- Use an actual frozen edition and a stable fixture board shape.
update private.class_material_versions set student_content='{"words":[{"word":"Cell","definition":"A grid position"},{"word":"Row","definition":"Horizontal"}]}'
where id=(select version_id from public.class_assignments where id=md5('shared-board-assignment')::uuid);
create temporary table board_case as select jsonb_build_object('mode','adaptive-matching-sprint-v1',
 'wordKeys',jsonb_build_array('Row','Cell'),'targetRounds',5,'roundsCompleted',1,'correctPairs',3,'attempts',4,
 'roundAttempts',1,'roundElapsedMs',1700,'difficultyAdjusted',false,'currentRoundIds',array[1,0],'termOrder',array[0,1],
 'definitionOrder',array[1,0],'matchedRoundIds',array[0],'roundStats',jsonb_build_array(jsonb_build_object('roundNumber',1,'size',2,'elapsedMs',1300,'attempts',3,'accuracy',67))) as doc;
grant select on board_case to authenticated;
create function pg_temp.check_match(ok boolean,label text) returns void language plpgsql as $$begin
 if ok is distinct from true then raise exception 'Matching checkpoint: %',label;end if;end$$;
insert into public.student_activity_state(user_id,unit_key,activity_type,state_data)
select md5('shared-board-student')::uuid,'assignment:'||md5('shared-board-assignment')::uuid,'matching',doc from board_case;
select pg_temp.check_match((select (checkpoint_parts).matching is distinct from null and state_data='{}' and checkpoint_edition is not null
 from private.student_activity_state where user_id=md5('shared-board-student')::uuid),'stored typed and pinned');
select pg_temp.check_match((select state_data::text=doc::text from public.student_activity_state cross join board_case where user_id=md5('shared-board-student')::uuid),'privileged full read');
select pg_temp.check_match(not has_table_privilege('anon','public.student_activity_state','select')
 and not has_table_privilege('authenticated','public.student_activity_state','insert,update,delete')
 and not has_table_privilege('anon','private.expanded_game_checkpoints_v1','select'),
 'public and private projections expose only the original read roles');
set local role authenticated;
select set_config('request.jwt.claim.sub',md5('shared-board-student')::uuid::text,true);
select pg_temp.check_match((select state_data::text=doc::text from public.student_activity_state cross join board_case where user_id=md5('shared-board-student')::uuid),'student reads original');
select set_config('request.jwt.claim.sub',md5('shared-board-teacher')::uuid::text,true);
select pg_temp.check_match((select state_data::text=doc::text from public.student_activity_state cross join board_case where user_id=md5('shared-board-student')::uuid),'teacher reads original');
select set_config('request.jwt.claim.sub',md5('shared-board-other')::uuid::text,true);
select pg_temp.check_match(not exists(select from public.student_activity_state where user_id=md5('shared-board-student')::uuid) and not exists(select from private.expanded_game_checkpoints_v1 where user_id=md5('shared-board-student')::uuid),'unrelated student sees no board');
reset role;
do $test$
declare u uuid:=md5('shared-board-student')::uuid;a uuid:=md5('shared-board-assignment')::uuid; k text:='assignment:'||a; before jsonb; changed jsonb; ed uuid; f uuid:=gen_random_uuid();
begin
 select doc into before from board_case;select version_id into ed from public.class_assignments where id=a;
 insert into private.student_activity_attempts(id,user_id,vocabulary_id,unit_key,assignment_id,activity_type,started_at,finished_at,score,state_snapshot)
 values(f,u,'shared-board-vocab',k,a,'matching',now()-interval '3 minutes',now(),88,before);
 insert into public.student_activity_progress(user_id,unit_key,activity_type,latest_attempt_id,best_attempt_id,score,verified) values(u,k,'matching',f,f,88,true);
 perform pg_temp.check_match((select checkpoint_owner=u and private.student_activity_attempt_board_v1(t)::text=before::text from private.student_activity_attempts t where id=f),'graded board shares typed state');
 perform set_config('request.jwt.claim.sub',u::text,true);
 changed:=jsonb_set(before,'{roundElapsedMs}','1900');
 perform public.save_student_unit_draft_owned_v1(u,k,0,gen_random_uuid(),jsonb_build_object('states',jsonb_build_object('matching',changed)));
 perform pg_temp.check_match((select state_data::text=changed::text from public.student_activity_state where user_id=u),'actual unit writer stores new time');
 perform pg_temp.check_match((select checkpoint_owner is null and private.student_activity_attempt_board_v1(t)::text=before::text from private.student_activity_attempts t where id=f),'original grade detached exactly');
 update private.class_material_versions set student_content=jsonb_set(student_content,'{words,0,word}','"Retitled"') where id=ed;
 perform pg_temp.check_match((select checkpoint_edition is null and state_data::text=changed::text from private.student_activity_state where user_id=u),'source correction detaches original wording');
 perform pg_temp.check_match((select private.student_activity_attempt_board_v1(t)::text=before::text from private.student_activity_attempts t where id=f),'source correction leaves grade unchanged');
 perform pg_temp.check_match(private.pack_matching_checkpoint_v1(before||'{"futureField":8}','[{"word":"Cell"},{"word":"Row"}]') is not distinct from null,'unknown shape falls back');
 perform pg_temp.check_match(private.pack_matching_checkpoint_v1(before,'[{"word":"Cell"},{"word":"Row"},{"word":"Row"}]') is not distinct from null,'ambiguous edition falls back');
end $test$;
rollback;
