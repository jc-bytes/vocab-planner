-- Generated with scripts/check-database-function-contracts.mjs --write.
-- Reference for the effective functions. Apply changes through migrations.

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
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
        perform private.record_coin_action_v1(current_user_id,left('accept:'||event_id,240));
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

-- Owner: postgres | ACL: postgres=X/postgres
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

-- Owner: postgres | ACL: postgres=X/postgres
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
  if private.record_coin_action_v1(owner_id,'learning:'||attempt.id::text||':progress:'||p_accepted_revision::text,allow_duplicate=>true) then progress_award:=amount; end if;
  progress_award:=coalesce(progress_award,0);balance:=balance+progress_award;
 end if;
 amount:=(delta->>'completion')::integer;
 if amount>0 then
  if private.record_coin_action_v1(owner_id,'learning:'||attempt.id::text||':completion',allow_duplicate=>true) then completion_award:=amount; end if;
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

-- Owner: postgres | ACL: postgres=X/postgres
CREATE OR REPLACE FUNCTION private.can_claim_student_welcome_bonus_v1(wallet student_progress_summary)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
    select wallet.coins = 0
       and wallet.gift_coins = 0
       and wallet.total_coins_earned = 0
       and wallet.total_coins_spent = 0
       and wallet.total_coins_gifted = 0
       and not exists (
           select from private.coin_welcome_recipients where user_id = wallet.user_id
       );
$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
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

