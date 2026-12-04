-- Store the current wallet counters as integers. The wallet RPCs and progress
-- broadcasts still emit the existing JSON shape, and old receipts stay intact.
begin;

alter table public.student_progress_summary
    add column gift_coins integer not null default 0 check (gift_coins >= 0),
    add column total_coins_earned integer not null default 0 check (total_coins_earned >= 0),
    add column total_coins_spent integer not null default 0 check (total_coins_spent >= 0),
    add column total_coins_gifted integer not null default 0 check (total_coins_gifted >= 0);

-- Carry forward the balance used by the existing spend and reward functions.
-- This structural backfill is not a new save and must not broadcast or touch
-- the last-save timestamp. ALTER TABLE keeps the migration isolated from writers.
alter table public.student_progress_summary
    disable trigger set_student_progress_summary_updated_at,
    disable trigger broadcast_student_progress_summary_v2;

create temporary table wallet_counter_backfill on commit drop as
select user_id, private.normalize_coin_data(coin_data) as wallet
from public.student_progress_summary;

create function private.student_wallet_coin_data_v1(summary public.student_progress_summary)
returns jsonb
language sql immutable strict
set search_path = ''
as $function$
    select jsonb_build_object(
        'balance', summary.coins,
        'giftCoins', summary.gift_coins,
        'totalEarned', summary.total_coins_earned,
        'totalSpent', summary.total_coins_spent,
        'totalGifted', summary.total_coins_gifted
    );
$function$;
revoke all on function private.student_wallet_coin_data_v1(public.student_progress_summary)
    from public, anon;
grant execute on function private.student_wallet_coin_data_v1(public.student_progress_summary)
    to authenticated, service_role;

CREATE OR REPLACE FUNCTION public.get_own_student_progress_summary_v2()
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
    select jsonb_build_object(
        'userId', summary.user_id,
        'totalXp', summary.total_xp,
        'coins', summary.coins,
        'coinData', private.student_wallet_coin_data_v1(summary),
        'version', summary.version,
        'updatedAt', summary.updated_at
    )
    from public.student_progress_summary summary
    where summary.user_id = (select auth.uid());
$function$;

CREATE OR REPLACE FUNCTION private.student_progress_wallet_v3(p_user_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
    select jsonb_build_object(
        'userId', summary.user_id,
        'version', summary.version,
        'totalXp', summary.total_xp,
        'coins', summary.coins,
        'coinData', private.student_wallet_coin_data_v1(summary),
        'updatedAt', summary.updated_at
    )
    from public.student_progress_summary summary
    where summary.user_id = p_user_id;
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
        'coinHistory', coalesce((select jsonb_agg(jsonb_build_object(
            'id', ledger.event_key, 'type', ledger.event_type, 'amount', ledger.amount,
            'source', ledger.source, 'description', ledger.description,
            'timestamp', ledger.created_at
        ) order by ledger.created_at) from (select * from private.wallet_entries
            where user_id = summary.user_id order by created_at desc limit 100) ledger), '[]'::jsonb),
        'totalXp', summary.total_xp,
        'version', summary.version,
        'createdAt', summary.created_at,
        'updatedAt', summary.updated_at
    ) - case when auth.uid()=p_user_id then array[]::text[] else array['coins','coinData','coinHistory','totalXp','version','updatedAt'] end)
    from public.student_progress_summary summary
    cross join unit_snapshot
    where summary.user_id = p_user_id and (auth.uid()=p_user_id or private.owns_student_membership(p_user_id));
$function$;

