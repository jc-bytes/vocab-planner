BEGIN;
SET LOCAL lock_timeout='3s';
-- Do not accidentally replace a later financial rule with an earlier body. Regenerate against the actual preceding stage.
DO $$ DECLARE changed text;BEGIN SELECT string_agg(v.signature,', ') INTO changed FROM (VALUES ('private.accept_student_gift_coins_v2(text,text)','5235745919f57884d68f7a5316cea00f'),
('private.apply_activity_progress_with_protocol_v1(text,text,jsonb,text,numeric,boolean,jsonb,jsonb,text,boolean,text,boolean,boolean)','9fd854b4b1d59dd139342dc62c2df229'),
('private.apply_learning_progress_rewards_v1(uuid,bigint)','45d62bc67be1f15f75521a1db7458b5f'),
('private.claim_student_welcome_bonus_v2(text,text)','3ac6fd4d5669b28ee20266c6be8aab6c'),
('private.gift_student_coins_v2(text,uuid,integer,text)','3b738858e23a9c25c19443581d503379'),
('private.spend_student_coins_v2(text,integer,text,text,text)','f53262c6ce91e9192a35beb03d143669'),
('private.start_student_arcade_minute_v1(text,text,text)','38cd866e7a65a7f962ea6ac9dd11ef63'),
('private.student_progress_snapshot_v2(uuid)','4eeb1fd10d3b3c195b731c2954b0d7ca'))v(signature,body_md5) LEFT JOIN pg_proc p ON p.oid=to_regprocedure(v.signature) WHERE md5(p.prosrc) IS DISTINCT FROM v.body_md5; IF changed IS NOT NULL THEN RAISE EXCEPTION 'Wallet routines changed. Refresh the candidate against: %',changed;END IF;END $$;
-- The source stays visible and locked until every old event has been checked.
LOCK TABLE public.student_coin_ledger IN ACCESS EXCLUSIVE MODE;
DO $$ BEGIN IF EXISTS (SELECT FROM pg_publication_tables WHERE schemaname='public' AND tablename='student_coin_ledger') THEN
 RAISE EXCEPTION 'Wallet is published for replication. Review the publication before switching its physical table.'; END IF; END $$;
CREATE TABLE private.wallet_devices(user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
 slot integer GENERATED ALWAYS AS IDENTITY,client_id text COLLATE "C" NOT NULL CHECK(octet_length(client_id)<=256),PRIMARY KEY(user_id,slot),UNIQUE(user_id,client_id));
CREATE TABLE private.wallet_entries(id bigint GENERATED ALWAYS AS IDENTITY,user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
 event_key text NOT NULL CHECK(length(event_key) BETWEEN 1 AND 240),event_type text NOT NULL CHECK(event_type IN('earn','spend','gift','accept_gift','welcome','adjustment','legacy')),
 amount integer NOT NULL CHECK(amount<>0),balance_after integer CHECK(balance_after IS NULL OR balance_after>=0),source text NOT NULL DEFAULT '',description text NOT NULL DEFAULT '',
 metadata jsonb DEFAULT '{}'::jsonb,created_at timestamptz NOT NULL DEFAULT now(),device_slot integer,metadata_mode smallint NOT NULL DEFAULT 0,
 FOREIGN KEY(user_id,device_slot) REFERENCES private.wallet_devices(user_id,slot),
 CHECK((metadata_mode=0 AND device_slot IS NULL AND metadata IS NOT NULL AND jsonb_typeof(metadata)='object') OR
 (metadata_mode IN(1,2) AND device_slot IS NOT NULL AND metadata IS NULL AND (metadata_mode<>2 OR source='activity')) OR
 (metadata_mode=3 AND device_slot IS NOT NULL AND metadata IS NOT NULL AND jsonb_typeof(metadata)='object' AND NOT(metadata?'clientId'))));
