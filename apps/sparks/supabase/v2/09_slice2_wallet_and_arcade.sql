-- Sparks v2 Slice 2: Unified Wallet, Arcade Time, Welcome Bonus, Spend & Gift RPCs
-- Backed exclusively by sparks.student_wallets + 14-day sparks.wallet_dedup_keys
-- (zero receipt tables, zero Arcade time ledger, shared-device owner binding enforced).

begin;

create or replace function sparks.wallet_json(w sparks.student_wallets)
returns jsonb
language sql
immutable strict
set search_path = ''
as $$
    select jsonb_build_object(
        'userId', w.user_id,
        'coins', w.coins,
        'totalXp', w.total_xp,
        'version', w.version,
        'coinData', jsonb_build_object(
            'balance', w.coins,
            'giftCoins', w.gift_coins,
            'totalEarned', w.total_coins_earned,
            'totalSpent', w.total_coins_spent,
            'totalGifted', w.total_coins_gifted
        ),
        'canClaimWelcomeBonus', (not w.welcome_claimed and w.coins = 0 and w.total_coins_earned = 0),
        'updatedAt', w.updated_at
    );
$$;

create or replace function sparks.arcade_time_json(w sparks.student_wallets)
returns jsonb
language sql
immutable strict
set search_path = ''
as $$
    select jsonb_build_object(
        'userId', w.user_id,
        'availableSeconds', w.arcade_seconds,
        'availableMinutes', floor(w.arcade_seconds / 60.0)::int,
        'lifetimeEarnedSeconds', w.arcade_earned_seconds,
        'lifetimeUsedSeconds', w.arcade_used_seconds,
        'updatedAt', w.updated_at
    );
$$;

create or replace function sparks.v2_get_own_arcade_time()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_wallet sparks.student_wallets;
begin
    if v_user is null then raise exception 'Authentication required.' using errcode = '42501'; end if;
    v_wallet := sparks.ensure_wallet(v_user);
    return sparks.arcade_time_json(v_wallet);
end;
$$;

