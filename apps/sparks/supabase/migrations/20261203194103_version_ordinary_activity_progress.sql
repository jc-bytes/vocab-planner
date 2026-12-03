-- Version only new ordinary attempts. Existing attempts, assessed work and all
-- reward-bearing operations retain their original receipt and access contracts.
begin;
set local lock_timeout='4s';
alter table private.student_activity_attempts add column progress_revision integer,
    add column progress_digest bytea,
    add constraint ordinary_activity_progress_version check (case
        when progress_revision is null or progress_revision=0 then progress_digest is null
        else progress_revision>0 and progress_digest is not null and octet_length(progress_digest)=32 end);
CREATE OR REPLACE FUNCTION private.start_activity_attempt_with_protocol_v1(p_unit_key text, p_vocabulary_id text, p_activity_type text, p_enroll boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
    current_user_id uuid := auth.uid();
    vocabulary_row public.vocabularies;
    attempt_row private.student_activity_attempts;
    word_count integer;
    minimum_seconds integer;
    configured_minutes_text text;
    configured_minutes integer;
    configured_limit_seconds integer;
    already_completed boolean := false;
begin
    if current_user_id is null then raise exception 'You must be signed in.'; end if;
    vocabulary_row := private.assert_student_activity_access(
        current_user_id, trim(p_unit_key), trim(p_vocabulary_id), trim(p_activity_type)
    );
    if (select count(*) from private.student_activity_attempts
        where record_protocol = 'legacy' and user_id = current_user_id and started_at >= now() - interval '1 minute') >= 30 then
        raise exception 'Too many activity attempts. Wait a moment and try again.';
    end if;

    word_count := jsonb_array_length(coalesce(vocabulary_row.words, '[]'::jsonb));
    minimum_seconds := greatest(5, least(60, word_count * 2));
    if p_activity_type = 'speed-match' then minimum_seconds := greatest(15, minimum_seconds); end if;

    select exists (
        select 1
        from public.student_activity_progress progress
        where progress.user_id = current_user_id
          and progress.unit_key = trim(p_unit_key)
          and progress.activity_type = trim(p_activity_type)
          and progress.is_complete
    ) into already_completed;

    if not already_completed then
        configured_minutes_text := vocabulary_row.activity_settings
            #>> array['activityTimeLimits', trim(p_activity_type)];
        if configured_minutes_text ~ '^[0-9]+$' then
            configured_minutes := configured_minutes_text::integer;
            if configured_minutes between 1 and 480 then
                configured_limit_seconds := configured_minutes * 60;
            end if;
        end if;
    end if;

    delete from private.student_activity_attempts
    where record_protocol = 'legacy' and user_id = current_user_id
      and finished_at is null
      and completed_at is null
      and started_at < now() - interval '7 days';

    perform pg_advisory_xact_lock(hashtextextended(current_user_id::text||':'||trim(p_unit_key)||':'||trim(p_activity_type),53));
    select * into attempt_row
    from private.student_activity_attempts
    where record_protocol = 'legacy' and user_id = current_user_id
      and vocabulary_id = vocabulary_row.id
      and unit_key = trim(p_unit_key)
      and activity_type = trim(p_activity_type)
      and finished_at is null
      and completed_at is null
      and started_at >= now() - interval '4 hours'
    order by started_at desc
    limit 1
    for update;

    if attempt_row.id is null then
        insert into private.student_activity_attempts (
            user_id, vocabulary_id, unit_key, activity_type, time_limit_seconds,progress_revision
        ) values (
            current_user_id, vocabulary_row.id, trim(p_unit_key),
            trim(p_activity_type), configured_limit_seconds,case when p_enroll then 0 end
        ) returning * into attempt_row;
    end if;

    if not p_enroll and attempt_row.progress_revision is not null then raise exception 'PROGRESS_VERSION_REQUIRED'; end if;
    return jsonb_build_object(
        'attemptId', attempt_row.id,'progressProtocol',case when attempt_row.progress_revision is null then 0 else 1 end,'progressRevision',attempt_row.progress_revision,
        'startedAt', attempt_row.started_at,
        'minimumSeconds', minimum_seconds,
        'activeSeconds', attempt_row.active_seconds,
        'timeLimitSeconds', attempt_row.time_limit_seconds,
        'practiceOnly', already_completed,
        'isLate', attempt_row.late_at is not null and not attempt_row.late_override
    );
end;
$function$;
CREATE OR REPLACE FUNCTION private.start_student_activity_attempt(p_unit_key text, p_vocabulary_id text, p_activity_type text)
 RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
 SELECT private.start_activity_attempt_with_protocol_v1(p_unit_key, p_vocabulary_id, p_activity_type, false)-'progressProtocol'-'progressRevision';
$$;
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
    next_coin_data jsonb;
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

    next_coin_data := private.normalize_coin_data(summary_row.coin_data);
    next_balance := (next_coin_data ->> 'balance')::integer + reward;
    if reward > 0 then
        next_coin_data := jsonb_set(next_coin_data, '{balance}', to_jsonb(next_balance), true);
        next_coin_data := jsonb_set(
            next_coin_data, '{totalEarned}',
            to_jsonb((next_coin_data ->> 'totalEarned')::integer + reward), true
        );
        insert into public.student_coin_ledger (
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
        coin_data = next_coin_data,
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
CREATE OR REPLACE FUNCTION private.submit_student_activity_progress_v2(p_event_id text, p_unit_key text, p_unit_context jsonb, p_activity_type text, p_score numeric, p_is_complete boolean DEFAULT false, p_details jsonb DEFAULT '{}'::jsonb, p_activity_settings jsonb DEFAULT '{}'::jsonb, p_client_id text DEFAULT NULL::text, p_is_required boolean DEFAULT false, p_attempt_id text DEFAULT NULL::text)
 RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
 SELECT private.apply_activity_progress_with_protocol_v1(p_event_id, p_unit_key, p_unit_context, p_activity_type, p_score, p_is_complete, p_details, p_activity_settings, p_client_id, p_is_required, p_attempt_id, false, false);
$$;
CREATE OR REPLACE FUNCTION private.record_activity_result_with_protocol_v1(p_event_id text, p_unit_key text, p_unit_context jsonb, p_activity_type text, p_score numeric, p_is_complete boolean DEFAULT false, p_is_finished boolean DEFAULT false, p_details jsonb DEFAULT '{}'::jsonb, p_metrics jsonb DEFAULT '{}'::jsonb, p_state_snapshot jsonb DEFAULT NULL::jsonb, p_activity_settings jsonb DEFAULT '{}'::jsonb, p_client_id text DEFAULT NULL::text, p_is_required boolean DEFAULT false, p_attempt_id text DEFAULT NULL::text, p_version_aware boolean DEFAULT false, p_compact boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
    current_user_id uuid := auth.uid();
    event_id text := left(trim(coalesce(p_event_id, '')), 240);
    request_data jsonb;
    request_hash text;
    cached_response jsonb;
    response_data jsonb;
    attempt_row private.student_activity_attempts;
    evidence jsonb := case when jsonb_typeof(p_details -> 'evidence') = 'object'
        then p_details -> 'evidence' else '{}'::jsonb end;
    correct_count integer;
    attempted_count integer;
    computed_accuracy numeric;
    v_metric_label text;
    is_new_finish boolean := false;
begin
    perform private.assert_legacy_activity_attempt_v1(p_attempt_id::text,p_event_id);
    if current_user_id is null then raise exception 'You must be signed in.'; end if;
    if event_id = '' or length(event_id) < 8 then raise exception 'A unique client event ID is required.'; end if;
    if jsonb_typeof(coalesce(p_metrics, '{}'::jsonb)) <> 'object' then
        raise exception 'Activity metrics must be an object.';
    end if;
    if octet_length(coalesce(p_metrics, '{}'::jsonb)::text) > 16000 then
        raise exception 'Activity metrics are too large.';
    end if;
    if p_state_snapshot is not null and octet_length(p_state_snapshot::text) > 51200 then
        raise exception 'Activity state is too large.';
    end if;

    request_data := jsonb_build_object(
        'unitKey', p_unit_key,
        'unitContext', coalesce(p_unit_context, '{}'::jsonb),
        'activityType', p_activity_type,
        'score', p_score,
        'isComplete', coalesce(p_is_complete, false),
        'isFinished', coalesce(p_is_finished, false),
        'details', coalesce(p_details, '{}'::jsonb),
        'metrics', coalesce(p_metrics, '{}'::jsonb),
        'stateSnapshot', p_state_snapshot,
        'activitySettings', coalesce(p_activity_settings, '{}'::jsonb),
        'clientId', coalesce(p_client_id, ''),
        'isRequired', coalesce(p_is_required, false),
        'attemptId', coalesce(p_attempt_id, '')
    );
    request_hash := private.student_progress_event_hash('activity-progress-v3', request_data);
    perform pg_advisory_xact_lock(hashtextextended(current_user_id::text || ':' || event_id, 0));
    cached_response := private.get_student_progress_event_receipt(
        current_user_id, event_id, 'activity-progress-v3', request_hash, p_unit_key, p_activity_type
    );
    if cached_response is not null then return cached_response; end if;

    if coalesce(p_attempt_id, '') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then
        raise exception 'A server-issued activity attempt is required.';
    end if;
    perform private.ensure_student_progress_summary_v3(auth.uid());
    select * into attempt_row
    from private.student_activity_attempts
    where id = p_attempt_id::uuid and user_id = current_user_id
    for update;
    if attempt_row.id is null then raise exception 'This activity attempt is invalid.'; end if;
    if attempt_row.unit_key <> trim(p_unit_key)
       or attempt_row.activity_type <> trim(p_activity_type) then
        raise exception 'This activity attempt is invalid.';
    end if;
    if not p_version_aware and attempt_row.progress_revision is not null then raise exception 'PROGRESS_VERSION_REQUIRED'; end if;
    if p_compact and (p_is_finished or p_is_complete or attempt_row.record_protocol<>'legacy' or attempt_row.completed_at is not null
        or attempt_row.finished_at is not null) then raise sqlstate 'PV002' using message='PROGRESS_NEEDS_RECEIPT';end if;
    if attempt_row.finished_at is not null then
        return private.student_progress_delta_v2(current_user_id, trim(p_unit_key), trim(p_activity_type));
    end if;

    -- This performs the catalog/access checks, mastery validation, rewards,
    -- normalized progress write, and event-id idempotency.
    perform private.apply_activity_progress_with_protocol_v1(
        left('activity-v2:' || request_hash, 240), p_unit_key, p_unit_context, p_activity_type, p_score,
        p_is_complete, p_details, p_activity_settings, p_client_id,
        p_is_required, p_attempt_id, p_version_aware,p_compact
    );

    begin
        if p_activity_type in ('quiz', 'synonym-antonym') then
            correct_count := nullif(evidence ->> 'correctCount', '')::integer;
            attempted_count := nullif(evidence ->> 'answeredCount', '')::integer;
        elsif p_activity_type = 'flashcards' then
            correct_count := nullif(evidence ->> 'firstAttemptCorrectCount', '')::integer;
            attempted_count := nullif(evidence ->> 'attemptedCount', '')::integer;
        elsif p_activity_type in ('matching', 'scramble') then
            correct_count := nullif(evidence ->> 'correctCount', '')::integer;
            attempted_count := nullif(evidence ->> 'attemptedCount', '')::integer;
        elsif p_activity_type = 'wordle' then
            correct_count := nullif(evidence ->> 'correctCount', '')::integer;
            attempted_count := correct_count + coalesce(nullif(evidence ->> 'failedCount', '')::integer, 0);
        end if;
    exception when invalid_text_representation or numeric_value_out_of_range then
        raise exception 'Activity action counts are invalid.';
    end;
    if correct_count is not null or attempted_count is not null then
        if correct_count is null or attempted_count is null or attempted_count <= 0
           or correct_count < 0 or correct_count > attempted_count then
            raise exception 'Activity action counts are inconsistent.';
        end if;
        computed_accuracy := round(100 * correct_count::numeric / attempted_count, 2);
    end if;

    if coalesce(p_is_finished, false) and not coalesce(p_is_complete, false) then
        if p_activity_type in ('quiz', 'synonym-antonym') then
            if coalesce((p_details -> 'evidence' ->> 'totalCount')::integer, 0) <= 0
               or coalesce((p_details -> 'evidence' ->> 'answeredCount')::integer, 0)
                  <> coalesce((p_details -> 'evidence' ->> 'totalCount')::integer, 0) then
                raise exception 'The finished question set is incomplete.';
            end if;
        elsif p_activity_type = 'wordle' then
            if coalesce((p_details -> 'evidence' ->> 'totalCount')::integer, 0) <= 0
               or coalesce((p_details -> 'evidence' ->> 'correctCount')::integer, 0)
                  + coalesce((p_details -> 'evidence' ->> 'failedCount')::integer, 0)
                  <> coalesce((p_details -> 'evidence' ->> 'totalCount')::integer, 0) then
                raise exception 'The finished Wordle run is incomplete.';
            end if;
        elsif p_activity_type = 'scramble' then
            if not coalesce((p_state_snapshot ->> 'isFinished')::boolean, false)
               or coalesce((p_state_snapshot ->> 'completedCount')::integer, 0)
                  <> coalesce((p_state_snapshot ->> 'wordsLength')::integer, 0) then
                raise exception 'The finished scramble run is incomplete.';
            end if;
        else
            raise exception 'This activity is not finished.';
        end if;
    end if;
    v_metric_label := case p_activity_type
        when 'quiz' then 'Answer accuracy'
        when 'synonym-antonym' then 'Answer accuracy'
        when 'flashcards' then 'First-attempt accuracy'
        when 'matching' then 'Selection accuracy'
        when 'scramble' then 'Word accuracy'
        when 'wordle' then 'Solve rate'
        else null
    end;
    if v_metric_label is null then
        correct_count := null;
        attempted_count := null;
        computed_accuracy := null;
    end if;

    if coalesce(p_is_finished, false) and attempt_row.finished_at is null then
        is_new_finish := true;
        update private.student_activity_attempts
        set finished_at = now(),
            completed_at = case when p_is_complete then coalesce(completed_at, now()) else completed_at end,
            mastered = coalesce(p_is_complete, false),
            score = least(100, greatest(0, coalesce(p_score, 0))),
            accuracy = computed_accuracy,
            metric_label = v_metric_label,
            correct_actions = correct_count,
            attempted_actions = attempted_count,
            metrics = coalesce(p_metrics, '{}'::jsonb),
            details = coalesce(p_details, '{}'::jsonb),
            state_snapshot = p_state_snapshot,
            capture_quality = 'complete'
        where id = attempt_row.id;
    end if;

    if is_new_finish then
        select * into attempt_row from private.student_activity_attempts where id = attempt_row.id;
        perform 1
        from public.student_activity_progress
        where user_id = current_user_id
          and unit_key = trim(p_unit_key)
          and activity_type = trim(p_activity_type)
        for update;

        update public.student_activity_progress
        set latest_attempt_id = attempt_row.id,
            finished_runs = finished_runs + 1,
            mastered_runs = mastered_runs + case when attempt_row.mastered then 1 else 0 end,
            lifetime_correct = lifetime_correct + coalesce(attempt_row.correct_actions, 0),
            lifetime_attempted = lifetime_attempted + coalesce(attempt_row.attempted_actions, 0),
            best_accuracy = case when attempt_row.accuracy is null then best_accuracy
                else greatest(coalesce(best_accuracy, attempt_row.accuracy), attempt_row.accuracy) end,
            best_attempt_id = case
                when best_attempt_id is null or attempt_row.score >= coalesce((
                    select score from private.student_activity_attempts where id = best_attempt_id
                ), -1) then attempt_row.id else best_attempt_id end,
            updated_at = now()
        where user_id = current_user_id
          and unit_key = trim(p_unit_key)
          and activity_type = trim(p_activity_type);

        -- Keep compatibility fields coherent with the selected best attempt.
        update public.student_activity_progress progress
        set score = best.score,
            accuracy = best.accuracy,
            details = best.details,
            attempt_id = best.id::text
        from private.student_activity_attempts best
        where progress.user_id = current_user_id
          and progress.unit_key = trim(p_unit_key)
          and progress.activity_type = trim(p_activity_type)
          and best.id = progress.best_attempt_id;
    end if;

    response_data := private.student_progress_delta_v2(
        current_user_id, trim(p_unit_key), trim(p_activity_type)
    );
    if p_compact then return response_data;end if;
    return private.store_student_progress_event_receipt(
        current_user_id, event_id, 'activity-progress-v3', request_hash, response_data
    );
end;
$function$;
CREATE OR REPLACE FUNCTION private.submit_student_activity_progress_v3_strict_legacy(p_event_id text, p_unit_key text, p_unit_context jsonb, p_activity_type text, p_score numeric, p_is_complete boolean DEFAULT false, p_is_finished boolean DEFAULT false, p_details jsonb DEFAULT '{}'::jsonb, p_metrics jsonb DEFAULT '{}'::jsonb, p_state_snapshot jsonb DEFAULT NULL::jsonb, p_activity_settings jsonb DEFAULT '{}'::jsonb, p_client_id text DEFAULT NULL::text, p_is_required boolean DEFAULT false, p_attempt_id text DEFAULT NULL::text)
 RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
 SELECT private.record_activity_result_with_protocol_v1(p_event_id, p_unit_key, p_unit_context, p_activity_type, p_score, p_is_complete, p_is_finished, p_details, p_metrics, p_state_snapshot, p_activity_settings, p_client_id, p_is_required, p_attempt_id, false, false);
$$;
CREATE OR REPLACE FUNCTION private.submit_activity_with_protocol_v1(p_event_id text, p_unit_key text, p_unit_context jsonb, p_activity_type text, p_score numeric, p_is_complete boolean DEFAULT false, p_is_finished boolean DEFAULT false, p_details jsonb DEFAULT '{}'::jsonb, p_metrics jsonb DEFAULT '{}'::jsonb, p_state_snapshot jsonb DEFAULT NULL::jsonb, p_activity_settings jsonb DEFAULT '{}'::jsonb, p_client_id text DEFAULT NULL::text, p_is_required boolean DEFAULT false, p_attempt_id text DEFAULT NULL::text, p_version_aware boolean DEFAULT false, p_compact boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
    sanitized_details jsonb := coalesce(p_details, '{}'::jsonb);
    evidence jsonb := case
        when jsonb_typeof(sanitized_details -> 'evidence') = 'object'
            then sanitized_details -> 'evidence'
        else '{}'::jsonb
    end;
    correct_count integer;
    attempted_count integer;
    valid_accuracy_counts boolean := false;
begin
    perform private.assert_legacy_activity_attempt_v1(p_attempt_id::text,p_event_id);
    perform private.assert_assignment_work_access(p_unit_key);
    if trim(coalesce(p_activity_type, '')) in (
        'quiz', 'synonym-antonym', 'flashcards', 'matching', 'scramble', 'wordle'
    ) then
        begin
            if p_activity_type in ('quiz', 'synonym-antonym') then
                correct_count := nullif(evidence ->> 'correctCount', '')::integer;
                attempted_count := nullif(evidence ->> 'answeredCount', '')::integer;
            elsif p_activity_type = 'flashcards' then
                correct_count := nullif(evidence ->> 'firstAttemptCorrectCount', '')::integer;
                attempted_count := nullif(evidence ->> 'attemptedCount', '')::integer;
            elsif p_activity_type in ('matching', 'scramble') then
                correct_count := nullif(evidence ->> 'correctCount', '')::integer;
                attempted_count := nullif(evidence ->> 'attemptedCount', '')::integer;
            elsif p_activity_type = 'wordle' then
                correct_count := nullif(evidence ->> 'correctCount', '')::integer;
                attempted_count := correct_count
                    + coalesce(nullif(evidence ->> 'failedCount', '')::integer, 0);
            end if;
            valid_accuracy_counts := correct_count is not null
                and attempted_count is not null
                and correct_count >= 0
                and attempted_count > 0
                and correct_count <= attempted_count;
        exception when invalid_text_representation or numeric_value_out_of_range then
            valid_accuracy_counts := false;
        end;

        if not valid_accuracy_counts then
            if p_activity_type = 'flashcards' then
                evidence := evidence - 'firstAttemptCorrectCount' - 'attemptedCount';
            elsif not coalesce(p_is_complete, false) and not coalesce(p_is_finished, false) then
                evidence := case
                    when p_activity_type in ('quiz', 'synonym-antonym')
                        then evidence - 'correctCount' - 'answeredCount'
                    when p_activity_type in ('matching', 'scramble')
                        then evidence - 'correctCount' - 'attemptedCount'
                    when p_activity_type = 'wordle'
                        then evidence - 'correctCount' - 'failedCount'
                    else evidence
                end;
            end if;
            sanitized_details := jsonb_set(sanitized_details, '{evidence}', evidence, true);
        end if;
    end if;

    return private.record_activity_result_with_protocol_v1(
        p_event_id, p_unit_key, p_unit_context, p_activity_type, p_score,
        p_is_complete, p_is_finished, sanitized_details, p_metrics,
        p_state_snapshot, p_activity_settings, p_client_id, p_is_required,
        p_attempt_id,p_version_aware,p_compact
    );
end;
$function$;
CREATE OR REPLACE FUNCTION private.submit_student_activity_progress_v3(p_event_id text, p_unit_key text, p_unit_context jsonb, p_activity_type text, p_score numeric, p_is_complete boolean DEFAULT false, p_is_finished boolean DEFAULT false, p_details jsonb DEFAULT '{}'::jsonb, p_metrics jsonb DEFAULT '{}'::jsonb, p_state_snapshot jsonb DEFAULT NULL::jsonb, p_activity_settings jsonb DEFAULT '{}'::jsonb, p_client_id text DEFAULT NULL::text, p_is_required boolean DEFAULT false, p_attempt_id text DEFAULT NULL::text)
 RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path='' AS $$
 SELECT private.submit_activity_with_protocol_v1(p_event_id, p_unit_key, p_unit_context, p_activity_type, p_score, p_is_complete, p_is_finished, p_details, p_metrics, p_state_snapshot, p_activity_settings, p_client_id, p_is_required, p_attempt_id, false, false);
$$;
create function private.start_versioned_activity_progress_owned_v1(p_expected_user_id uuid,p_unit_key text,p_vocabulary_id text,p_activity_type text)
returns jsonb language plpgsql security definer set search_path='' as $$
begin
    if auth.uid() is null or auth.uid() is distinct from p_expected_user_id then raise exception 'OWNER_CHANGED' using errcode='42501';end if;
    return private.start_activity_attempt_with_protocol_v1(p_unit_key,p_vocabulary_id,p_activity_type,true);
end;
$$;

create function private.read_versioned_activity_progress_owned_v1(p_expected_user_id uuid,p_attempt_id uuid)
returns jsonb language plpgsql security definer set search_path='' as $$
declare a private.student_activity_attempts;
begin
    if auth.uid() is null or auth.uid() is distinct from p_expected_user_id then raise exception 'OWNER_CHANGED' using errcode='42501';end if;
    select * into a from private.student_activity_attempts where id=p_attempt_id and user_id=p_expected_user_id and record_protocol='legacy';
    if not found then raise exception 'ATTEMPT_UNAVAILABLE' using errcode='42501';end if;
    perform private.assert_student_activity_access(a.user_id,a.unit_key,a.vocabulary_id,a.activity_type);
    return jsonb_build_object('status',case when a.progress_revision is null then 'legacy' when a.finished_at is not null or a.completed_at is not null
        then 'finished' else 'ready' end,'revision',a.progress_revision,'progress',private.student_progress_delta_v2(a.user_id,a.unit_key,a.activity_type));
end;
$$;

create function private.save_versioned_activity_progress_owned_v1(p_expected_user_id uuid,p_base_revision integer,p_payload jsonb,p_predecessor jsonb default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
    a private.student_activity_attempts; activity public.student_activity_progress; state jsonb; response jsonb; current_revision integer;
    id_text text:=p_payload->>'attemptId'; event text:=p_payload->>'eventId'; unit text:=p_payload->>'unitKey'; kind text:=p_payload->>'activityType';
    score numeric:=(p_payload->>'score')::numeric; finished boolean:=coalesce((p_payload->>'isFinished')::boolean,false);
    complete boolean:=coalesce((p_payload->>'isComplete')::boolean,false); candidate boolean:=false; result_status text;
    digest bytea; historical boolean;
begin
    if auth.uid() is null or auth.uid() is distinct from p_expected_user_id then raise exception 'OWNER_CHANGED' using errcode='42501';end if;
    if p_base_revision is null or p_base_revision<0 or id_text is null or event is distinct from 'av:'||id_text||':'||p_base_revision::text
       or (p_predecessor is not null and (jsonb_typeof(p_predecessor)<>'object' or octet_length(p_predecessor::text)>100000))
       or p_payload is null or jsonb_typeof(p_payload)<>'object' or octet_length(p_payload::text)>100000 then raise exception 'INVALID_PROGRESS_VERSION';end if;
    perform pg_advisory_xact_lock(hashtextextended(p_expected_user_id::text||':'||event,0));
    select * into a from private.student_activity_attempts where id=id_text::uuid and user_id=p_expected_user_id and record_protocol='legacy' for update;
    if found and (a.unit_key is distinct from unit or a.activity_type is distinct from kind) then raise exception 'ATTEMPT_UNAVAILABLE' using errcode='42501';end if;
    if a.id is not null then perform private.assert_student_activity_access(a.user_id,a.unit_key,a.vocabulary_id,a.activity_type);end if;
    historical:=exists(select from private.student_progress_event_receipts where user_id=p_expected_user_id and event_id=event
                       union all select from private.activity_confirmation_markers where user_id=p_expected_user_id and event_digest=sha256(convert_to(event,'UTF8')));
    digest:=sha256(jsonb_send(p_payload));
    if not historical then
        if a.id is null then raise exception 'ATTEMPT_UNAVAILABLE' using errcode='42501';end if;
        if a.progress_revision is null then raise exception 'PROGRESS_LEGACY_ATTEMPT';end if;
        if a.progress_revision<>p_base_revision or a.finished_at is not null or a.completed_at is not null then
            state:=private.read_versioned_activity_progress_owned_v1(p_expected_user_id,a.id);
            return state||jsonb_build_object('status',case when a.finished_at is not null or a.completed_at is not null then 'finished'
                when a.progress_revision=p_base_revision+1 and a.progress_digest=digest then 'duplicate' else 'stale' end);
        end if;
        -- An unacknowledged edit from this device can have a queued successor.
        -- Validate its actual parent, since another device can win the same version.
        if p_predecessor is not null and a.progress_digest is distinct from sha256(jsonb_send(p_predecessor)) then
            return private.read_versioned_activity_progress_owned_v1(p_expected_user_id,a.id)||jsonb_build_object('status','stale');
        end if;
        select * into activity from public.student_activity_progress where user_id=a.user_id and unit_key=unit and activity_type=kind;
        candidate:=not finished and not complete and activity.attempt_id=id_text and activity.score=score
               and not activity.verified and not activity.is_complete;
    end if;
    loop
        begin
            response:=private.submit_activity_with_protocol_v1(event,unit,coalesce(p_payload->'unitContext','{}'),kind,score,complete,finished,
                coalesce(p_payload->'details','{}'),coalesce(p_payload->'metrics','{}'),nullif(p_payload->'stateSnapshot','null'::jsonb),
                coalesce(p_payload->'activitySettings','{}'),coalesce(p_payload->>'clientId',''),coalesce((p_payload->>'isRequired')::boolean,false),
                id_text,true,coalesce(candidate,false));
            exit;
        exception when sqlstate 'PV002' then
            candidate:=false;
        when raise_exception then
            -- Different devices may legitimately compete for the same version slot.
            -- A retained operation can only replay its original payload.
            if historical and sqlerrm='The client event ID was already used for a different request.' and a.id is not null then
                return private.read_versioned_activity_progress_owned_v1(p_expected_user_id,a.id)||jsonb_build_object('status','stale');
            end if;
            raise;
        end;
    end loop;
    if historical then
        return jsonb_build_object('status','duplicate','revision',a.progress_revision,'progress',case when a.id is null then response else private.student_progress_delta_v2(a.user_id,a.unit_key,a.activity_type) end,
            'acceptedProgress',response,
            'acceptedRevision',p_base_revision+1);
    end if;
    update private.student_activity_attempts set progress_revision=p_base_revision+1,progress_digest=digest where id=a.id returning progress_revision into current_revision;
    return jsonb_build_object('status',case when candidate then 'saved' else 'retained' end,'revision',current_revision,'progress',response);
end;
$$;

do $$
declare f record;
begin
    for f in select p.oid::regprocedure sig from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='private' and p.proname in ('start_activity_attempt_with_protocol_v1','apply_activity_progress_with_protocol_v1','record_activity_result_with_protocol_v1','submit_activity_with_protocol_v1') loop
        execute format('revoke all on function %s from public,anon,authenticated',f.sig);
    end loop;
end $$;
revoke all on function private.start_versioned_activity_progress_owned_v1(uuid,text,text,text),
    private.read_versioned_activity_progress_owned_v1(uuid,uuid),private.save_versioned_activity_progress_owned_v1(uuid,integer,jsonb,jsonb)
    from public,anon;
grant execute on function private.start_versioned_activity_progress_owned_v1(uuid,text,text,text),
    private.read_versioned_activity_progress_owned_v1(uuid,uuid),private.save_versioned_activity_progress_owned_v1(uuid,integer,jsonb,jsonb)
    to authenticated;
create function public.start_versioned_activity_progress_owned_v1(p_expected_user_id uuid,p_unit_key text,p_vocabulary_id text,p_activity_type text)
returns jsonb language sql security invoker set search_path='' as $$
 select private.start_versioned_activity_progress_owned_v1(p_expected_user_id,p_unit_key,p_vocabulary_id,p_activity_type);
$$;
create function public.read_versioned_activity_progress_owned_v1(p_expected_user_id uuid,p_attempt_id uuid)
returns jsonb language sql security invoker set search_path='' as $$
 select private.read_versioned_activity_progress_owned_v1(p_expected_user_id,p_attempt_id);
$$;
create function public.save_versioned_activity_progress_owned_v1(p_expected_user_id uuid,p_base_revision integer,p_payload jsonb,p_predecessor jsonb default null)
returns jsonb language sql security invoker set search_path='' as $$
 select private.save_versioned_activity_progress_owned_v1(p_expected_user_id,p_base_revision,p_payload,p_predecessor);
$$;
revoke all on function public.start_versioned_activity_progress_owned_v1(uuid,text,text,text),public.read_versioned_activity_progress_owned_v1(uuid,uuid),
 public.save_versioned_activity_progress_owned_v1(uuid,integer,jsonb,jsonb) from public,anon;
grant execute on function public.start_versioned_activity_progress_owned_v1(uuid,text,text,text),public.read_versioned_activity_progress_owned_v1(uuid,uuid),
 public.save_versioned_activity_progress_owned_v1(uuid,integer,jsonb,jsonb) to authenticated;
notify pgrst,'reload schema';
commit;
