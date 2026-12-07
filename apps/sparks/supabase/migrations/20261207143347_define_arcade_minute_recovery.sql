-- Define paid Arcade minute recovery in full after the compact coin action migration.
-- The lookup supports both the original receipt and the retained purchase record.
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