-- Owner: postgres | ACL: postgres=X/postgres
CREATE OR REPLACE FUNCTION private.find_processed_arcade_purchase_v1(owner_id uuid, event_id text, game text, client text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare entry private.processed_coin_actions;
begin
    select * into entry from private.processed_coin_actions
    where user_id=owner_id and action_key=private.pack_coin_action_key_v1(left('arcade:'||event_id,240));
    if not found or entry.arcade_cost is null then return null; end if;
    if entry.arcade_game is distinct from game or entry.arcade_client is distinct from coalesce(client,'') then
        raise exception 'The client event ID was already used for a different request.';
    end if;
    return jsonb_build_object('coinWallet',private.student_progress_wallet_v3(owner_id),
        'arcadeTime',private.arcade_time_wallet_v1(owner_id),'minuteSeconds',60,'coinCost',entry.arcade_cost);
end $function$;

-- Owner: postgres | ACL: postgres=X/postgres
CREATE OR REPLACE FUNCTION private.get_student_progress_event_receipt(p_user_id uuid, p_event_id text, p_operation text, p_request_hash text, p_unit_key text, p_activity_type text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
    result jsonb;
    frozen record;
    marker private.activity_confirmation_markers;
begin
    select r.operation,r.request_hash,
        private.expand_activity_receipt_v1(r.user_id,case when r.response_event_id is null
            then r.response_data else original.response_data end) as response
    into frozen from private.student_progress_event_receipts r
    left join private.student_progress_event_receipts original
      on original.user_id=r.user_id and original.event_id=r.response_event_id
      and original.operation='activity-progress-v2' and original.created_at=r.created_at
    where r.user_id=p_user_id and r.event_id=p_event_id;
    if found then
        if frozen.operation is distinct from p_operation or frozen.request_hash is distinct from p_request_hash then
            raise exception 'The client event ID was already used for a different request.';
        end if;
        if frozen.response is null then raise exception 'Missing original progress receipt.'; end if;
        return frozen.response;
    end if;
    select * into marker from private.activity_confirmation_markers
    where user_id=p_user_id and event_digest=sha256(convert_to(p_event_id,'UTF8'));
    if not found then return null; end if;
    if (case marker.operation when 2 then 'activity-progress-v2' else 'activity-progress-v3' end)
       is distinct from p_operation or encode(marker.request_hash,'hex') is distinct from p_request_hash then
        raise exception 'The client event ID was already used for a different request.';
    end if;
    if p_unit_key is not null and p_activity_type is not null then
        result := private.student_progress_delta_v2(p_user_id,trim(p_unit_key),trim(p_activity_type));
        if result ? 'activity' then
            -- Released clients copy bestAttempt.state into the editable resume
            -- position. An old acknowledgment must never rewind a newer game.
            return result #- '{activity,bestAttempt,state}';
        end if;
    end if;
    -- Released clients interpret an answer without activity as a full snapshot.
    result := private.student_progress_snapshot_v2(p_user_id);
    if result is null then raise exception 'Current student progress could not be loaded.'; end if;
    return result;
end;
$function$;

-- Owner: postgres | ACL: postgres=X/postgres
CREATE OR REPLACE FUNCTION private.get_student_progress_event_receipt(p_user_id uuid, p_event_id text, p_operation text, p_request_hash text)
 RETURNS jsonb
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
    select private.get_student_progress_event_receipt($1,$2,$3,$4,null,null);
$function$;

-- Owner: postgres | ACL: postgres=X/postgres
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
    perform private.ensure_student_progress_summary_v3(p_student_id);
    perform private.record_coin_action_v1(p_student_id,left('gift:'||event_id,240));
    update public.student_progress_summary
    set gift_coins = gift_coins + amount, version = version + 1, updated_at = now()
    where user_id = p_student_id;
    response_data := private.student_progress_wallet_v3(p_student_id);
    return private.store_student_progress_event_receipt(
        p_student_id, event_id, 'teacher-gift-v2', request_hash, response_data
    );
end;
$function$;

-- Owner: postgres | ACL: postgres=X/postgres
CREATE OR REPLACE FUNCTION private.maintain_aged_activity_confirmations(p_batch_size integer DEFAULT 2000)
 RETURNS TABLE(compacted bigint, expired bigint)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
    if p_batch_size is null or p_batch_size not between 1 and 20000 then raise exception 'Invalid activity confirmation batch size.'; end if;
    with candidates as (
        select m.user_id,m.event_digest from private.activity_confirmation_markers m
        where m.created_at < now() - interval '90 days'
        order by m.created_at limit p_batch_size for update of m skip locked
    ) delete from private.activity_confirmation_markers m using candidates c
        where (m.user_id,m.event_digest)=(c.user_id,c.event_digest);
    get diagnostics expired=row_count;
    with candidates as (
        select r.user_id,r.event_id from private.student_progress_event_receipts r
        where r.operation in ('activity-progress-v2','activity-progress-v3')
          and r.created_at < now()-interval '7 days' and r.created_at >= now()-interval '90 days'
          and r.request_hash ~ '^[0-9a-f]{64}$'
          and not exists (select from private.student_progress_event_receipts ref
              where ref.user_id=r.user_id and ref.response_event_id=r.event_id)
        order by r.created_at limit p_batch_size for update of r skip locked
    ), moved as (
        delete from private.student_progress_event_receipts r using candidates c
        where (r.user_id,r.event_id)=(c.user_id,c.event_id)
        returning r.user_id,r.event_id,r.operation,r.request_hash,r.created_at
    ) insert into private.activity_confirmation_markers (user_id,event_digest,operation,request_hash,created_at)
        select user_id,sha256(convert_to(event_id,'UTF8')),case operation when 'activity-progress-v2' then 2 else 3 end,
            decode(request_hash,'hex'),created_at from moved;
    get diagnostics compacted=row_count;
    return next;
end;
$function$;

-- Owner: postgres | ACL: postgres=X/postgres
CREATE OR REPLACE FUNCTION private.pack_coin_action_key_v1(key text)
 RETURNS bytea
 LANGUAGE sql
 IMMUTABLE STRICT
 SET search_path TO ''
AS $function$
 select case
 when key ~ '^activity:activity-v2:[0-9a-f]{64}$' then decode('01'||right(key,64),'hex')
 when key ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then decode('02'||replace(key,'-',''),'hex')
 when key ~ '^activity:activity-progress:[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then decode('03'||replace(right(key,36),'-',''),'hex')
 else decode('00','hex')||convert_to(key,'UTF8') end
$function$;

-- Owner: postgres | ACL: postgres=X/postgres
CREATE OR REPLACE FUNCTION private.prune_student_progress_operational_history(p_receipt_retention interval DEFAULT '90 days'::interval, p_cron_retention interval DEFAULT '30 days'::interval)
 RETURNS bigint
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
    deleted_receipts bigint;
begin
    if p_receipt_retention < interval '7 days' then raise exception 'Receipt retention must be at least 7 days.'; end if;
    if p_cron_retention < interval '7 days' then raise exception 'Cron retention must be at least 7 days.'; end if;
    delete from private.student_progress_event_receipts
    where created_at < now()-p_receipt_retention and (operation not in ('activity-progress-v2','activity-progress-v3')
       or created_at < now()-interval '90 days');
    get diagnostics deleted_receipts=row_count;
    delete from cron.job_run_details where end_time is not null and end_time < now()-p_cron_retention;
    return deleted_receipts;
end;
$function$;

-- Owner: postgres | ACL: postgres=X/postgres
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

-- Owner: postgres | ACL: postgres=X/postgres
CREATE OR REPLACE FUNCTION private.record_coin_action_v1(owner_id uuid, key text, purchase_cost integer DEFAULT NULL::integer, purchase_game text DEFAULT NULL::text, purchase_client text DEFAULT NULL::text, is_welcome boolean DEFAULT false, allow_duplicate boolean DEFAULT false)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
    insert into private.processed_coin_actions values
        (owner_id,private.pack_coin_action_key_v1(key),purchase_cost,purchase_game,purchase_client)
    on conflict do nothing;
    if not found then
        if allow_duplicate then return false; end if;
        raise unique_violation using message='This coin action was already processed.';
    end if;
    if is_welcome then
        insert into private.coin_welcome_recipients values (owner_id) on conflict do nothing;
    end if;
    return true;
end $function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION private.recover_student_arcade_minute_v1(p_event_id text, p_game_id text, p_client_id text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
    current_user_id uuid := auth.uid();
    client_event_id text := left(trim(coalesce(p_event_id, '')), 240);
    game_id text := left(trim(coalesce(p_game_id, '')), 120);
    receipt private.student_progress_event_receipts;
    coin_cost integer;
    request_hash text;
    cached_response jsonb;
begin
    if current_user_id is null then raise exception 'You must be signed in to recover Arcade time.' using errcode='42501'; end if;
    if client_event_id = '' or length(client_event_id) < 8 then raise exception 'A unique client event ID is required.'; end if;
    if game_id = '' then raise exception 'A game ID is required.'; end if;
    -- Match the purchase lock. A lookup that waits for an original purchase sees
    -- its committed receipt; an absent receipt can never fall through to debit.
    perform pg_advisory_xact_lock(hashtextextended(current_user_id::text || ':' || client_event_id, 0));
    select * into receipt from private.student_progress_event_receipts
        where user_id = current_user_id and event_id = client_event_id;
    if not found then
        cached_response:=private.find_processed_arcade_purchase_v1(current_user_id,client_event_id,game_id,p_client_id);
        if cached_response is null then return jsonb_build_object('receiptFound',false); end if;
        return jsonb_build_object('receiptFound',true,'purchase',cached_response);
    end if;
    if receipt.operation <> 'arcade-minute-v1' then
        raise exception 'The client event ID was already used for a different request.';
    end if;
    coin_cost := (receipt.response_data ->> 'coinCost')::integer;
    if coin_cost is null or coin_cost < 1 or coin_cost > 10000 then raise exception 'The Arcade receipt is invalid.'; end if;
    request_hash := private.student_progress_event_hash('arcade-minute-v1', jsonb_build_object(
        'gameId', game_id, 'coinCost', coin_cost, 'clientId', coalesce(p_client_id, '')
    ));
    cached_response := private.get_student_progress_event_receipt(
        current_user_id, client_event_id, 'arcade-minute-v1', request_hash
    );
    return jsonb_build_object('receiptFound', true, 'purchase', cached_response || jsonb_build_object(
        'coinWallet', private.student_progress_wallet_v3(current_user_id),
        'arcadeTime', private.arcade_time_wallet_v1(current_user_id)
    ));
end;
$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION private.save_versioned_activity_progress_owned_v1(p_expected_user_id uuid, p_base_revision integer, p_payload jsonb, p_predecessor jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
    a private.student_activity_attempts; activity public.student_activity_progress; state jsonb; response jsonb; current_revision integer;
    id_text text:=p_payload->>'attemptId'; event text:=p_payload->>'eventId'; unit text:=p_payload->>'unitKey'; kind text:=p_payload->>'activityType';
    score numeric:=(p_payload->>'score')::numeric; finished boolean:=coalesce((p_payload->>'isFinished')::boolean,false);
    complete boolean:=coalesce((p_payload->>'isComplete')::boolean,false); candidate boolean:=false;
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
$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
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
    perform private.record_coin_action_v1(current_user_id,left('spend:'||event_id,240));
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

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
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

    cached_response := private.find_processed_arcade_purchase_v1(current_user_id,client_event_id,game_id,p_client_id);
    if cached_response is not null then return cached_response; end if;
    summary_row := private.ensure_student_progress_summary_v3(current_user_id);
    wallet := private.ensure_arcade_time_wallet_v1(current_user_id);
    coin_balance := summary_row.coins;

    if wallet.available_seconds < 60 then
        raise exception 'Complete another formative activity before continuing the Arcade.';
    end if;
    if coin_balance < coin_cost then raise exception 'Not enough coins.'; end if;

    coin_balance := coin_balance - coin_cost;
    next_seconds := wallet.available_seconds - 60;

    perform private.record_coin_action_v1(current_user_id,left('arcade:'||client_event_id,240),coin_cost,game_id,coalesce(p_client_id,''));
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

-- Owner: postgres | ACL: postgres=X/postgres
CREATE OR REPLACE FUNCTION private.store_student_progress_event_receipt(p_user_id uuid, p_event_id text, p_operation text, p_request_hash text, p_response jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
    original_response jsonb := coalesce(p_response, '{}'::jsonb);
    shared_event text;
begin
    if jsonb_typeof(original_response) <> 'object' then
        raise exception 'A progress receipt response must be an object.' using errcode = '23514';
    end if;
    if p_operation = 'activity-progress-v3' and pg_column_size(original_response) > 256 then
        select r.event_id into shared_event
        from private.student_progress_event_receipts r
        where r.user_id = p_user_id and r.event_id = 'activity-v2:' || p_request_hash
            and r.operation = 'activity-progress-v2' and r.created_at = now()
            and private.expand_activity_receipt_v1(r.user_id, r.response_data)::text = original_response::text;
    end if;
    insert into private.student_progress_event_receipts (
        user_id, event_id, operation, request_hash, response_data, response_event_id
    ) values (
        p_user_id, p_event_id, p_operation, p_request_hash,
        case when shared_event is not null then '{}'::jsonb
             when p_operation in ('activity-progress-v2', 'activity-progress-v3')
                 then private.pack_activity_receipt_v1(p_user_id, original_response)
             else original_response end, shared_event
    ) on conflict (user_id, event_id) do nothing;

    if found then return original_response; end if;
    return private.get_student_progress_event_receipt(p_user_id, p_event_id, p_operation, p_request_hash);
end;
$function$;

-- Owner: postgres | ACL: postgres=X/postgres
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

-- Owner: postgres | ACL: postgres=X/postgres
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

-- Owner: postgres | ACL: postgres=X/postgres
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
