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


do $test$
declare u uuid:=md5('shared-board-student')::uuid;a uuid:=md5('shared-board-assignment')::uuid;k text:='assignment:'||a;
 original jsonb:='{"savedAt":1796000100000,"masteryVersion":2,"currentIndex":2,"score":50,"answeredCards":[1,0],
 "questionReadyCards":[],"firstAttemptCorrectCards":[0],"attemptsByCard":{"0":1,"1":2},"ember":{"clueCard":null,"introduced":true}}';
 old_format jsonb:='{"currentIndex":1,"score":25,"viewedCards":[1,0],"attemptsByCard":{}}'; changed jsonb:=jsonb_set(original,'{savedAt}','1796000200000');f uuid:=gen_random_uuid();
begin
 perform set_config('request.jwt.claim.sub',u::text,true);
 perform public.save_student_unit_draft_owned_v1(u,k,0,gen_random_uuid(),jsonb_build_object('states',jsonb_build_object('flashcards',original)));
 if (select (checkpoint_parts).cards is not distinct from null or state_data<>'{}' or checkpoint_edition is not null from private.student_activity_state where user_id=u) then raise exception 'unexpected flashcard layout'; end if;
 if (select state_data::text from public.student_activity_state where user_id=u) is distinct from original::text then raise exception 'current card history changed';end if;
 insert into private.student_activity_attempts(id,user_id,vocabulary_id,unit_key,assignment_id,activity_type,started_at,finished_at,score,state_snapshot)
 values(f,u,'shared-board-vocab',k,a,'flashcards',now()-interval '3 minutes',now(),50,original);
 insert into public.student_activity_progress(user_id,unit_key,activity_type,latest_attempt_id,best_attempt_id,score,verified) values(u,k,'flashcards',f,f,50,true);
 perform public.save_student_unit_draft_owned_v1(u,k,1,gen_random_uuid(),jsonb_build_object('states',jsonb_build_object('flashcards',changed)));
 if (select private.student_activity_attempt_board_v1(t)::text from private.student_activity_attempts t where t.id=f) is distinct from original::text then raise exception 'original flashcards no longer gradeable';end if;
 if (select state_data::text from public.student_activity_state where user_id=u) is distinct from changed::text then raise exception 'clock did not roundtrip';end if;
 if private.expand_flashcard_checkpoint_v1(private.pack_flashcard_checkpoint_v1(old_format))::text is distinct from old_format::text then raise exception 'historical viewed card order lost';end if;
 if private.pack_flashcard_checkpoint_v1(original||'{"future":true}') is distinct from null then raise exception 'unknown card fields not held inline';end if;
 if private.pack_flashcard_checkpoint_v1(original||'{"attemptsByCard":{"custom":21}}') is distinct from null then raise exception 'unexpected card identifiers lost';end if;
end $test$;
rollback;
