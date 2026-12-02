-- Run on a local migrated Sparks database. All fixtures and writes roll back.
begin;
create function pg_temp.expect_draft(ok boolean, label text) returns void language plpgsql as $$
begin if ok is distinct from true then raise exception 'Draft regression: %',label; end if; end;
$$;

do $seed$
declare
    teacher uuid:=gen_random_uuid(); student uuid:=gen_random_uuid(); school uuid:=gen_random_uuid();
    subject uuid:=gen_random_uuid(); classroom uuid:=gen_random_uuid(); material uuid:=gen_random_uuid();
    assignment uuid:=gen_random_uuid(); vocab text:='unit-draft-'||material; actor uuid; email text; ticket uuid;
    words jsonb:='[{"word":"cell","definition":"One grid position"},{"word":"row","definition":"Across a grid"},{"word":"column","definition":"Down a grid"},{"word":"sheet","definition":"A grid document"}]';
begin
    foreach actor in array array[teacher,student] loop
        email:=actor::text||'@example.invalid'; ticket:=gen_random_uuid();
        insert into private.auth_user_provisioning_tickets(email,token,expires_at) values(email,ticket,now()+interval '5 minutes');
        insert into auth.users(id,email,email_confirmed_at,raw_user_meta_data)
            values(actor,email,now(),jsonb_build_object('provisioning_token',ticket));
    end loop;
    insert into public.schools(id,name) values(school,'Draft test');
    insert into public.school_memberships(school_id,user_id) values(school,student),(school,teacher);
    insert into public.school_member_roles(school_id,user_id,role) values(school,student,'student'),(school,teacher,'school_admin'),(school,teacher,'teacher');
    insert into public.school_academic_years(school_id,year,label) values(school,2026,'2026');
    insert into public.teacher_subjects(id,owner_id,school_id,name) values(subject,teacher,school,'Technology');
    insert into public.teaching_classes(id,owner_id,school_id,subject_id,name,school_year) values(classroom,teacher,school,subject,'Draft class',2026);
    insert into public.class_memberships(class_id,student_id) values(classroom,student);
    insert into public.vocabularies(id,owner_id,school_id,teacher_subject_id,words) values(vocab,teacher,school,subject,words);
    insert into private.class_material_versions(id,owner_id,school_id,vocabulary_id,student_content,assessment_key)
        values(material,teacher,school,vocab,jsonb_build_object('words',words,'activitySettings','{"requiredActivities":["flashcards","quiz"]}'::jsonb),'{}');
    insert into public.class_assignments(id,owner_id,school_id,class_id,version_id,title,kind,release_at,publication_key)
        values(assignment,teacher,school,classroom,material,'Original title','vocabulary',now()-interval '1 hour',gen_random_uuid());
    perform set_config('draft.student',student::text,true),set_config('draft.teacher',teacher::text,true),
        set_config('draft.school',school::text,true),set_config('draft.classroom',classroom::text,true),
        set_config('draft.assignment',assignment::text,true),set_config('draft.unit','assignment:'||assignment,true),
        set_config('draft.vocab',vocab,true);
end;
$seed$;

