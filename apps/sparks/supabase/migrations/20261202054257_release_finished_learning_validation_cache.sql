-- Keep incremental scoring state until the terminal result and rewards commit.
-- Both ranked and practice attempts already advance the bridge revision. Release
-- their cache in that same row update, after its final use. Result, evidence and
-- recovery state retain their separate lifetimes.
do $migration$
declare
    definition text := pg_get_functiondef('private.apply_learning_progress_rewards_v1(uuid,bigint)'::regprocedure);
    bridge_update text := 'update private.learning_result_attempts set bridge_revision=p_accepted_revision';
    cache_assignment text := $set$,accepted_validation=case
        when result.validation_status='validated' and result.full_task_finished_at is not null then null
        else accepted_validation end$set$;
begin
    if cardinality(string_to_array(definition,bridge_update)) <> 3 then
        raise exception 'Expected one practice and one ranked learning bridge update';
    end if;
    execute replace(definition,bridge_update,bridge_update||cache_assignment);
end;
$migration$;