-- Replace earlier signatures cleanly to avoid overload ambiguity.
drop function if exists sparks.v2_start_arcade_minute(text, text, text);
create or replace function sparks.v2_start_arcade_minute(
    p_event_id text,
    p_game_id text,
    p_client_id text default '',
    p_expected_user_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_key bytea;
    v_existing sparks.wallet_dedup_keys;
    v_wallet sparks.student_wallets;
    v_cost smallint := 10;
begin
    if v_user is null then raise exception 'You must be signed in to play.' using errcode = '42501'; end if;
    if p_expected_user_id is not null and p_expected_user_id <> v_user then
        raise exception 'The authenticated student does not own this Arcade purchase.' using errcode = '42501';
    end if;
    if length(trim(coalesce(p_event_id, ''))) < 8 then raise exception 'A unique client event ID is required.'; end if;
    if trim(coalesce(p_game_id, '')) = '' then raise exception 'A game ID is required.'; end if;

    perform pg_advisory_xact_lock(hashtextextended('arcade:' || v_user::text || ':' || p_event_id, 0));
    v_key := sparks.pack_action_key('arcade:' || p_event_id);

    select * into v_existing
    from sparks.wallet_dedup_keys
    where user_id = v_user and action_key = v_key;

    if found then
        if v_existing.arcade_game is distinct from trim(p_game_id)
           or v_existing.arcade_client is distinct from coalesce(p_client_id, '') then
            raise exception 'The client event ID was already used for a different request.';
        end if;
        v_wallet := sparks.ensure_wallet(v_user);
        return jsonb_build_object(
            'replayed', true,
            'minuteSeconds', 60,
            'coinCost', v_existing.arcade_cost,
            'coinWallet', sparks.wallet_json(v_wallet),
            'arcadeTime', sparks.arcade_time_json(v_wallet),
            'coins', v_wallet.coins,
            'arcadeSeconds', v_wallet.arcade_seconds
        );
    end if;

    select least(10000, greatest(1, coalesce((s.settings -> 'gamification' ->> 'exchangeRate')::int, 10)))::smallint
    into v_cost
    from sparks.school_memberships m
    join sparks.schools s on s.id = m.school_id
    where m.user_id = v_user and m.active
    limit 1;
    v_cost := coalesce(v_cost, 10);

    v_wallet := sparks.ensure_wallet(v_user);
    if v_wallet.arcade_seconds < 60 then
        raise exception 'Complete another formative activity before continuing the Arcade.';
    end if;
    if v_wallet.coins < v_cost then
        raise exception 'Not enough coins.';
    end if;

    insert into sparks.wallet_dedup_keys (user_id, action_key, arcade_cost, arcade_game, arcade_client)
    values (v_user, v_key, v_cost, trim(p_game_id), coalesce(p_client_id, ''));

    update sparks.student_wallets
    set coins = coins - v_cost,
        total_coins_spent = total_coins_spent + v_cost,
        arcade_seconds = arcade_seconds - 60,
        arcade_used_seconds = arcade_used_seconds + 60,
        version = version + 1,
        updated_at = now()
    where user_id = v_user
    returning * into v_wallet;

    return jsonb_build_object(
        'replayed', false,
        'minuteSeconds', 60,
        'coinCost', v_cost,
        'coinWallet', sparks.wallet_json(v_wallet),
        'arcadeTime', sparks.arcade_time_json(v_wallet),
        'coins', v_wallet.coins,
        'arcadeSeconds', v_wallet.arcade_seconds
    );
end;
$$;

drop function if exists sparks.v2_recover_arcade_minute(text, text, text);
create or replace function sparks.v2_recover_arcade_minute(
    p_event_id text,
    p_game_id text,
    p_client_id text default '',
    p_expected_user_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_key bytea;
    v_existing sparks.wallet_dedup_keys;
    v_wallet sparks.student_wallets;
begin
    if v_user is null then raise exception 'You must be signed in to recover Arcade time.' using errcode = '42501'; end if;
    if p_expected_user_id is not null and p_expected_user_id <> v_user then
        raise exception 'The authenticated student does not own this Arcade lookup.' using errcode = '42501';
    end if;
    if length(trim(coalesce(p_event_id, ''))) < 8 then raise exception 'A unique client event ID is required.'; end if;
    if trim(coalesce(p_game_id, '')) = '' then raise exception 'A game ID is required.'; end if;

    perform pg_advisory_xact_lock(hashtextextended('arcade:' || v_user::text || ':' || p_event_id, 0));
    v_key := sparks.pack_action_key('arcade:' || p_event_id);

    select * into v_existing
    from sparks.wallet_dedup_keys
    where user_id = v_user and action_key = v_key;

    if not found or v_existing.arcade_cost is null then
        return jsonb_build_object('receiptFound', false);
    end if;

    if v_existing.arcade_game is distinct from trim(p_game_id)
       or v_existing.arcade_client is distinct from coalesce(p_client_id, '') then
        raise exception 'The client event ID was already used for a different request.';
    end if;

    v_wallet := sparks.ensure_wallet(v_user);
    return jsonb_build_object(
        'receiptFound', true,
        'purchase', jsonb_build_object(
            'minuteSeconds', 60,
            'coinCost', v_existing.arcade_cost,
            'coinWallet', sparks.wallet_json(v_wallet),
            'arcadeTime', sparks.arcade_time_json(v_wallet),
            'coins', v_wallet.coins,
            'arcadeSeconds', v_wallet.arcade_seconds
        )
    );
end;
$$;

create or replace function sparks.v2_spend_coins(
    p_event_id text,
    p_amount integer,
    p_source text default 'game',
    p_description text default '',
    p_client_id text default '',
    p_expected_user_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_key bytea;
    v_inserted boolean;
    v_wallet sparks.student_wallets;
begin
    if v_user is null then raise exception 'Authentication required.' using errcode = '42501'; end if;
    if p_expected_user_id is not null and p_expected_user_id <> v_user then
        raise exception 'The authenticated student does not own this spend.' using errcode = '42501';
    end if;
    if length(trim(coalesce(p_event_id, ''))) < 8 then raise exception 'A unique client event ID is required.'; end if;
    if p_amount is null or p_amount not between 1 and 100000 then raise exception 'Invalid coin spend amount.'; end if;

    v_key := sparks.pack_action_key('spend:' || p_event_id);
    insert into sparks.wallet_dedup_keys (user_id, action_key)
    values (v_user, v_key)
    on conflict do nothing;
    v_inserted := found;

    v_wallet := sparks.ensure_wallet(v_user);
    if not v_inserted then
        return sparks.wallet_json(v_wallet);
    end if;

    if v_wallet.coins < p_amount then
        raise exception 'Not enough coins.';
    end if;

    update sparks.student_wallets
    set coins = coins - p_amount,
        total_coins_spent = total_coins_spent + p_amount,
        version = version + 1,
        updated_at = now()
    where user_id = v_user
    returning * into v_wallet;

    return sparks.wallet_json(v_wallet);
end;
$$;

drop function if exists sparks.v2_claim_welcome_bonus();
create or replace function sparks.v2_claim_welcome_bonus(
    p_event_id text default '',
    p_client_id text default '',
    p_expected_user_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_wallet sparks.student_wallets;
begin
    if v_user is null then raise exception 'Authentication required.' using errcode = '42501'; end if;
    if p_expected_user_id is not null and p_expected_user_id <> v_user then
        raise exception 'The authenticated student does not own this welcome claim.' using errcode = '42501';
    end if;
    v_wallet := sparks.ensure_wallet(v_user);

    if not v_wallet.welcome_claimed and v_wallet.total_coins_earned = 0 and v_wallet.coins = 0 then
        update sparks.student_wallets
        set coins = 100,
            total_coins_earned = 100,
            welcome_claimed = true,
            version = version + 1,
            updated_at = now()
        where user_id = v_user
        returning * into v_wallet;
    end if;

    return sparks.wallet_json(v_wallet) || jsonb_build_object(
        'welcomeClaimed', v_wallet.welcome_claimed,
        'arcadeSeconds', v_wallet.arcade_seconds
    );
end;
$$;

drop function if exists sparks.v2_gift_coins(text, uuid, integer);
create or replace function sparks.v2_gift_coins(
    p_event_id text,
    p_student_id uuid,
    p_amount integer,
    p_message text default ''
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
    v_key bytea;
    v_inserted boolean;
    v_wallet sparks.student_wallets;
begin
    if v_actor is null then raise exception 'Authentication required.' using errcode = '42501'; end if;
    if p_amount is null or p_amount not between 1 and 10000 then
        raise exception 'Gift amount must be between 1 and 10000.';
    end if;
    if not exists (
        select 1
        from sparks.school_memberships mt
        join sparks.school_memberships ms on ms.school_id = mt.school_id
        where mt.user_id = v_actor and mt.active and (mt.role_mask & 6) <> 0
          and ms.user_id = p_student_id and ms.active
    ) then
        raise exception 'Only school teachers can gift coins to students in their school.' using errcode = '42501';
    end if;

    v_key := sparks.pack_action_key('gift:' || p_event_id);
    insert into sparks.wallet_dedup_keys (user_id, action_key)
    values (p_student_id, v_key)
    on conflict do nothing;
    v_inserted := found;

    v_wallet := sparks.ensure_wallet(p_student_id);
    if not v_inserted then
        return sparks.wallet_json(v_wallet) || jsonb_build_object('replayed', true, 'giftCoins', v_wallet.gift_coins);
    end if;

    update sparks.student_wallets
    set gift_coins = gift_coins + p_amount,
        total_coins_gifted = total_coins_gifted + p_amount,
        version = version + 1,
        updated_at = now()
    where user_id = p_student_id
    returning * into v_wallet;

    return sparks.wallet_json(v_wallet) || jsonb_build_object('replayed', false, 'giftCoins', v_wallet.gift_coins);
end;
$$;

drop function if exists sparks.v2_accept_gift_coins(text);
create or replace function sparks.v2_accept_gift_coins(
    p_event_id text,
    p_client_id text default '',
    p_expected_user_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_key bytea;
    v_inserted boolean;
    v_wallet sparks.student_wallets;
    v_claimed integer;
begin
    if v_user is null then raise exception 'Authentication required.' using errcode = '42501'; end if;
    if p_expected_user_id is not null and p_expected_user_id <> v_user then
        raise exception 'The authenticated student does not own this gift claim.' using errcode = '42501';
    end if;

    v_key := sparks.pack_action_key('accept:' || p_event_id);
    insert into sparks.wallet_dedup_keys (user_id, action_key)
    values (v_user, v_key)
    on conflict do nothing;
    v_inserted := found;

    v_wallet := sparks.ensure_wallet(v_user);
    if not v_inserted then
        return sparks.wallet_json(v_wallet) || jsonb_build_object('replayed', true, 'claimed', 0);
    end if;

    v_claimed := v_wallet.gift_coins;
    if v_claimed > 0 then
        update sparks.student_wallets
        set coins = coins + v_claimed,
            gift_coins = 0,
            total_coins_earned = total_coins_earned + v_claimed,
            version = version + 1,
            updated_at = now()
        where user_id = v_user
        returning * into v_wallet;
    end if;

    return sparks.wallet_json(v_wallet) || jsonb_build_object('replayed', false, 'claimed', v_claimed);
end;
$$;

revoke all on function
    sparks.wallet_json(sparks.student_wallets),
    sparks.arcade_time_json(sparks.student_wallets)
from public, anon, authenticated;

revoke all on function
    sparks.v2_get_own_arcade_time(),
    sparks.v2_start_arcade_minute(text, text, text, uuid),
    sparks.v2_recover_arcade_minute(text, text, text, uuid),
    sparks.v2_spend_coins(text, integer, text, text, text, uuid),
    sparks.v2_claim_welcome_bonus(text, text, uuid),
    sparks.v2_gift_coins(text, uuid, integer, text),
    sparks.v2_accept_gift_coins(text, text, uuid)
from public, anon, authenticated;

grant execute on function
    sparks.v2_get_own_arcade_time(),
    sparks.v2_start_arcade_minute(text, text, text, uuid),
    sparks.v2_recover_arcade_minute(text, text, text, uuid),
    sparks.v2_spend_coins(text, integer, text, text, text, uuid),
    sparks.v2_claim_welcome_bonus(text, text, uuid),
    sparks.v2_gift_coins(text, uuid, integer, text),
    sparks.v2_accept_gift_coins(text, text, uuid)
to authenticated, service_role;

commit;

notify pgrst, 'reload schema';