set local role authenticated;
do $first_save$
declare u uuid:=current_setting('draft.student')::uuid; k text:=current_setting('draft.unit'); r jsonb; work jsonb:='{"notes":"first","states":{"quiz":{"question":1},"matching":{"pair":1}}}';
begin
    perform set_config('request.jwt.claim.sub',u::text,true);
    r:=public.read_student_unit_draft_owned_v1(u,k);
    perform pg_temp.expect_draft(r->>'revision'='0' and r#>>'{context,unitName}'='Original title' and r->'work'='{"states":{}}','new unit context');
    r:=public.save_student_unit_draft_owned_v1(u,k,0,gen_random_uuid(),work);
    perform pg_temp.expect_draft(r->>'revision'='1' and r->'work'=work,'first save');
end;
$first_save$;

reset role;
do $history$
declare u uuid:=current_setting('draft.student')::uuid; k text:=current_setting('draft.unit');
    metadata jsonb:='{"unitId":"historical-route","unitName":"historical-echo","grade":"8","trimester":"3","subjectSlug":"assignment","schoolYear":"2026"}';
    hash text:=private.student_progress_event_hash('unit-work-v2',jsonb_build_object('unitKey',k,'unitContext','{}'::jsonb,'workPatch','{}'::jsonb));
begin
    update public.student_unit_progress set work_data=work_data||metadata where user_id=u and unit_key=k;
    insert into public.student_activity_progress(user_id,unit_key,activity_type,score,is_complete,verified,plays)
        values(u,k,'flashcards',100,true,true,1);
    perform private.store_student_progress_event_receipt(u,'old-unit-compact','unit-work-v2',hash,'{"saved":true}');
    perform private.store_student_progress_event_receipt(u,'old-unit-full-reply','unit-work-v2',hash,'{"oldFullReply":true}');
    perform set_config('draft.historical_metadata',metadata::text,true);
end;
$history$;

set local role authenticated;
do $exercise$
declare u uuid:=current_setting('draft.student')::uuid; k text:=current_setting('draft.unit');
    teacher uuid:=current_setting('draft.teacher')::uuid; a uuid:=gen_random_uuid(); b uuid:=gen_random_uuid(); late uuid;
    r jsonb; original jsonb; draft_a jsonb; draft_b jsonb; draft_c jsonb; old jsonb; frozen uuid;
begin
    perform set_config('request.jwt.claim.sub',u::text,true);
    frozen:=(public.start_student_activity_attempt_owned_v1(u,k,current_setting('draft.vocab'),'quiz')->>'attemptId')::uuid;
    perform public.submit_student_activity_progress_owned_v1(u,gen_random_uuid()::text,k,'{}','quiz',0,false,true,
        '{"evidence":{"correctCount":0,"answeredCount":4,"totalCount":4}}','{}','{"question":4,"answers":[0,0,0,0]}','{}','test',true,frozen::text);
    perform set_config('draft.attempt',frozen::text,true);
    original:=public.read_student_unit_draft_owned_v1(u,k);
    draft_a:=(original->'work')||'{"notes":"A","states":{"quiz":{"question":6},"matching":{"pair":1}}}';
    draft_b:=(original->'work')||'{"notes":"B","states":{"quiz":{"question":9},"matching":{"pair":1}}}';
    draft_c:=draft_a||'{"notes":"C"}';
    r:=public.save_student_unit_draft_owned_v1(u,k,1,a,draft_a||'{"unitName":"forged","scores":{"quiz":100},"grade":"1000","_draftSync":{"localId":"ignored"}}');
    perform pg_temp.expect_draft(r->>'revision'='2' and r->'work'=draft_a and r#>>'{context,unitName}'='Original title','metadata stays server owned');
    r:=public.save_student_unit_draft_owned_v1(u,k,1,a,draft_a);
    perform pg_temp.expect_draft(r->>'status'='unchanged' and r->>'revision'='2','immediate retry');
    r:=public.save_student_unit_draft_owned_v1(u,k,1,b,draft_b);
    perform pg_temp.expect_draft(r->>'status'='conflict' and r->'work'=draft_a and r#>'{conflicts,0,work}'=draft_b,'both versions retained');
    perform pg_temp.expect_draft(public.save_student_unit_draft_owned_v1(u,k,1,b,draft_b)=r,'conflict retry');
    begin
        perform public.save_student_unit_draft_owned_v1(u,k,1,b,draft_c);
        raise exception 'different request under same branch succeeded'; exception when invalid_parameter_value then null;
    end;
    perform public.save_student_unit_draft_owned_v1(u,k,2,gen_random_uuid(),draft_c);
    r:=public.resolve_student_unit_draft_owned_v1(u,k,b,2,'mine');
    perform pg_temp.expect_draft(r->>'status'='needs_refresh' and r->'work'=draft_c and r#>'{conflicts,0,work}'=draft_b,'third writer survives stale selection');
    r:=public.resolve_student_unit_draft_owned_v1(u,k,b,3,'mine');
    perform pg_temp.expect_draft(r->>'revision'='4' and r->'work'=draft_b and r->'conflicts'='[]','refreshed selection');
    r:=public.save_student_unit_draft_owned_v1(u,k,1,b,draft_b);
    perform pg_temp.expect_draft(r->>'status'='already_resolved' and r->'conflicts'='[]','resolved conflict never reopens');
    r:=public.save_student_unit_draft_owned_v1(u,k,1,a,draft_a);
    perform pg_temp.expect_draft(r->>'status'='conflict' and r->'work'=draft_b and r#>'{conflicts,0,work}'=draft_a,'lost old acknowledgement');
    perform pg_temp.expect_draft(public.save_student_unit_draft_owned_v1(u,k,1,a,draft_a)=r,'bounded late retry');
    r:=public.resolve_student_unit_draft_owned_v1(u,k,a,4,'current');
    perform pg_temp.expect_draft(r->>'revision'='4' and r->'work'=draft_b,'keep current');
    r:=public.sync_student_unit_work_owned_v1(u,'old-unit-compact',k,'{}','{}');
    perform pg_temp.expect_draft(r#>>'{unit,notes}'='B' and not r ? 'draftRecovery','existing compact acknowledgment');
    r:=public.sync_student_unit_work_owned_v1(u,'old-unit-full-reply',k,'{}','{}');
    perform pg_temp.expect_draft(r='{"oldFullReply":true}','existing full acknowledgment');
    begin
        perform public.sync_student_unit_work_owned_v1(u,'old-unit-compact',k,'{}','{"unexpected":true}');
        raise exception 'prior receipt accepted different request';
    exception when raise_exception then if sqlerrm not like '%already used for a different request%' then raise; end if; end;
    old:='{"states":{"quiz":{"question":2}},"unitName":"wrong","_draftSync":{"localId":"ignored"}}';
    r:=public.sync_student_unit_work_owned_v1(u,'unit-work:fallback-1',k,'{"unitName":"wrong"}',old);
    late:=(r#>>'{draftRecovery,editId}')::uuid;
    perform pg_temp.expect_draft(r#>>'{draftRecovery,status}'='conflict' and r#>>'{unit,states,quiz,question}'='9','unknown legacy patch cannot overwrite');
    perform pg_temp.expect_draft(public.sync_student_unit_work_v2('unit-work:fallback-1',k,'{"unitName":"wrong"}',old)=r,'both legacy endpoints share stable retry id');
    r:=public.read_student_unit_draft_owned_v1(u,k);
    perform pg_temp.expect_draft(r#>>'{conflicts,0,work,states,matching,pair}'='1' and r#>>'{conflicts,0,work,notes}'='B'
        and r#>>'{conflicts,0,work,states,quiz,question}'='2','partial old patch retains omitted partner fields');
    r:=public.resolve_student_unit_draft_owned_v1(u,k,late,4,'mine');
    perform pg_temp.expect_draft(r->>'revision'='5','legacy alternative applied');
    begin perform public.save_student_unit_draft_owned_v1(u,k,100,gen_random_uuid(),draft_a); raise exception 'future base accepted'; exception when invalid_parameter_value then null; end;
    begin perform public.save_student_unit_draft_owned_v1(u,k,5,gen_random_uuid(),'{"notes":"partial"}'); raise exception 'incomplete full draft accepted'; exception when invalid_parameter_value then null; end;
    begin perform public.save_student_unit_draft_owned_v1(u,k,5,gen_random_uuid(),'{"states":{"quiz":42}}'); raise exception 'invalid checkpoint accepted'; exception when invalid_parameter_value then null; end;
    begin perform public.read_student_unit_draft_owned_v1(teacher,k); raise exception 'wrong owner read'; exception when insufficient_privilege then null; end;
    begin perform public.resolve_student_unit_draft_owned_v1(teacher,k,late,5,'current'); raise exception 'wrong owner selected'; exception when insufficient_privilege then null; end;
    begin perform public.save_student_unit_draft_owned_v1(teacher,k,5,gen_random_uuid(),draft_a); raise exception 'wrong owner saved'; exception when insufficient_privilege then null; end;
    begin perform 1 from private.student_unit_draft_conflicts; raise exception 'student can query private branches'; exception when insufficient_privilege then null; end;
end;
$exercise$;

do $teacher_check$
declare teacher uuid:=current_setting('draft.teacher')::uuid; student uuid:=current_setting('draft.student')::uuid;
    school uuid:=current_setting('draft.school')::uuid; assignment uuid:=current_setting('draft.assignment')::uuid;
    book jsonb; attempts jsonb; grade jsonb;
begin
    perform set_config('request.jwt.claim.sub',teacher::text,true);
    perform public.teacher_set_assignment_grading_v1(school,assignment,'{"enabled":true,"maxPoints":80,"bonusPerActivity":0,"bonusCap":0,"capAtMaxPoints":true}',0,teacher);
    book:=public.teacher_class_gradebook_v1(school,current_setting('draft.classroom')::uuid,current_date-1,current_date+1);
    select g into strict grade from jsonb_array_elements(book->'students') s cross join jsonb_array_elements(s->'grades') g
        where s->>'studentId'=student::text and g->>'assignmentId'=assignment::text;
    attempts:=public.teacher_student_attempts_v1(school,student,assignment,'quiz',0,10);
    perform pg_temp.expect_draft((grade->>'earnedPoints')::numeric=40 and attempts->>'total'='1'
        and attempts#>>'{attempts,0,attemptId}'=current_setting('draft.attempt')
        and attempts#>'{attempts,0,state}'='{"question":4,"answers":[0,0,0,0]}','grade and original finished answers');
end;
$teacher_check$;
reset role;
do $verify$
declare u uuid:=current_setting('draft.student')::uuid; k text:=current_setting('draft.unit'); unit public.student_unit_progress;
begin
    select * into strict unit from public.student_unit_progress p where p.user_id=u and p.unit_key=k;
    perform pg_temp.expect_draft(unit.work_data @> current_setting('draft.historical_metadata')::jsonb and not (unit.work_data ? '_draftSync') and unit.draft_revision=5,'retained historical metadata');
    perform pg_temp.expect_draft((select count(*)=2 from public.student_activity_state where user_id=u and unit_key=k),'existing checkpoint containers');
    perform pg_temp.expect_draft((select count(*)=2 from private.student_progress_event_receipts where user_id=u and operation='unit-work-v2'),'no receipts added by normal or bridged draft saves');
    perform pg_temp.expect_draft((select count(*)=3 and bool_and(candidate is null) from private.student_unit_draft_conflicts where user_id=u and unit_key=k),'resolved keys contain no duplicate student answers');
    perform pg_temp.expect_draft(not has_function_privilege('anon','public.save_student_unit_draft_owned_v1(uuid,text,bigint,uuid,jsonb)','execute')
        and not has_function_privilege('authenticated','private.apply_unit_draft_v1(public.student_unit_progress,uuid,jsonb)','execute'),'function grants');
    update public.class_assignments set withdrawn=true where id=current_setting('draft.assignment')::uuid;
end;
$verify$;
set local role authenticated;
do $withdrawn$ declare u uuid:=current_setting('draft.student')::uuid; begin
    perform set_config('request.jwt.claim.sub',u::text,true);
    begin perform public.read_student_unit_draft_owned_v1(u,current_setting('draft.unit')); raise exception 'withdrawn unit readable'; exception when insufficient_privilege then null; end;
end; $withdrawn$;
rollback;