CREATE OR REPLACE FUNCTION private.student_progress_delta_v2(p_user_id uuid, p_unit_key text DEFAULT NULL::text, p_activity_type text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
    select jsonb_strip_nulls(jsonb_build_object(
        'userId', summary.user_id,
        'version', summary.version,
        'totalXp', summary.total_xp,
        'coins', summary.coins,
        'coinData', private.student_wallet_coin_data_v1(summary),
        'updatedAt', summary.updated_at,
        'activity', case when activity.user_id is null then null else jsonb_build_object(
            'unitKey', activity.unit_key,
            'activityType', activity.activity_type,
            'score', activity.score,
            'isComplete', activity.is_complete,
            'plays', activity.plays,
            'totalEarned', activity.total_earned,
            'accuracy', activity.accuracy,
            'bestAccuracy', activity.best_accuracy,
            'lifetimeCorrect', activity.lifetime_correct,
            'lifetimeAttempted', activity.lifetime_attempted,
            'lifetimeAccuracy', case when activity.lifetime_attempted > 0
                then round(100 * activity.lifetime_correct::numeric / activity.lifetime_attempted, 2) end,
            'finishedRuns', activity.finished_runs,
            'masteredRuns', activity.mastered_runs,
            'details', activity.details,
            'verified', activity.verified,
            'attemptId', activity.attempt_id,
            'bestAttemptId', activity.best_attempt_id,
            'latestAttemptId', activity.latest_attempt_id,
            'bestAttempt', private.student_activity_attempt_json(best_attempt),
            'latestAttempt', private.student_activity_attempt_json(latest_attempt),
            'lastPlayed', activity.last_played,
            'updatedAt', activity.updated_at
        ) end
    ))
    from public.student_progress_summary summary
    left join public.student_activity_progress activity
      on activity.user_id = summary.user_id
     and activity.unit_key = p_unit_key
     and activity.activity_type = p_activity_type
    left join private.student_activity_attempts best_attempt on best_attempt.id = activity.best_attempt_id
    left join private.student_activity_attempts latest_attempt on latest_attempt.id = activity.latest_attempt_id
    where summary.user_id = p_user_id;
$function$;

CREATE OR REPLACE FUNCTION private.student_unit_delta_v3(p_user_id uuid, p_unit_key text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
    select jsonb_build_object(
        'userId', summary.user_id,
        'version', summary.version,
        'totalXp', summary.total_xp,
        'coins', summary.coins,
        'coinData', private.student_wallet_coin_data_v1(summary),
        'updatedAt', summary.updated_at,
        'unit', unit.work_data || jsonb_strip_nulls(jsonb_build_object(
            'unitKey', unit.unit_key,
            'unitId', unit.unit_id,
            'unitName', unit.unit_name,
            'subjectSlug', unit.subject_slug,
            'trimester', unit.trimester,
            'schoolYear', unit.school_year,
            'grade', unit.grade,
            'states', coalesce((
                select jsonb_object_agg(state.activity_type, state.state_data order by state.activity_type)
                from public.student_activity_state state
                where state.user_id = unit.user_id and state.unit_key = unit.unit_key
            ), '{}'::jsonb)
        ))
    )
    from public.student_progress_summary summary
    join public.student_unit_progress unit
      on unit.user_id = summary.user_id and unit.unit_key = p_unit_key
    where summary.user_id = p_user_id;
$function$;

CREATE OR REPLACE FUNCTION private.list_student_progress_summaries_v1(p_limit integer DEFAULT 100, p_offset integer DEFAULT 0, p_grade integer DEFAULT NULL::integer, p_section text DEFAULT NULL::text, p_search text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
    page_size integer := least(greatest(coalesce(p_limit, 100), 1), 200);
    page_offset integer := greatest(coalesce(p_offset, 0), 0);
    section_filter text := nullif(upper(trim(coalesce(p_section, ''))), '');
    search_filter text := nullif(trim(coalesce(p_search, '')), '');
    result_data jsonb;
begin
    if not private.is_teacher() then
        raise exception 'Only teachers can list student progress.';
    end if;
    if p_grade is not null and p_grade not between 6 and 9 then
        raise exception 'Grade must be between 6 and 9.';
    end if;
    if section_filter is not null and section_filter !~ '^[A-Z]$' then
        raise exception 'Section must be one letter.';
    end if;

    with filtered as materialized (
        select
            profile.user_id,
            profile.role,
            profile.first_name,
            profile.last_name,
            profile.email,
            profile.grade_level,
            profile.section_letter,
            profile.must_change_password,
            profile.created_at as profile_created_at,
            profile.updated_at as profile_updated_at,
            summary.total_xp,
            summary.coins,
            private.student_wallet_coin_data_v1(summary) as coin_data,
            summary.version,
            summary.created_at as progress_created_at,
            summary.updated_at as progress_updated_at
        from public.profiles profile
        left join lateral (
            select coalesce(sum(p.total_earned),0)::bigint as coins, (select coalesce(sum(x.xp_amount),0) from public.student_xp_events x join public.class_assignments a on x.unit_key='assignment:'||a.id::text where x.user_id=profile.user_id and a.owner_id=auth.uid()) as total_xp,
              '{}'::jsonb as coin_data, 0::bigint as version, min(p.updated_at) as created_at, max(p.updated_at) as updated_at
            from public.student_activity_progress p where p.user_id=profile.user_id
              and private.can_read_student_assignment(p.assignment_id,p.user_id)
          ) summary on true
        where profile.role = 'student' and private.owns_student_membership(profile.user_id)
          and (p_grade is null or profile.grade_level = p_grade)
          and (section_filter is null or profile.section_letter = section_filter)
          and (
              search_filter is null
              or concat_ws(' ', profile.first_name, profile.last_name, profile.email::text)
                  ilike '%' || search_filter || '%'
          )
    ), paged as (
        select *
        from filtered
        order by grade_level nulls last,
                 section_letter nulls last,
                 last_name,
                 first_name,
                 user_id
        limit page_size
        offset page_offset
    )
    select jsonb_build_object(
        'items', coalesce((
            select jsonb_agg(jsonb_build_object(
                'id', item.user_id,
                'userId', item.user_id,
                'email', item.email,
                'role', item.role,
                'mustChangePassword', item.must_change_password,
                'studentProfile', jsonb_build_object(
                    'firstName', item.first_name,
                    'lastName', item.last_name,
                    'name', trim(concat_ws(' ', item.first_name, item.last_name)),
                    'email', item.email,
                    'grade', coalesce(item.grade_level::text, ''),
                    'group', coalesce(item.section_letter, '')
                ),
                'coins', coalesce(item.coins, 0),
                'coinData', coalesce(
                    item.coin_data,
                    '{"balance":0,"giftCoins":0,"totalEarned":0,"totalSpent":0,"totalGifted":0}'::jsonb
                ),
                'totalXp', coalesce(item.total_xp, 0),
                'version', coalesce(item.version, 0),
                'createdAt', coalesce(item.progress_created_at, item.profile_created_at),
                'updatedAt', greatest(item.progress_updated_at, item.profile_updated_at)
            ) order by item.grade_level nulls last,
                       item.section_letter nulls last,
                       item.last_name,
                       item.first_name,
                       item.user_id)
            from paged item
        ), '[]'::jsonb),
        'total', (select count(*) from filtered),
        'limit', page_size,
        'offset', page_offset
    ) into result_data;

    return result_data;
end;
$function$;

CREATE OR REPLACE FUNCTION private.broadcast_student_progress_summary_v2()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
    if tg_op = 'UPDATE' and (old.user_id, old.coins, old.gift_coins, old.total_coins_earned,
        old.total_coins_spent, old.total_coins_gifted, old.total_xp)
        is not distinct from (new.user_id, new.coins, new.gift_coins, new.total_coins_earned,
        new.total_coins_spent, new.total_coins_gifted, new.total_xp) then
        return null;
    end if;

    -- Existing subscribers read payload.record. Keep the private event names
    -- and retain the deletion notification without including an obsolete wallet.
    perform realtime.send(jsonb_build_object('record',
        (to_jsonb(new) - array['gift_coins', 'total_coins_earned', 'total_coins_spent', 'total_coins_gifted'])
        || jsonb_build_object('coin_data', private.student_wallet_coin_data_v1(new))
    ), tg_op,
        'student-progress:' || coalesce(new.user_id, old.user_id)::text, true);
    return null;
end;
$function$;

CREATE OR REPLACE FUNCTION private.accept_student_gift_coins_v2(p_event_id text, p_client_id text DEFAULT NULL::text)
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
    balance integer;
    gift_coins_to_accept integer;
begin
    if current_user_id is null then raise exception 'You must be signed in to accept coins.'; end if;
    if event_id = '' or length(event_id) < 8 then raise exception 'A unique client event ID is required.'; end if;
    request_hash := private.student_progress_event_hash('accept-gift-v2', request_data);
    perform pg_advisory_xact_lock(hashtextextended(current_user_id::text || ':' || event_id, 0));
    cached_response := private.get_student_progress_event_receipt(
        current_user_id, event_id, 'accept-gift-v2', request_hash
    );
    if cached_response is not null then return cached_response; end if;
    summary_row := private.ensure_student_progress_summary_v3(current_user_id);
    gift_coins_to_accept := summary_row.gift_coins;
    if gift_coins_to_accept > 0 then
        balance := summary_row.coins + gift_coins_to_accept;
        insert into private.wallet_entries (
            user_id, event_key, event_type, amount, balance_after, source, description, metadata
        ) values (
            current_user_id, left('accept:' || event_id, 240), 'accept_gift', gift_coins_to_accept, balance,
            'teacher', 'Accepted gift from teacher', jsonb_build_object('clientId', coalesce(p_client_id, ''))
        );
        update public.student_progress_summary
        set coins = balance, gift_coins = 0, total_coins_gifted = total_coins_gifted + gift_coins_to_accept,
            version = version + 1, updated_at = now()
        where user_id = current_user_id;
    end if;
    response_data := private.student_progress_wallet_v3(current_user_id);
    return private.store_student_progress_event_receipt(
        current_user_id, event_id, 'accept-gift-v2', request_hash, response_data
    );
end;
$function$;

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
    eligible := summary_row.coins = 0
        and summary_row.gift_coins = 0
        and summary_row.total_coins_earned = 0
        and summary_row.total_coins_spent = 0
        and summary_row.total_coins_gifted = 0
        and not exists (
            select 1 from private.wallet_entries
            where user_id = current_user_id and source = 'welcome'
        );
    if eligible then
        insert into private.wallet_entries (
            user_id, event_key, event_type, amount, balance_after, source, description, metadata
        ) values (
            current_user_id, left('welcome:' || event_id, 240), 'welcome', 100, 100,
            'welcome', 'Welcome bonus!', jsonb_build_object('clientId', coalesce(p_client_id, ''))
        );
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

CREATE OR REPLACE FUNCTION private.gift_student_coins_v2(p_event_id text, p_student_id uuid, p_amount integer, p_message text DEFAULT 'Gift from teacher'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
    teacher_id uuid := auth.uid();
    event_id text := left(trim(coalesce(p_event_id, '')), 240);
    amount integer := coalesce(p_amount, 0);
    request_data jsonb;
    request_hash text;
    cached_response jsonb;
    response_data jsonb;
    summary_row public.student_progress_summary;
begin
    if not private.is_teacher() then raise exception 'Only teachers can gift coins.'; end if;
    if p_student_id is null then raise exception 'A student id is required.'; end if;
    if event_id = '' or length(event_id) < 8 then raise exception 'A unique client event ID is required.'; end if;
    if amount <= 0 or amount > 10000 then raise exception 'Coin gift amount is invalid.'; end if;
    request_data := jsonb_build_object(
        'teacherId', teacher_id, 'studentId', p_student_id,
        'amount', amount, 'message', coalesce(p_message, 'Gift from teacher')
    );
    request_hash := private.student_progress_event_hash('teacher-gift-v2', request_data);
    perform pg_advisory_xact_lock(hashtextextended(p_student_id::text || ':' || event_id, 0));
    cached_response := private.get_student_progress_event_receipt(
        p_student_id, event_id, 'teacher-gift-v2', request_hash
    );
    if cached_response is not null then return cached_response; end if;
    summary_row := private.ensure_student_progress_summary_v3(p_student_id);
    insert into private.wallet_entries (
        user_id, event_key, event_type, amount, balance_after, source, description, metadata
    ) values (
        p_student_id, left('gift:' || event_id, 240), 'gift', amount,
        summary_row.coins, 'teacher',
        left(coalesce(p_message, 'Gift from teacher'), 500),
        jsonb_build_object('teacherId', teacher_id)
    );
    update public.student_progress_summary
    set gift_coins = gift_coins + amount, version = version + 1, updated_at = now()
    where user_id = p_student_id;
    response_data := private.student_progress_wallet_v3(p_student_id);
    return private.store_student_progress_event_receipt(
        p_student_id, event_id, 'teacher-gift-v2', request_hash, response_data
    );
end;
$function$;

CREATE OR REPLACE FUNCTION private.spend_student_coins_v2(p_event_id text, p_amount integer, p_source text DEFAULT 'game'::text, p_description text DEFAULT 'Spent on game'::text, p_client_id text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
    current_user_id uuid := auth.uid();
    event_id text := left(trim(coalesce(p_event_id, '')), 240);
    amount integer := coalesce(p_amount, 0);
    request_data jsonb;
    request_hash text;
    cached_response jsonb;
    response_data jsonb;
    summary_row public.student_progress_summary;
    balance integer;
begin
    if current_user_id is null then raise exception 'You must be signed in to spend coins.'; end if;
    if event_id = '' or length(event_id) < 8 then raise exception 'A unique client event ID is required.'; end if;
    if amount <= 0 or amount > 10000 then raise exception 'Coin spend amount is invalid.'; end if;
    request_data := jsonb_build_object(
        'amount', amount, 'source', coalesce(p_source, 'game'),
        'description', coalesce(p_description, ''), 'clientId', coalesce(p_client_id, '')
    );
    request_hash := private.student_progress_event_hash('spend-coins-v2', request_data);
    perform pg_advisory_xact_lock(hashtextextended(current_user_id::text || ':' || event_id, 0));
    cached_response := private.get_student_progress_event_receipt(
        current_user_id, event_id, 'spend-coins-v2', request_hash
    );
    if cached_response is not null then return cached_response; end if;

    summary_row := private.ensure_student_progress_summary_v3(current_user_id);
    balance := summary_row.coins;
    if balance < amount then raise exception 'Not enough coins.'; end if;
    balance := balance - amount;
    insert into private.wallet_entries (
        user_id, event_key, event_type, amount, balance_after, source, description, metadata
    ) values (
        current_user_id, left('spend:' || event_id, 240), 'spend', -amount, balance,
        left(coalesce(p_source, 'game'), 120), left(coalesce(p_description, ''), 500),
        jsonb_build_object('clientId', coalesce(p_client_id, ''))
    );
    update public.student_progress_summary
    set coins = balance, total_coins_spent = total_coins_spent + amount,
        version = version + 1, updated_at = now()
    where user_id = current_user_id;
    response_data := private.student_progress_wallet_v3(current_user_id);
    return private.store_student_progress_event_receipt(
        current_user_id, event_id, 'spend-coins-v2', request_hash, response_data
    );
end;
$function$;

CREATE OR REPLACE FUNCTION private.start_student_arcade_minute_v1(p_event_id text, p_game_id text, p_client_id text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
    current_user_id uuid := auth.uid();
    client_event_id text := left(trim(coalesce(p_event_id, '')), 240);
    game_id text := left(trim(coalesce(p_game_id, '')), 120);
    request_data jsonb;
    request_hash text;
    cached_response jsonb;
    response_data jsonb;
    summary_row public.student_progress_summary;
    wallet public.student_arcade_time;
    coin_balance integer;
    coin_cost integer := 10;
    next_seconds integer;
begin
    if current_user_id is null then raise exception 'You must be signed in to play.'; end if;
    if client_event_id = '' or length(client_event_id) < 8 then raise exception 'A unique client event ID is required.'; end if;
    if game_id = '' then raise exception 'A game ID is required.'; end if;

    -- Serialize the receipt lookup before selecting the price. Replays use the
    -- server price captured by their original receipt, even after settings change.
    perform pg_advisory_xact_lock(hashtextextended(current_user_id::text || ':' || client_event_id, 0));
    select (receipt.response_data ->> 'coinCost')::integer into coin_cost
    from private.student_progress_event_receipts receipt
    where receipt.user_id = current_user_id and receipt.event_id = client_event_id
      and receipt.operation = 'arcade-minute-v1';
    if coin_cost is null then
        select least(10000, greatest(1,
            floor(private.jsonb_number(settings.value, 'exchangeRate', 10))::integer
        )) into coin_cost
        from public.app_settings settings
        where settings.key = 'gamification';
        coin_cost := coalesce(coin_cost, 10);
    end if;

    request_data := jsonb_build_object(
        'gameId', game_id, 'coinCost', coin_cost,
        'clientId', coalesce(p_client_id, '')
    );
    request_hash := private.student_progress_event_hash('arcade-minute-v1', request_data);
    cached_response := private.get_student_progress_event_receipt(
        current_user_id, client_event_id, 'arcade-minute-v1', request_hash
    );
    if cached_response is not null then
        -- The purchased minute and price stay fixed; balances may have changed.
        return cached_response || jsonb_build_object(
            'coinWallet', private.student_progress_wallet_v3(current_user_id),
            'arcadeTime', private.arcade_time_wallet_v1(current_user_id)
        );
    end if;

    summary_row := private.ensure_student_progress_summary_v3(current_user_id);
    wallet := private.ensure_arcade_time_wallet_v1(current_user_id);
    coin_balance := summary_row.coins;

    if wallet.available_seconds < 60 then
        raise exception 'Complete another formative activity before continuing the Arcade.';
    end if;
    if coin_balance < coin_cost then raise exception 'Not enough coins.'; end if;

    coin_balance := coin_balance - coin_cost;
    next_seconds := wallet.available_seconds - 60;

    insert into private.wallet_entries (
        user_id, event_key, event_type, amount, balance_after, source, description, metadata
    ) values (
        current_user_id, left('arcade:' || client_event_id, 240), 'spend', -coin_cost, coin_balance,
        'game', 'Arcade minute: ' || game_id,
        jsonb_build_object('clientId', coalesce(p_client_id, ''), 'gameId', game_id)
    );
    insert into public.student_arcade_time_ledger (
        user_id, event_key, seconds_delta, balance_after, source, description, metadata
    ) values (
        current_user_id, left('arcade:' || client_event_id, 240), -60, next_seconds,
        'arcade', 'Played one Arcade minute',
        jsonb_build_object('clientId', coalesce(p_client_id, ''), 'gameId', game_id)
    );

    update public.student_progress_summary
    set coins = coin_balance, total_coins_spent = total_coins_spent + coin_cost,
        version = version + 1, updated_at = now()
    where user_id = current_user_id;
    update public.student_arcade_time
    set available_seconds = next_seconds,
        lifetime_used_seconds = lifetime_used_seconds + 60,
        updated_at = now()
    where user_id = current_user_id;

    response_data := jsonb_build_object(
        'coinWallet', private.student_progress_wallet_v3(current_user_id),
        'arcadeTime', private.arcade_time_wallet_v1(current_user_id),
        'minuteSeconds', 60,
        'coinCost', coin_cost
    );
    return private.store_student_progress_event_receipt(
        current_user_id, client_event_id, 'arcade-minute-v1', request_hash, response_data
    );
end;
$function$;

CREATE OR REPLACE FUNCTION private.apply_activity_progress_with_protocol_v1(p_event_id text, p_unit_key text, p_unit_context jsonb, p_activity_type text, p_score numeric, p_is_complete boolean DEFAULT false, p_details jsonb DEFAULT '{}'::jsonb, p_activity_settings jsonb DEFAULT '{}'::jsonb, p_client_id text DEFAULT NULL::text, p_is_required boolean DEFAULT false, p_attempt_id text DEFAULT NULL::text, p_version_aware boolean DEFAULT false, p_compact boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
    current_user_id uuid := auth.uid();
    event_id text := left(trim(coalesce(p_event_id, '')), 240);
    v_unit_key text := left(trim(coalesce(p_unit_key, '')), 200);
    v_activity_type text := left(trim(coalesce(p_activity_type, '')), 80);
    request_data jsonb;
    request_hash text;
    cached_response jsonb;
    response_data jsonb;
    attempt_row private.student_activity_attempts;
    vocabulary_row public.vocabularies;
    required_list text[];
    server_required boolean;
    minimum_score numeric;
    minimum_seconds integer;
    word_count integer;
    sanitized_score numeric := least(100, greatest(0, coalesce(p_score, 0)));
    catalog_context jsonb;
    evidence jsonb := case when jsonb_typeof(p_details -> 'evidence') = 'object'
        then p_details -> 'evidence' else '{}'::jsonb end;
    evidence_correct numeric;
    evidence_total numeric;
    evidence_answered numeric;
    evidence_accuracy numeric;
    old_activity public.student_activity_progress;
    old_score numeric := 0;
    best_score numeric;
    old_complete boolean := false;
    new_complete boolean;
    old_plays integer := 0;
    old_total_earned integer := 0;
    reward integer := 0;
    xp_awarded integer := 0;
    activity_role text;
    summary_row public.student_progress_summary;
    next_balance integer;
begin
    perform private.assert_legacy_activity_attempt_v1(p_attempt_id::text,p_event_id);
    if current_user_id is null then raise exception 'You must be signed in.'; end if;
    if event_id = '' or length(event_id) < 8 then raise exception 'A unique client event ID is required.'; end if;
    if v_unit_key = '' then raise exception 'A unit key is required.'; end if;
    if octet_length(coalesce(p_details, '{}'::jsonb)::text) > 10000 then
        raise exception 'Activity details are too large.';
    end if;

    request_data := jsonb_build_object(
        'unitKey', v_unit_key, 'unitContext', coalesce(p_unit_context, '{}'::jsonb),
        'activityType', v_activity_type, 'score', p_score,
        'isComplete', coalesce(p_is_complete, false),
        'details', coalesce(p_details, '{}'::jsonb),
        'activitySettings', coalesce(p_activity_settings, '{}'::jsonb),
        'clientId', coalesce(p_client_id, ''),
        'isRequired', coalesce(p_is_required, false),
        'attemptId', coalesce(p_attempt_id, '')
    );
    request_hash := private.student_progress_event_hash('activity-progress-v2', request_data);

    perform pg_advisory_xact_lock(hashtextextended(current_user_id::text || ':' || event_id, 0));
    if not p_compact then
    cached_response := private.get_student_progress_event_receipt(
        current_user_id, event_id, 'activity-progress-v2', request_hash, p_unit_key, p_activity_type
    );
    if cached_response is not null then return cached_response; end if;
    end if;

    if coalesce(p_attempt_id, '') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
        raise exception 'A server-issued activity attempt is required.';
    end if;

    perform private.ensure_student_progress_summary_v3(auth.uid());
    select * into attempt_row
    from private.student_activity_attempts
    where id = p_attempt_id::uuid and user_id = current_user_id
    for update;
    if attempt_row.id is null
       or attempt_row.unit_key <> v_unit_key
       or attempt_row.activity_type <> v_activity_type then
        raise exception 'This activity attempt is invalid.';
    end if;
    if not p_version_aware and attempt_row.progress_revision is not null then raise exception 'PROGRESS_VERSION_REQUIRED'; end if;
    if attempt_row.started_at < now() - interval '4 hours' then
        raise exception 'This activity attempt expired. Start the activity again.';
    end if;

    vocabulary_row := private.assert_student_activity_access(
        current_user_id, v_unit_key, attempt_row.vocabulary_id, v_activity_type
    );
    required_list := private.required_vocabulary_activities(vocabulary_row);
    server_required := v_activity_type = any(required_list);
    word_count := jsonb_array_length(coalesce(vocabulary_row.words, '[]'::jsonb));
    minimum_seconds := greatest(5, least(60, word_count * 2));
    if v_activity_type = 'speed-match' then minimum_seconds := greatest(15, minimum_seconds); end if;
    minimum_score := case when v_activity_type in ('quiz', 'synonym-antonym') then 80 else 100 end;

    if p_is_complete then
        if attempt_row.completed_at is not null then
            raise exception 'This activity attempt was already completed.';
        end if;
        if sanitized_score < minimum_score then
            raise exception 'The mastery score for this activity was not reached.';
        end if;
        if now() < attempt_row.started_at + make_interval(secs => minimum_seconds) then
            raise exception 'The activity was completed too quickly to verify.';
        end if;
        begin
            evidence_correct := coalesce((evidence ->> 'correctCount')::numeric, 0);
            evidence_total := coalesce((evidence ->> 'totalCount')::numeric, 0);
            evidence_answered := coalesce((evidence ->> 'answeredCount')::numeric, evidence_total);
            evidence_accuracy := coalesce((evidence ->> 'accuracy')::numeric, 0);
        exception when invalid_text_representation then
            raise exception 'Activity evidence is invalid.';
        end;
        if evidence_total < least(4, word_count) then raise exception 'Not enough activity items were completed.'; end if;
        if v_activity_type in ('quiz', 'synonym-antonym') then
            if evidence_answered <> evidence_total or evidence_accuracy < 80
               or evidence_correct < ceil(evidence_total * 0.8) then
                raise exception 'Quiz mastery evidence is incomplete.';
            end if;
        elsif v_activity_type = 'speed-match' then
            if evidence_correct < 10 then raise exception 'Match at least 10 correct words to complete Speed Match.'; end if;
        elsif v_activity_type = 'matching' then
            if coalesce((evidence ->> 'completedRounds')::integer, 0)
               < coalesce((evidence ->> 'targetRounds')::integer, 1)
               or evidence_correct < evidence_total then
                raise exception 'Matching activity evidence is incomplete.';
            end if;
        elsif evidence_correct < evidence_total then
            raise exception 'All required activity items must be completed correctly.';
        end if;
    else
        sanitized_score := least(sanitized_score, 99);
    end if;

    summary_row := private.ensure_student_progress_summary_v3(current_user_id);
    catalog_context := jsonb_build_object(
        'unitId', vocabulary_row.id,
        'unitName', vocabulary_row.name,
        'subjectSlug', vocabulary_row.subject_slug,
        'trimester', coalesce(vocabulary_row.trimester, ''),
        'grade', coalesce((select grade_level::text from public.profiles where user_id = current_user_id), '')
    );
    perform private.upsert_student_unit_work_v3(current_user_id, v_unit_key, catalog_context, '{}'::jsonb);

    select * into old_activity
    from public.student_activity_progress
    where user_id = current_user_id and unit_key = v_unit_key and activity_type = v_activity_type
    for update;
    if old_activity.user_id is not null then
        old_score := old_activity.score;
        old_complete := old_activity.is_complete or (old_activity.completion_semantics='legacy' and old_activity.score >= 100);
        old_plays := old_activity.plays;
        old_total_earned := old_activity.total_earned;
    end if;
    best_score := greatest(old_score, sanitized_score);
    new_complete := old_complete or coalesce(p_is_complete, false);
    reward := (private.apply_student_activity_reward_delta_v1(old_score,sanitized_score,old_complete,new_complete,vocabulary_row.activity_settings)->>'total')::integer;
    if p_compact and (p_is_complete or old_activity.user_id is null or old_activity.attempt_id is distinct from p_attempt_id
        or old_activity.is_complete or old_activity.verified or old_complete or reward<>0
        or old_activity.score is distinct from p_score or old_activity.accuracy is distinct from
           case when p_details?'accuracy' then private.jsonb_number(p_details,'accuracy',0)
                when evidence?'accuracy' then private.jsonb_number(evidence,'accuracy',0) else null end)
        then raise sqlstate 'PV002' using message='PROGRESS_NEEDS_RECEIPT'; end if;
    if p_is_complete then old_plays := old_plays + 1; end if;

    insert into public.student_activity_progress (
        user_id, unit_key, activity_type, score, is_complete, plays,
        total_earned, accuracy, details, verified, attempt_id, last_played, updated_at
    ) values (
        current_user_id, v_unit_key, v_activity_type, best_score, new_complete, old_plays,
        old_total_earned + reward,
        case when p_details ? 'accuracy' then private.jsonb_number(p_details, 'accuracy', 0)
             when evidence ? 'accuracy' then private.jsonb_number(evidence, 'accuracy', 0)
             else null end,
        coalesce(p_details, '{}'::jsonb),
        coalesce(old_activity.verified, false) or coalesce(p_is_complete, false),
        attempt_row.id::text, now(), now()
    )
    on conflict (user_id, unit_key, activity_type) do update set
        score = excluded.score,
        is_complete = excluded.is_complete,
        plays = excluded.plays,
        total_earned = excluded.total_earned,
        accuracy = excluded.accuracy,
        details = excluded.details,
        verified = excluded.verified,
        attempt_id = excluded.attempt_id,
        last_played = excluded.last_played,
        updated_at = now();

    if p_is_complete then
        activity_role := case when server_required then 'required' else 'optional' end;
        insert into public.student_xp_events (
            user_id, unit_key, activity_type, activity_role, attempt_id, xp_amount, reason
        ) values (
            current_user_id, v_unit_key, v_activity_type, activity_role,
            attempt_row.id::text, private.student_activity_xp_amount(v_activity_type),
            case when server_required then 'First required activity completion' else 'Optional activity completion' end
        )
        on conflict do nothing
        returning xp_amount into xp_awarded;
        xp_awarded := coalesce(xp_awarded, 0);

        update private.student_activity_attempts
        set completed_at = now()
        where id = attempt_row.id;
    end if;

    next_balance := summary_row.coins + reward;
    if reward > 0 then
        insert into private.wallet_entries (
            user_id, event_key, event_type, amount, balance_after,
            source, description, metadata
        ) values (
            current_user_id, left('activity:' || event_id, 240), 'earn', reward, next_balance,
            'activity', v_activity_type,
            jsonb_build_object('clientId', coalesce(p_client_id, ''), 'activityType', v_activity_type)
        ) on conflict (user_id, event_key) do nothing;
    end if;

    update public.student_progress_summary
    set total_xp = total_xp + xp_awarded,
        coins = next_balance,
        total_coins_earned = total_coins_earned + reward,
        version = version + 1,
        updated_at = now()
    where user_id = current_user_id;

    response_data := private.student_progress_delta_v2(current_user_id, v_unit_key, v_activity_type);
    if p_compact then return response_data;end if;
    return private.store_student_progress_event_receipt(
        current_user_id, event_id, 'activity-progress-v2', request_hash, response_data
    );
end;
$function$;

CREATE OR REPLACE FUNCTION private.apply_learning_progress_rewards_v1(p_attempt_id uuid, p_accepted_revision bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare owner_id uuid;attempt private.learning_result_attempts;result private.learning_result_results;task private.learning_result_tasks;
 summary public.student_progress_summary;old_activity public.student_activity_progress;vocabulary public.vocabularies;material_version private.class_material_versions;
 context jsonb;settings jsonb:='{}'::jsonb;required_activity boolean:=false;metric numeric:=0;old_score numeric:=0;old_complete boolean:=false;new_complete boolean;
 old_plays integer:=0;old_earned integer:=0;delta jsonb;progress_award integer:=0;completion_award integer:=0;xp_award integer:=0;amount integer;balance integer;
 correct_count integer:=0;original_count integer:=0;resolved_count integer:=0;legacy_accuracy numeric;progress_evidence jsonb;role_name text;completed_now boolean;
begin
 select user_id into owner_id from private.learning_result_attempts where id=p_attempt_id;
 if owner_id is null or auth.uid() is distinct from owner_id then raise exception 'OWNER_CHANGED' using errcode='42501';end if;
 summary:=private.ensure_student_progress_summary_v3(owner_id);
 select * into attempt from private.learning_result_attempts where id=p_attempt_id for update;
 perform 1 from private.student_activity_attempts where id=p_attempt_id and record_protocol='learning-results-v1' for update;
 select * into result from private.learning_result_results where attempt_id=p_attempt_id;
 if attempt.accepted_revision<>p_accepted_revision or p_accepted_revision<=0 or (result.attempt_id is not null and result.validation_status not in ('original_locked','validated')) then raise exception 'VALIDATED_PREFIX_REQUIRED';end if;
 if result.attempt_id is not null then update private.student_activity_attempts set finished_at=coalesce(finished_at,now()),capture_quality='complete' where id=attempt.id;end if;
 if attempt.bridge_revision>=p_accepted_revision then return jsonb_build_object('coins',0,'xp',0);end if;
 if attempt.kind<>'ranked_full' then
  update private.learning_result_attempts set bridge_revision=p_accepted_revision,accepted_validation=case
        when result.validation_status='validated' and result.full_task_finished_at is not null then null
        else accepted_validation end where id=attempt.id;
  return jsonb_build_object('coins',0,'xp',0);
 end if;
 select * into task from private.learning_result_tasks where id=attempt.task_id;
 if attempt.vocabulary_id is not null then
  select * into vocabulary from public.vocabularies where id=attempt.vocabulary_id;
  if vocabulary.id is null then raise exception 'CONTENT_UNAVAILABLE';end if;
  if attempt.assignment_id is not null then
   select v.* into material_version from private.class_material_versions v join public.class_assignments a on a.version_id=v.id where a.id=attempt.assignment_id;
   vocabulary.words:=material_version.student_content->'words';vocabulary.activity_settings:=material_version.student_content->'activitySettings';
  end if;
  settings:=coalesce(vocabulary.activity_settings,'{}');required_activity:=attempt.activity_type=any(private.required_vocabulary_activities(vocabulary));
  context:=jsonb_build_object('unitId',vocabulary.id,'unitName',vocabulary.name,'subjectSlug',coalesce(vocabulary.teacher_subject_id::text,vocabulary.subject_slug),'trimester',coalesce(vocabulary.trimester,''),'grade',task.grade::text);
 else
  -- Existing reading submission has no coin/XP schedule. Preserve that behavior.
  context:=jsonb_build_object('unitId',attempt.spark_id,'unitName',coalesce((select title from public.weekly_sparks where id=attempt.spark_id),''),'grade',task.grade::text);
 end if;
 perform private.upsert_student_unit_work_v3(owner_id,attempt.unit_key,context,'{}');
 select * into old_activity from public.student_activity_progress p where p.user_id=owner_id and p.unit_key=attempt.unit_key and p.activity_type=attempt.activity_type for update;
 if old_activity.user_id is not null then
  old_score:=old_activity.score;old_complete:=old_activity.is_complete or (old_activity.completion_semantics='legacy' and old_activity.score>=100);
  old_plays:=old_activity.plays;old_earned:=old_activity.total_earned;
 end if;
 completed_now:=coalesce(result.passed,false) and result.validation_status='validated' and result.full_task_finished_at is not null and attempt.completion_applied_at is null;
 new_complete:=old_complete or completed_now;
 -- The checkpoint derived these counters from the complete accepted prefix.
 -- Bind reuse to that exact server revision, sequence and hashes; terminal only
 -- increments the revision after validating the same immutable accepted head.
 if attempt.accepted_validation->>'throughHash' is distinct from attempt.prefix_hash
 or (attempt.accepted_validation->>'throughSequence')::integer is distinct from attempt.accepted_sequence
 or attempt.accepted_validation->>'stateHash' is distinct from attempt.state_hash
 or (attempt.accepted_validation->>'revision')::bigint is distinct from
   (attempt.accepted_revision-case when result.validation_status='validated' and result.full_task_finished_at is not null then 1 else 0 end) then raise exception 'VALIDATED_PREFIX_REQUIRED';end if;
 progress_evidence:=attempt.accepted_validation->'evaluation'->'progressEvidence';
 if jsonb_typeof(progress_evidence) is distinct from 'object' then raise exception 'VALIDATED_PREFIX_REQUIRED';end if;
 if attempt.activity_type<>'reading-check' then
  original_count:=(progress_evidence->>'originalCount')::integer;correct_count:=(progress_evidence->>'correctCount')::integer;resolved_count:=(progress_evidence->>'resolvedCount')::integer;
 end if;
 legacy_accuracy:=case when original_count>0 then round(100::numeric*correct_count/original_count) else null end;
 if attempt.activity_type in ('quiz','synonym-antonym') then metric:=coalesce(legacy_accuracy,0);
 elsif attempt.activity_type='wordle' then metric:=round(100::numeric*correct_count/jsonb_array_length(attempt.schedule));
 elsif attempt.activity_type='speed-match' then metric:=least(100,correct_count*10);
 elsif attempt.activity_type='reading-check' then metric:=case when completed_now then 100 else 0 end;
 elsif attempt.activity_type='hangman' then metric:=round(100::numeric*original_count/jsonb_array_length(attempt.schedule));
 else metric:=round(100::numeric*resolved_count/jsonb_array_length(attempt.schedule));end if;
 update private.student_activity_attempts set score=metric,accuracy=legacy_accuracy,correct_actions=case when original_count>0 then correct_count else null end,
  attempted_actions=nullif(original_count,0),metric_label=case when attempt.activity_type in ('quiz','synonym-antonym') then 'Accuracy' else 'Progress' end,
  mastered=coalesce(result.passed,false) and result.validation_status='validated' and result.full_task_finished_at is not null,
  details=jsonb_build_object('learningAttemptId',attempt.id,'taskId',task.id,'points',result.points,'stars',result.stars,'originalSetLocked',result.attempt_id is not null,'requiredReviewFinished',result.full_task_finished_at is not null)
 where id=attempt.id;
 if attempt.vocabulary_id is not null then delta:=private.apply_student_activity_reward_delta_v1(old_score,metric,old_complete,new_complete,settings);
 else delta:=jsonb_build_object('progress',0,'completion',0);end if;
 balance:=summary.coins;
 amount:=(delta->>'progress')::integer;
 if amount>0 then
  insert into private.wallet_entries(user_id,event_key,event_type,amount,balance_after,source,description,metadata)
  values(owner_id,'learning:'||attempt.id::text||':progress:'||p_accepted_revision::text,'earn',amount,balance+amount,'activity',attempt.activity_type,jsonb_build_object('attemptId',attempt.id,'acceptedRevision',p_accepted_revision))
  on conflict(user_id,event_key) do nothing returning private.wallet_entries.amount into progress_award;
  progress_award:=coalesce(progress_award,0);balance:=balance+progress_award;
 end if;
 amount:=(delta->>'completion')::integer;
 if amount>0 then
  insert into private.wallet_entries(user_id,event_key,event_type,amount,balance_after,source,description,metadata)
  values(owner_id,'learning:'||attempt.id::text||':completion','earn',amount,balance+amount,'activity',attempt.activity_type,jsonb_build_object('attemptId',attempt.id))
  on conflict(user_id,event_key) do nothing returning private.wallet_entries.amount into completion_award;
  completion_award:=coalesce(completion_award,0);balance:=balance+completion_award;
 end if;
 insert into public.student_activity_progress(user_id,unit_key,activity_type,score,is_complete,plays,total_earned,accuracy,details,verified,attempt_id,last_played,updated_at,completion_semantics)
 values(owner_id,attempt.unit_key,attempt.activity_type,greatest(old_score,metric),new_complete,old_plays+case when completed_now then 1 else 0 end,old_earned+progress_award+completion_award,
  legacy_accuracy,jsonb_build_object('learningAttemptId',attempt.id,'points',result.points,'stars',result.stars),true,attempt.id::text,now(),now(),'explicit')
 on conflict(user_id,unit_key,activity_type) do update set score=excluded.score,is_complete=excluded.is_complete,plays=excluded.plays,total_earned=excluded.total_earned,
  accuracy=excluded.accuracy,details=excluded.details,verified=excluded.verified,attempt_id=excluded.attempt_id,last_played=excluded.last_played,updated_at=excluded.updated_at,completion_semantics='explicit';
 if result.attempt_id is not null then
  update public.student_activity_progress p set latest_attempt_id=case when attempt.originals_applied_at is null then attempt.id else p.latest_attempt_id end,
   best_attempt_id=case when p.best_attempt_id is null or metric>=coalesce((select a.score from private.student_activity_attempts a where a.id=p.best_attempt_id),-1) then attempt.id else p.best_attempt_id end,
   best_accuracy=greatest(p.best_accuracy,legacy_accuracy),
   finished_runs=p.finished_runs+case when attempt.originals_applied_at is null then 1 else 0 end,
   mastered_runs=p.mastered_runs+case when completed_now then 1 else 0 end,
   lifetime_correct=p.lifetime_correct+case when attempt.originals_applied_at is null then correct_count else 0 end,
   lifetime_attempted=p.lifetime_attempted+case when attempt.originals_applied_at is null then original_count else 0 end
  where p.user_id=owner_id and p.unit_key=attempt.unit_key and p.activity_type=attempt.activity_type;
 end if;
 if completed_now then
  if attempt.vocabulary_id is not null then
   role_name:=case when required_activity then 'required' else 'optional' end;
   insert into public.student_xp_events(user_id,unit_key,activity_type,activity_role,attempt_id,xp_amount,reason)
   values(owner_id,attempt.unit_key,attempt.activity_type,role_name,attempt.id::text,private.student_activity_xp_amount(attempt.activity_type),case when required_activity then 'First required activity completion' else 'Optional activity completion' end)
   on conflict do nothing returning xp_amount into xp_award;xp_award:=coalesce(xp_award,0);
  end if;
  update private.student_activity_attempts set completed_at=coalesce(completed_at,now()) where id=attempt.id;
 end if;
 if progress_award+completion_award+xp_award>0 then update public.student_progress_summary set coins=balance,total_coins_earned=total_coins_earned+progress_award+completion_award,total_xp=total_xp+xp_award,version=version+1,updated_at=now() where user_id=owner_id;end if;
 update private.learning_result_attempts set bridge_revision=p_accepted_revision,accepted_validation=case
        when result.validation_status='validated' and result.full_task_finished_at is not null then null
        else accepted_validation end,originals_applied_at=case when result.attempt_id is not null then coalesce(originals_applied_at,now()) else originals_applied_at end,completion_applied_at=case when completed_now then now() else completion_applied_at end where id=attempt.id;
 return jsonb_build_object('coins',progress_award+completion_award,'xp',xp_award);
end $function$;

-- Rewrite the wallet row after dropping the old attribute, so the new row
-- version carries only the typed counters. Routine vacuum can reclaim old tuples.
alter table public.student_progress_summary drop column coin_data;

update public.student_progress_summary summary
set coins = (balances.wallet ->> 'balance')::integer,
    gift_coins = (balances.wallet ->> 'giftCoins')::integer,
    total_coins_earned = (balances.wallet ->> 'totalEarned')::integer,
    total_coins_spent = (balances.wallet ->> 'totalSpent')::integer,
    total_coins_gifted = (balances.wallet ->> 'totalGifted')::integer
from pg_temp.wallet_counter_backfill balances
where summary.user_id = balances.user_id;

alter table public.student_progress_summary
    enable trigger set_student_progress_summary_updated_at,
    enable trigger broadcast_student_progress_summary_v2;

commit;