ALTER TABLE private.wallet_entries ENABLE ROW LEVEL SECURITY;ALTER TABLE private.wallet_devices ENABLE ROW LEVEL SECURITY;
CREATE POLICY wallet_entries_self ON private.wallet_entries FOR SELECT TO authenticated USING(user_id=(SELECT auth.uid()));
CREATE POLICY wallet_devices_self ON private.wallet_devices FOR SELECT TO authenticated USING(user_id=(SELECT auth.uid()));
REVOKE ALL ON private.wallet_devices,private.wallet_entries FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON private.wallet_devices,private.wallet_entries TO authenticated;GRANT ALL ON private.wallet_devices,private.wallet_entries TO service_role;
GRANT USAGE,SELECT ON SEQUENCE private.wallet_devices_slot_seq,private.wallet_entries_id_seq TO service_role;
CREATE FUNCTION private.wallet_metadata_fields_v1(src text,descr text,original jsonb,OUT mode smallint,OUT residual jsonb) RETURNS record
LANGUAGE sql IMMUTABLE SET search_path='' AS $$ WITH candidate AS(SELECT original-'clientId' AS rest) SELECT
 CASE WHEN rest='{}'::jsonb THEN 1 WHEN src='activity' AND rest=jsonb_build_object('activityType',descr) THEN 2 ELSE 3 END::smallint,
 CASE WHEN rest='{}'::jsonb OR (src='activity' AND rest=jsonb_build_object('activityType',descr)) THEN NULL ELSE rest END FROM candidate $$;
CREATE FUNCTION private.wallet_original_metadata_v1(mode smallint,residual jsonb,descr text,client text) RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path='' AS $$ SELECT
 CASE mode WHEN 0 THEN residual WHEN 1 THEN jsonb_build_object('clientId',client) WHEN 2 THEN jsonb_build_object('clientId',client,'activityType',descr) ELSE residual||jsonb_build_object('clientId',client) END $$;
