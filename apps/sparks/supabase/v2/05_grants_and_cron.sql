-- Sparks v2 Least-Privilege Grants & Nightly Ephemeral Prune Schedule
-- Locks down internal helpers and exposes only authenticated v2_* RPCs + read views.

begin;

revoke all on schema sparks from public, anon, authenticated;
grant usage on schema sparks to authenticated, service_role;

-- Base tables stay locked behind RLS + SECURITY DEFINER RPCs.
revoke all on all tables in schema sparks from public, anon, authenticated;
grant all on all tables in schema sparks to service_role;
grant all on all sequences in schema sparks to service_role;

-- Revoke execute on all functions by default, then grant ONLY intended v2_* entry points.
revoke all on all functions in schema sparks from public, anon, authenticated;
grant execute on all functions in schema sparks to service_role;

grant execute on function
    sparks.v2_save_material(uuid, text, smallint, text, jsonb, integer, text, smallint[], text[], uuid, date, text, text, smallint, smallint),
    sparks.v2_publish_assignment(uuid[], bigint, jsonb, jsonb, text, timestamptz, timestamptz, timestamptz, uuid, jsonb, jsonb),
    sparks.v2_start_or_resume_session(uuid, text, uuid, jsonb),
    sparks.v2_save_session_checkpoint(uuid, text, uuid, uuid, integer, jsonb, integer),
    sparks.v2_complete_activity(uuid, text, uuid, uuid, smallint, smallint, smallint, smallint, integer, integer, smallint, smallint, boolean, boolean),
    sparks.v2_submit_written_response(uuid, uuid, uuid, jsonb, integer, text, integer),
    sparks.v2_save_teacher_feedback(uuid, uuid, text, smallint, text, integer, integer),
    sparks.v2_get_class_completion_board(uuid, integer, integer),
    sparks.v2_claim_welcome_bonus(),
    sparks.v2_start_arcade_minute(text, text, text),
    sparks.v2_recover_arcade_minute(text, text, text),
    sparks.v2_submit_arcade_score(text, integer, jsonb, uuid),
    sparks.v2_save_unit_work(uuid, uuid, integer, jsonb),
    sparks.v2_get_own_summary(),
    sparks.v2_get_student_dashboard(uuid),
    sparks.v2_set_late_override(bigint, boolean, text),
    sparks.v2_gift_coins(text, uuid, integer),
    sparks.v2_accept_gift_coins(text),
    sparks.v2_publish_assignment_grades(uuid, jsonb, jsonb),
    sparks.v2_list_feedback_history(uuid, uuid, text)
to authenticated;

-- Mark read views security_invoker = false only where intentional, or grant SELECT cleanly
-- with row-level filtering. For now keep views restricted to service_role until RLS policies
-- are added per view, while authenticated callers use the authorized v2_* RPCs.
grant select on
    sparks.v_profiles,
    sparks.v_teacher_subjects,
    sparks.v_teaching_classes,
    sparks.v_vocabularies,
    sparks.v_weekly_sparks,
    sparks.v_class_assignments,
    sparks.v_class_assignment_responses,
    sparks.v_scores,
    sparks.v_teacher_group_pair_restrictions,
    sparks.v_export_logs
to service_role;

-- Expose sparks schema to PostgREST (preserving public and graphql_public).
do $$
begin
    if exists (select 1 from pg_roles where rolname = 'authenticator') then
        execute 'alter role authenticator set pgrst.db_schemas = ''public, graphql_public, sparks''';
    end if;
end $$;

commit;

notify pgrst, 'reload config';
notify pgrst, 'reload schema';
