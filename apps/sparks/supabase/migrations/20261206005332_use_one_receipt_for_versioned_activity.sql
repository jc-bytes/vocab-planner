-- Keep legacy retries intact while retaining one receipt per versioned result.
begin;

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

    if reward > 0 and not private.record_coin_action_v1(current_user_id,left('activity:'||event_id,240),allow_duplicate=>true) then
        reward:=0;
    end if;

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


    update public.student_progress_summary
    set total_xp = total_xp + xp_awarded,
        coins = next_balance,
        total_coins_earned = total_coins_earned + reward,
        version = version + 1,
        updated_at = now()
    where user_id = current_user_id;

    response_data := private.student_progress_delta_v2(current_user_id, v_unit_key, v_activity_type);
    -- Versioned saves are serialized by attempt revision. Their outer v3 writer
    -- stores the only replay response, after completing the attempt and grading.
    if p_compact or p_version_aware then
        return response_data;
    end if;
    return private.store_student_progress_event_receipt(
        current_user_id, event_id, 'activity-progress-v2', request_hash, response_data
    );
end;
$function$;

commit;