REVOKE ALL ON FUNCTION private.wallet_metadata_fields_v1(text,text,jsonb),private.wallet_original_metadata_v1(smallint,jsonb,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION private.wallet_metadata_fields_v1(text,text,jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION private.wallet_original_metadata_v1(smallint,jsonb,text,text) TO authenticated,service_role;
INSERT INTO private.wallet_devices(user_id,client_id)
 SELECT DISTINCT user_id,(metadata->>'clientId') COLLATE "C" FROM public.student_coin_ledger WHERE jsonb_typeof(metadata->'clientId')='string' AND octet_length(metadata->>'clientId')<=256 ORDER BY 1,2;
INSERT INTO private.wallet_entries(id,user_id,event_key,event_type,amount,balance_after,source,description,metadata,created_at,device_slot,metadata_mode) OVERRIDING SYSTEM VALUE
 SELECT o.id,o.user_id,o.event_key,o.event_type,o.amount,o.balance_after,o.source,o.description,CASE WHEN d.slot IS NULL THEN o.metadata ELSE fields.residual END,o.created_at,d.slot,
 CASE WHEN d.slot IS NULL THEN 0 ELSE fields.mode END FROM public.student_coin_ledger o LEFT JOIN private.wallet_devices d ON d.user_id=o.user_id AND d.client_id=o.metadata->>'clientId' AND jsonb_typeof(o.metadata->'clientId')='string'
 CROSS JOIN LATERAL private.wallet_metadata_fields_v1(o.source,o.description,o.metadata) fields ORDER BY o.id;
ALTER TABLE private.wallet_entries ADD PRIMARY KEY(id),ADD UNIQUE(user_id,event_key);CREATE INDEX wallet_entries_user_created_idx ON private.wallet_entries(user_id,created_at DESC);
DO $$ DECLARE old_head bigint; used boolean; biggest bigint;
BEGIN
 IF EXISTS(SELECT FROM public.student_coin_ledger o FULL JOIN private.wallet_entries e USING(id) LEFT JOIN private.wallet_devices d ON (d.user_id,d.slot)=(e.user_id,e.device_slot)
  WHERE o.id IS NULL OR e.id IS NULL OR (o.user_id,o.event_key,o.event_type,o.amount,o.balance_after,o.source,o.description,o.created_at) IS DISTINCT FROM (e.user_id,e.event_key,e.event_type,e.amount,e.balance_after,e.source,e.description,e.created_at)
  OR jsonb_send(o.metadata) IS DISTINCT FROM jsonb_send(private.wallet_original_metadata_v1(e.metadata_mode,e.metadata,e.description,d.client_id))) THEN RAISE EXCEPTION 'Wallet backfill changed a transaction'; END IF;
 EXECUTE format('SELECT last_value,is_called FROM %s',pg_get_serial_sequence('public.student_coin_ledger','id')::regclass) INTO old_head,used;
 SELECT max(id) INTO biggest FROM private.wallet_entries;PERFORM setval(pg_get_serial_sequence('private.wallet_entries','id')::regclass,greatest(old_head,coalesce(biggest,old_head)),used OR coalesce(biggest>=old_head,false));
END $$;
-- Keep privileged live updates and dumps able to read and restore packed rows.
-- The compact row still obeys the original object and 16 KiB metadata limit.
CREATE FUNCTION private.pack_wallet_entry_v1() RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$
DECLARE original jsonb; device text;
BEGIN
 IF NEW.metadata_mode<>0 THEN
   SELECT d.client_id INTO STRICT device FROM private.wallet_devices d WHERE d.user_id=NEW.user_id AND d.slot=NEW.device_slot;
   original:=private.wallet_original_metadata_v1(NEW.metadata_mode,NEW.metadata,NEW.description,device);
 ELSE original:=NEW.metadata; END IF;
 IF original IS NULL OR jsonb_typeof(original)<>'object' OR octet_length(original::text)>16384 THEN RAISE EXCEPTION 'Invalid wallet metadata' USING ERRCODE='23514'; END IF;
 IF NEW.metadata_mode<>0 THEN RETURN NEW;END IF;
 NEW.device_slot:=NULL;IF jsonb_typeof(original->'clientId') IS DISTINCT FROM 'string' THEN RETURN NEW; END IF;
 device:=original->>'clientId';IF octet_length(device)>256 THEN RETURN NEW;END IF;
 SELECT d.slot INTO NEW.device_slot FROM private.wallet_devices d WHERE d.user_id=NEW.user_id AND d.client_id=device;
 IF FOUND THEN SELECT f.mode,f.residual INTO NEW.metadata_mode,NEW.metadata FROM private.wallet_metadata_fields_v1(NEW.source,NEW.description,original) f; END IF;RETURN NEW;
END $$;
CREATE TRIGGER pack_wallet_entry BEFORE INSERT OR UPDATE OF user_id,source,description,metadata,device_slot,metadata_mode ON private.wallet_entries FOR EACH ROW EXECUTE FUNCTION private.pack_wallet_entry_v1();
-- After-insert runs only for an accepted event. A duplicate with an unknown device cannot grow the dictionary.
CREATE FUNCTION private.register_wallet_event_device_v1() RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$
DECLARE device text:=NEW.metadata->>'clientId'; slot_id integer;
BEGIN
 INSERT INTO private.wallet_devices(user_id,client_id) VALUES(NEW.user_id,device) ON CONFLICT(user_id,client_id) DO NOTHING RETURNING slot INTO slot_id;
 IF NOT FOUND THEN SELECT d.slot INTO STRICT slot_id FROM private.wallet_devices d WHERE d.user_id=NEW.user_id AND d.client_id=device; END IF;
 UPDATE private.wallet_entries e SET device_slot=slot_id,metadata_mode=f.mode,metadata=f.residual FROM private.wallet_metadata_fields_v1(NEW.source,NEW.description,NEW.metadata) f WHERE e.id=NEW.id; RETURN NULL;
END $$;
CREATE TRIGGER register_wallet_event_device AFTER INSERT OR UPDATE OF user_id,source,description,metadata ON private.wallet_entries FOR EACH ROW
 WHEN(NEW.metadata_mode=0 AND jsonb_typeof(NEW.metadata->'clientId')='string' AND octet_length(NEW.metadata->>'clientId')<=256) EXECUTE FUNCTION private.register_wallet_event_device_v1();
REVOKE ALL ON FUNCTION private.pack_wallet_entry_v1(),private.register_wallet_event_device_v1() FROM PUBLIC,anon,authenticated;
-- No CASCADE. An undiscovered dependent table, view or row type stops this migration without disturbing the original.
DROP TABLE public.student_coin_ledger RESTRICT;
CREATE VIEW public.student_coin_ledger WITH(security_invoker=true) AS SELECT e.id,e.user_id,e.event_key,e.event_type,e.amount,e.balance_after,e.source,e.description,
 private.wallet_original_metadata_v1(e.metadata_mode,e.metadata,e.description,d.client_id) AS metadata,e.created_at FROM private.wallet_entries e LEFT JOIN private.wallet_devices d ON (d.user_id,d.slot)=(e.user_id,e.device_slot);
ALTER VIEW public.student_coin_ledger ALTER COLUMN source SET DEFAULT '';
ALTER VIEW public.student_coin_ledger ALTER COLUMN description SET DEFAULT '';
ALTER VIEW public.student_coin_ledger ALTER COLUMN metadata SET DEFAULT '{}'::jsonb;
ALTER VIEW public.student_coin_ledger ALTER COLUMN created_at SET DEFAULT now();
REVOKE ALL ON public.student_coin_ledger FROM PUBLIC,anon,authenticated,service_role; GRANT SELECT ON public.student_coin_ledger TO authenticated;GRANT SELECT,INSERT,UPDATE,DELETE ON public.student_coin_ledger TO service_role;
CREATE FUNCTION private.write_wallet_compatibility_v1() RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$
DECLARE prior private.wallet_entries; prior_client text;
BEGIN
 IF TG_OP<>'INSERT' THEN
  SELECT * INTO prior FROM private.wallet_entries WHERE id=OLD.id FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL;END IF;
  IF prior.device_slot IS NOT NULL THEN SELECT d.client_id INTO STRICT prior_client FROM private.wallet_devices d WHERE (d.user_id,d.slot)=(prior.user_id,prior.device_slot);END IF;
  IF (prior.user_id,prior.event_key,prior.event_type,prior.amount,prior.balance_after,prior.source,prior.description,prior.created_at)
    IS DISTINCT FROM (OLD.user_id,OLD.event_key,OLD.event_type,OLD.amount,OLD.balance_after,OLD.source,OLD.description,OLD.created_at)
    OR jsonb_send(private.wallet_original_metadata_v1(prior.metadata_mode,prior.metadata,prior.description,prior_client)) IS DISTINCT FROM jsonb_send(OLD.metadata)
   THEN RAISE EXCEPTION 'Wallet event changed during maintenance. Retry.' USING ERRCODE='40001';END IF;
 END IF;
 IF TG_OP='DELETE' THEN DELETE FROM private.wallet_entries WHERE id=OLD.id;IF FOUND THEN RETURN OLD;END IF;RETURN NULL;END IF;
 IF TG_OP='INSERT' THEN
  IF NEW.id IS NOT NULL THEN RAISE EXCEPTION 'Wallet event ID is generated automatically' USING ERRCODE='428C9';END IF;
  INSERT INTO private.wallet_entries(user_id,event_key,event_type,amount,balance_after,source,description,metadata,created_at) VALUES(NEW.user_id,NEW.event_key,NEW.event_type,NEW.amount,NEW.balance_after,NEW.source,NEW.description,NEW.metadata,NEW.created_at) RETURNING id INTO NEW.id;
 ELSE
  IF NEW.id IS DISTINCT FROM OLD.id THEN RAISE EXCEPTION 'Wallet event ID is generated automatically' USING ERRCODE='428C9'; END IF;
  UPDATE private.wallet_entries SET user_id=NEW.user_id,event_key=NEW.event_key,event_type=NEW.event_type,amount=NEW.amount,balance_after=NEW.balance_after,source=NEW.source,description=NEW.description,metadata=NEW.metadata,created_at=NEW.created_at,device_slot=NULL,metadata_mode=0 WHERE id=OLD.id;
  IF NOT FOUND THEN RETURN NULL;END IF;
 END IF;RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION private.write_wallet_compatibility_v1() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER write_wallet_compatibility INSTEAD OF INSERT OR UPDATE OR DELETE ON public.student_coin_ledger FOR EACH ROW EXECUTE FUNCTION private.write_wallet_compatibility_v1();
-- VACUUM accepts physical tables. Preserve the installed daily schedule and every other target.
SELECT cron.schedule(jobname,schedule,regexp_replace(command,'\mpublic\.student_coin_ledger\M','private.wallet_entries, private.wallet_devices','g'))
FROM cron.job WHERE jobname='sparks-daily-student-storage-cleanup' AND command~'\mpublic\.student_coin_ledger\M';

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
    next_coin_data jsonb;
    balance integer;
    gift_coins integer;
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
    next_coin_data := private.normalize_coin_data(summary_row.coin_data);
    gift_coins := (next_coin_data ->> 'giftCoins')::integer;
    if gift_coins > 0 then
        balance := (next_coin_data ->> 'balance')::integer + gift_coins;
        next_coin_data := jsonb_set(next_coin_data, '{balance}', to_jsonb(balance), true);
        next_coin_data := jsonb_set(next_coin_data, '{giftCoins}', '0'::jsonb, true);
        next_coin_data := jsonb_set(
            next_coin_data, '{totalGifted}',
            to_jsonb((next_coin_data ->> 'totalGifted')::integer + gift_coins), true
        );
        insert into private.wallet_entries (
            user_id, event_key, event_type, amount, balance_after, source, description, metadata
        ) values (
            current_user_id, left('accept:' || event_id, 240), 'accept_gift', gift_coins, balance,
            'teacher', 'Accepted gift from teacher', jsonb_build_object('clientId', coalesce(p_client_id, ''))
        );
        update public.student_progress_summary
        set coins = balance, coin_data = next_coin_data,
            version = version + 1, updated_at = now()
        where user_id = current_user_id;
    end if;
    response_data := private.student_progress_wallet_v3(current_user_id);
    return private.store_student_progress_event_receipt(
        current_user_id, event_id, 'accept-gift-v2', request_hash, response_data
    );
end;
$function$
;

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
$function$
;

CREATE OR REPLACE FUNCTION private.apply_learning_progress_rewards_v1(p_attempt_id uuid, p_accepted_revision bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
<<bridge>>
declare owner_id uuid;attempt private.learning_result_attempts;result private.learning_result_results;task private.learning_result_tasks;
 summary public.student_progress_summary;old_activity public.student_activity_progress;vocabulary public.vocabularies;material_version private.class_material_versions;
 context jsonb;settings jsonb:='{}'::jsonb;required_activity boolean:=false;metric numeric:=0;old_score numeric:=0;old_complete boolean:=false;new_complete boolean;
 old_plays integer:=0;old_earned integer:=0;delta jsonb;progress_award integer:=0;completion_award integer:=0;xp_award integer:=0;amount integer;balance integer;coin_data jsonb;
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
 coin_data:=private.normalize_coin_data(summary.coin_data);balance:=(coin_data->>'balance')::integer;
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
 coin_data:=jsonb_set(coin_data,'{balance}',to_jsonb(balance));
 coin_data:=jsonb_set(coin_data,'{totalEarned}',to_jsonb((coin_data->>'totalEarned')::integer+progress_award+completion_award));
 if progress_award+completion_award+xp_award>0 then update public.student_progress_summary set coins=balance,coin_data=bridge.coin_data,total_xp=total_xp+xp_award,version=version+1,updated_at=now() where user_id=owner_id;end if;
 update private.learning_result_attempts set bridge_revision=p_accepted_revision,accepted_validation=case
        when result.validation_status='validated' and result.full_task_finished_at is not null then null
        else accepted_validation end,originals_applied_at=case when result.attempt_id is not null then coalesce(originals_applied_at,now()) else originals_applied_at end,completion_applied_at=case when completed_now then now() else completion_applied_at end where id=attempt.id;
 return jsonb_build_object('coins',progress_award+completion_award,'xp',xp_award);
end $function$
;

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
    next_coin_data jsonb;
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
    next_coin_data := private.normalize_coin_data(summary_row.coin_data);
    eligible := (next_coin_data ->> 'balance')::integer = 0
        and (next_coin_data ->> 'giftCoins')::integer = 0
        and (next_coin_data ->> 'totalEarned')::integer = 0
        and (next_coin_data ->> 'totalSpent')::integer = 0
        and (next_coin_data ->> 'totalGifted')::integer = 0
        and not exists (
            select 1 from private.wallet_entries
            where user_id = current_user_id and source = 'welcome'
        );
    if eligible then
        next_coin_data := jsonb_build_object(
            'balance', 100, 'giftCoins', 0, 'totalEarned', 100,
            'totalSpent', 0, 'totalGifted', 0
        );
        insert into private.wallet_entries (
            user_id, event_key, event_type, amount, balance_after, source, description, metadata
        ) values (
            current_user_id, left('welcome:' || event_id, 240), 'welcome', 100, 100,
            'welcome', 'Welcome bonus!', jsonb_build_object('clientId', coalesce(p_client_id, ''))
        );
        update public.student_progress_summary
        set coins = 100, coin_data = next_coin_data,
            version = version + 1, updated_at = now()
        where user_id = current_user_id;
    end if;
    response_data := private.student_progress_wallet_v3(current_user_id);
    return private.store_student_progress_event_receipt(
        current_user_id, event_id, 'welcome-bonus-v2', request_hash, response_data
    );
end;
$function$
;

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
    next_coin_data jsonb;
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
    next_coin_data := private.normalize_coin_data(summary_row.coin_data);
    next_coin_data := jsonb_set(
        next_coin_data, '{giftCoins}',
        to_jsonb((next_coin_data ->> 'giftCoins')::integer + amount), true
    );
    insert into private.wallet_entries (
        user_id, event_key, event_type, amount, balance_after, source, description, metadata
    ) values (
        p_student_id, left('gift:' || event_id, 240), 'gift', amount,
        (next_coin_data ->> 'balance')::integer, 'teacher',
        left(coalesce(p_message, 'Gift from teacher'), 500),
        jsonb_build_object('teacherId', teacher_id)
    );
    update public.student_progress_summary
    set coin_data = next_coin_data, version = version + 1, updated_at = now()
    where user_id = p_student_id;
    response_data := private.student_progress_wallet_v3(p_student_id);
    return private.store_student_progress_event_receipt(
        p_student_id, event_id, 'teacher-gift-v2', request_hash, response_data
    );
end;
$function$
;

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
    next_coin_data jsonb;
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
    next_coin_data := private.normalize_coin_data(summary_row.coin_data);
    balance := (next_coin_data ->> 'balance')::integer;
    if balance < amount then raise exception 'Not enough coins.'; end if;
    balance := balance - amount;
    next_coin_data := jsonb_set(next_coin_data, '{balance}', to_jsonb(balance), true);
    next_coin_data := jsonb_set(
        next_coin_data, '{totalSpent}',
        to_jsonb((next_coin_data ->> 'totalSpent')::integer + amount), true
    );
    insert into private.wallet_entries (
        user_id, event_key, event_type, amount, balance_after, source, description, metadata
    ) values (
        current_user_id, left('spend:' || event_id, 240), 'spend', -amount, balance,
        left(coalesce(p_source, 'game'), 120), left(coalesce(p_description, ''), 500),
        jsonb_build_object('clientId', coalesce(p_client_id, ''))
    );
    update public.student_progress_summary
    set coins = balance, coin_data = next_coin_data,
        version = version + 1, updated_at = now()
    where user_id = current_user_id;
    response_data := private.student_progress_wallet_v3(current_user_id);
    return private.store_student_progress_event_receipt(
        current_user_id, event_id, 'spend-coins-v2', request_hash, response_data
    );
end;
$function$
;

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
    next_coin_data jsonb;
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
    next_coin_data := private.normalize_coin_data(summary_row.coin_data);
    coin_balance := (next_coin_data ->> 'balance')::integer;

    if wallet.available_seconds < 60 then
        raise exception 'Complete another formative activity before continuing the Arcade.';
    end if;
    if coin_balance < coin_cost then raise exception 'Not enough coins.'; end if;

    coin_balance := coin_balance - coin_cost;
    next_seconds := wallet.available_seconds - 60;
    next_coin_data := jsonb_set(next_coin_data, '{balance}', to_jsonb(coin_balance), true);
    next_coin_data := jsonb_set(
        next_coin_data, '{totalSpent}',
        to_jsonb((next_coin_data ->> 'totalSpent')::integer + coin_cost), true
    );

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
    set coins = coin_balance, coin_data = next_coin_data,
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
$function$
;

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
        'coinData', summary.coin_data,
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
$function$
;

NOTIFY pgrst, 'reload schema';
COMMIT;
