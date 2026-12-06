-- Share the eligibility rule between the account snapshot and the locked claim.
begin;

create function private.can_claim_student_welcome_bonus_v1(wallet public.student_progress_summary)
returns boolean
language sql
stable
set search_path = ''
as $$
    select wallet.coins = 0
       and wallet.gift_coins = 0
       and wallet.total_coins_earned = 0
       and wallet.total_coins_spent = 0
       and wallet.total_coins_gifted = 0
       and not exists (
           select from private.coin_welcome_recipients where user_id = wallet.user_id
       );
$$;

revoke all on function private.can_claim_student_welcome_bonus_v1(public.student_progress_summary)
    from public, anon, authenticated;

CREATE OR REPLACE FUNCTION private.claim_student_welcome_bonus_v2(p_event_id text, p_client_id text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
    current_user_id uuid := auth.uid();
    event_id text := left(trim(coalesce(p_event_id, '')), 240);
    request_data jsonb := jsonb_build_object('clientId', coalesce(p_client_id, ''));
    request_hash text;
    cached_response jsonb;
    response_data jsonb;
    summary_row public.student_progress_summary;
    eligible boolean;
begin
    if current_user_id is null then raise exception 'You must be signed in to claim welcome coins.'; end if;
    if event_id = '' or length(event_id) < 8 then raise exception 'A unique client event ID is required.'; end if;
    request_hash := private.student_progress_event_hash('welcome-bonus-v2', request_data);
    perform pg_advisory_xact_lock(hashtextextended(current_user_id::text || ':' || event_id, 0));
    cached_response := private.get_student_progress_event_receipt(
        current_user_id, event_id, 'welcome-bonus-v2', request_hash
    );
    if cached_response is not null then return cached_response; end if;
    summary_row := private.ensure_student_progress_summary_v3(current_user_id);
    eligible := private.can_claim_student_welcome_bonus_v1(summary_row);
    if eligible then
        perform private.record_coin_action_v1(current_user_id,left('welcome:'||event_id,240),is_welcome=>true);
        update public.student_progress_summary
        set coins = 100, total_coins_earned = 100,
            version = version + 1, updated_at = now()
        where user_id = current_user_id;
    end if;
    response_data := private.student_progress_wallet_v3(current_user_id);
    return private.store_student_progress_event_receipt(
        current_user_id, event_id, 'welcome-bonus-v2', request_hash, response_data
    );
end;
$function$;

CREATE OR REPLACE FUNCTION private.student_progress_snapshot_v2(p_user_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
    with activity_groups as (
        select progress.user_id, progress.unit_key,
            jsonb_object_agg(progress.activity_type, jsonb_strip_nulls(jsonb_build_object(
                'score', progress.score,
                'details', progress.details,
                'isComplete', progress.is_complete,
                'plays', progress.plays,
                'totalEarned', progress.total_earned,
                'accuracy', progress.accuracy,
                'bestAccuracy', progress.best_accuracy,
                'lifetimeCorrect', progress.lifetime_correct,
                'lifetimeAttempted', progress.lifetime_attempted,
                'lifetimeAccuracy', case when progress.lifetime_attempted > 0
                    then round(100 * progress.lifetime_correct::numeric / progress.lifetime_attempted, 2) end,
                'finishedRuns', progress.finished_runs,
                'masteredRuns', progress.mastered_runs,
                'verified', progress.verified,
                'attemptId', progress.attempt_id,
                'bestAttemptId', progress.best_attempt_id,
                'latestAttemptId', progress.latest_attempt_id,
                'bestAttempt', private.student_activity_attempt_json(best_attempt),
                'latestAttempt', private.student_activity_attempt_json(latest_attempt),
                'lastPlayed', progress.last_played,
                'updatedAt', progress.updated_at
            )) order by progress.activity_type) as scores
        from public.student_activity_progress progress
        left join private.student_activity_attempts best_attempt on best_attempt.id = progress.best_attempt_id
        left join private.student_activity_attempts latest_attempt on latest_attempt.id = progress.latest_attempt_id
        where progress.user_id = p_user_id and private.can_read_student_assignment(progress.assignment_id,progress.user_id)
        group by progress.user_id, progress.unit_key
    ), state_groups as (
        select state.user_id, state.unit_key,
            jsonb_object_agg(state.activity_type, state.state_data order by state.activity_type) as states
        from public.student_activity_state state
        where state.user_id = p_user_id and private.can_read_student_assignment(state.assignment_id,state.user_id)
        group by state.user_id, state.unit_key
    ), unit_snapshot as (
        select coalesce(jsonb_object_agg(unit.unit_key,
            unit.work_data || jsonb_strip_nulls(jsonb_build_object(
                'unitId', unit.unit_id, 'unitName', unit.unit_name,
                'subjectSlug', unit.subject_slug, 'trimester', unit.trimester,
                'schoolYear', unit.school_year, 'grade', unit.grade,
                'scores', coalesce(activity.scores, '{}'::jsonb),
                'states', coalesce(state.states, '{}'::jsonb)
            )) order by unit.unit_key), '{}'::jsonb) as units
        from public.student_unit_progress unit
        left join activity_groups activity
          on activity.user_id = unit.user_id and activity.unit_key = unit.unit_key
        left join state_groups state
          on state.user_id = unit.user_id and state.unit_key = unit.unit_key
        where unit.user_id = p_user_id and private.can_read_student_assignment(unit.assignment_id,unit.user_id)
    )
    select (jsonb_build_object(
        'userId', summary.user_id,
        'studentProfile', private.student_profile_json(summary.user_id),
        'units', unit_snapshot.units,
        'coins', summary.coins,
        'coinData', private.student_wallet_coin_data_v1(summary),
        'canClaimWelcomeBonus', case when auth.uid() = p_user_id
            then private.can_claim_student_welcome_bonus_v1(summary) end,
        'totalXp', summary.total_xp,
        'version', summary.version,
        'createdAt', summary.created_at,
        'updatedAt', summary.updated_at
    ) - case when auth.uid()=p_user_id then array[]::text[] else array['coins','coinData','canClaimWelcomeBonus','totalXp','version','updatedAt'] end)
    from public.student_progress_summary summary
    cross join unit_snapshot
    where summary.user_id = p_user_id and (auth.uid()=p_user_id or private.owns_student_membership(p_user_id));
$function$;

commit;
