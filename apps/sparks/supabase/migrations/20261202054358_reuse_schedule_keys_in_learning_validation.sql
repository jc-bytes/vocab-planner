-- originalOutcomes is indexed by the attempt's immutable schedule. The word ID
-- for an answer or correction is already present at that position. Upgrade old
-- checkpoint caches in memory on their next append, retaining every score.
do $migration$
declare
    definition text := pg_get_functiondef('private.learning_evaluate_incremental_v1(jsonb,jsonb,jsonb,integer,uuid,boolean,jsonb)'::regprocedure);
    patch record;
begin
    for patch in select * from (values
        ($old$previous->>'version' is distinct from '1'$old$,
         $new$coalesce(previous->>'version','') not in ('1','2')$new$, 1),
        ($old$when value='null'::jsonb then null::jsonb else value end order by ordinality$old$,
         $new$when value='null'::jsonb then null::jsonb when previous->>'version'='1' then value-'wordId' else value end order by ordinality$new$, 1),
        ($old$outcome||jsonb_build_object('wordId',opportunity->>'wordId')$old$,
         'outcome', 2),
        ($old$word_map->(original_outcomes[opportunity_index]->>'wordId')$old$,
         $new$word_map->(schedule->(opportunity_index-1)->>'wordId')$new$, 1),
        ($old$opportunity_id:=schedule->(score_index-1)->>'id';$old$,
         $new$opportunity:=schedule->(score_index-1);opportunity_id:=opportunity->>'id';$new$, 1),
        ($old$outcome->>'wordId'$old$, $new$opportunity->>'wordId'$new$, 2),
        ($old$jsonb_build_object('version',1,'originalOutcomes'$old$,
         $new$jsonb_build_object('version',2,'originalOutcomes'$new$, 1)
    ) changes(original,replacement,expected)
    loop
        if cardinality(string_to_array(definition,patch.original)) <> patch.expected + 1 then
            raise exception 'Unexpected learning validation definition near %',patch.original;
        end if;
        definition := replace(definition,patch.original,patch.replacement);
    end loop;
    execute definition;
end;
$migration$;
