-- Run with psql on a disposable test DB stopped at the PREVIOUS app migration.
-- The DB must already contain at least one feedback row (e.g. a grading fixture).
-- The explicit migration path is supplied by the test runner to psql.
\set ON_ERROR_STOP on
do $$ begin
 if current_database() !~ '(test|rehearsal|validation)' or to_regclass('private.student_feedback_past_revisions') is not null then
  raise exception 'Requires a disposable pre-migration feedback test database.';
 end if;
 if not exists(select 1 from private.student_assignment_feedback) then raise exception 'Seed at least one authentic review first.'; end if;
end $$;
create temp table example as select * from private.student_assignment_feedback limit 1;
insert into private.student_assignment_feedback
 select school_id,assignment_id,student_id,k,'Current '||k,'unreviewed',null,2,updated_by,timestamptz '2026-12-02 18:33:31+00'
 from example cross join (values ('backfill_missing'),('backfill_differs'),('backfill_rich'),('backfill_zone')) kinds(k);
set timezone='America/Panama';
insert into private.student_assignment_feedback_history
 select school_id,assignment_id,student_id,activity_type,revision,
 case activity_type when 'backfill_differs' then private.student_feedback_json_v1(c)||'{"note":"Different at publication"}'
  when 'backfill_rich' then private.student_feedback_json_v1(c)||'{"newImportedField":[3,null,4]}'
  else private.student_feedback_json_v1(c)||'{"authorName":"Former name"}' end
 from private.student_assignment_feedback c where activity_type like 'backfill_%' and activity_type<>'backfill_missing';
insert into private.student_assignment_feedback_history
 select school_id,assignment_id,student_id,'backfill_orphan',7,'["unrecognized",{}]'::jsonb from example
 union all select school_id,assignment_id,student_id,'backfill_orphan',8,'{"authorName":"Imported","revision":"non-integer"}' from example;
reset timezone;
create temp table before_history as table private.student_assignment_feedback_history;
create temp table before_current as select private.student_feedback_json_v1(c) j from private.student_assignment_feedback c;
\i :feedback_migration
do $$ begin
 if exists((table before_history except all table private.student_assignment_feedback_history)
  union all (table private.student_assignment_feedback_history except all table before_history))
 then raise exception 'Previous history changed.'; end if;
 if exists((table before_current except all select private.student_feedback_json_v1(c) from private.student_assignment_feedback c)
  union all (select private.student_feedback_json_v1(c) from private.student_assignment_feedback c except all table before_current))
 then raise exception 'Previous current records changed.'; end if;
 if not exists(select 1 from private.student_assignment_feedback where activity_type='backfill_zone' and history_author_name='Former name' and history_time_text like '%-05:00')
 then raise exception 'Old spelling was lost.'; end if;
 if exists(select 1 from private.student_assignment_feedback_history where activity_type='backfill_missing')
 then raise exception 'Invented previously absent history.'; end if;
 if exists(select 1 from private.student_assignment_feedback where activity_type='backfill_orphan')
 then raise exception 'Invented a current review.'; end if;
 if (select count(*) from private.student_feedback_past_revisions where activity_type in ('backfill_rich','backfill_orphan') and record is not null)<>3
 then raise exception 'Opaque or extended history was not preserved.'; end if;
 if exists(select 1 from private.student_feedback_past_revisions h join private.student_assignment_feedback c using(assignment_id,student_id,activity_type,revision)
  where c.history_author_name is not null) then raise exception 'Duplicate revision retained.'; end if;
end $$;
select jsonb_build_object('same_current_and_history',true,'missing_current_preserved',true,'missing_history_preserved',true,
 'differing_history_preserved',true,'frozen_old_names_and_zones',true,'opaque_history_preserved',true,'no_duplicate_revisions',true);
