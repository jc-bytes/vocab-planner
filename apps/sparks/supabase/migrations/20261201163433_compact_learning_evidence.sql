begin;
set local lock_timeout = '2s';

-- The preceding NOT VALID constraint already checks all concurrent inserts.
-- VALIDATE permits writes during the historical scan and stops on any mismatch.
alter table private.learning_result_evidence
    validate constraint learning_evidence_bytes_match_payload;

-- Change only the evidence projections in the installed v1 routines. Keep their
-- remaining authorization, reward, ordering and replay rules and their ACLs.
do $migration$
declare
    patch record;
    definition text;
begin
    for patch in select * from (values
        ('private.learning_checkpoint_v1(uuid,uuid,text)'::regprocedure,
         'opportunity_id,event,canonical_bytes,prefix_hash)',
         'opportunity_id,canonical_bytes,prefix_hash)'),
        ('private.learning_checkpoint_v1(uuid,uuid,text)'::regprocedure,
         $old$event->>'opportunityId',event,convert_to(encoded,'UTF8'),prefix)$old$,
         $new$event->>'opportunityId',convert_to(encoded,'UTF8'),prefix)$new$),
        ('private.learning_reading_projection_v1(private.learning_result_attempts,private.learning_result_tasks,jsonb,private.learning_result_writing_revisions)'::regprocedure,
         'select e.event into event from private.learning_result_evidence e',
         $new$select convert_from(e.canonical_bytes,'UTF8')::jsonb into event from private.learning_result_evidence e$new$),
        ('private.learning_read_v1(uuid,text,uuid)'::regprocedure,
         'select e.sequence,e.event from private.learning_result_evidence e',
         $new$select e.sequence,convert_from(e.canonical_bytes,'UTF8')::jsonb as event from private.learning_result_evidence e$new$)
    ) changes(routine, original, replacement)
    loop
        definition := pg_get_functiondef(patch.routine);
        if cardinality(string_to_array(definition, patch.original)) <> 2 then
            raise exception 'Expected one evidence projection in %', patch.routine;
        end if;
        execute replace(definition, patch.original, patch.replacement);
    end loop;
end;
$migration$;

-- Existing rows keep the exact byte stream used for their original prefix hash.
-- The original 16 KiB CHECK remains attached to canonical_bytes.
alter table private.learning_result_evidence drop column event;

commit;
