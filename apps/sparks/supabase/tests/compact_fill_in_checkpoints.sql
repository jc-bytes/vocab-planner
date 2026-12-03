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


-- One selected word exactly matches the assigned edition. A historical variant
-- is intentionally kept verbatim at its original shuffled position.
update private.class_material_versions set student_content='{"words":[{"word":"Cell","definition":"Grid"},{"word":"Row","definition":"Across"}]}'
where id=md5('shared-board-edition')::uuid;
do $test$
declare u uuid:=md5('shared-board-student')::uuid; a uuid:=md5('shared-board-assignment')::uuid; k text:='assignment:'||a; original jsonb:=
'{"currentIndex":0,"score":0,"attempts":2,"shuffledWords":[{"word":"Old term","definition":"Unpublished wording"},{"word":"Row","definition":"Across"}]}';
  changed jsonb:=jsonb_set(original,'{currentIndex}','1'); c jsonb; r private.student_activity_state;
begin
 perform set_config('request.jwt.claim.sub',u::text,true);
 perform public.save_student_unit_draft_owned_v1(u,k,0,gen_random_uuid(),jsonb_build_object('states',jsonb_build_object('fill-in-blank',original)));
 select * into strict r from private.student_activity_state where user_id=u and unit_key=k;
 if (r.checkpoint_parts).fill_in is not distinct from null or (r.checkpoint_parts).fill_in.word_slots<>array[-1,1]::smallint[] or r.state_data<>'{}' then raise exception 'Unexpected fill-in storage';end if;
 if (select state_data::text from public.student_activity_state where user_id=u) is distinct from original::text then raise exception 'Changed shuffled word or wording';end if;
 perform public.save_student_unit_draft_owned_v1(u,k,1,gen_random_uuid(),jsonb_build_object('states',jsonb_build_object('fill-in-blank',changed)));
 c:=public.save_student_unit_draft_owned_v1(u,k,1,gen_random_uuid(),jsonb_build_object('states',jsonb_build_object('fill-in-blank',original||'{"attempts":3}')));
 if c->>'status'<>'conflict' or (c#>'{work,states,fill-in-blank}')::text<>changed::text or
  (c#>'{conflicts,0,work,states,fill-in-blank}')::text<>(original||'{"attempts":3}')::text then raise exception 'Both fills not recoverable';end if;
 update private.class_material_versions set student_content=jsonb_set(student_content,'{words,1,word}','"Changed"') where id=r.checkpoint_edition;
 if (select state_data::text from public.student_activity_state where user_id=u) is distinct from changed::text then raise exception 'Edition correction changed old work';end if;
 if private.pack_fill_in_checkpoint_v1(original||'{"future":1}','[{"word":"Row","definition":"Across"}]') is distinct from null then raise exception 'Future fields discarded';end if;
end $test$;
rollback;
