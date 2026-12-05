-- Keep retry protection and original Arcade purchase outcomes without a transaction history.
begin;
set local lock_timeout='5s';

create function private.pack_coin_action_key_v1(key text)
returns bytea language sql immutable strict set search_path='' as $$
 select case
 when key ~ '^activity:activity-v2:[0-9a-f]{64}$' then decode('01'||right(key,64),'hex')
 when key ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then decode('02'||replace(key,'-',''),'hex')
 when key ~ '^activity:activity-progress:[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then decode('03'||replace(right(key,36),'-',''),'hex')
 else decode('00','hex')||convert_to(key,'UTF8') end
$$;
create table private.processed_coin_actions (
    user_id uuid not null references auth.users(id) on delete cascade,
    action_key bytea not null,
    arcade_cost integer check (arcade_cost between 1 and 10000),
    arcade_game text,
    arcade_client text,
    primary key (user_id,action_key),
    check ((arcade_cost is null and arcade_game is null and arcade_client is null)
        or (arcade_cost is not null and arcade_game is not null and arcade_client is not null))
);
create table private.coin_welcome_recipients (
    user_id uuid primary key references auth.users(id) on delete cascade
);
alter table private.processed_coin_actions enable row level security;
alter table private.coin_welcome_recipients enable row level security;

lock table private.wallet_entries in access exclusive mode;
insert into private.processed_coin_actions
select w.user_id,private.pack_coin_action_key_v1(w.event_key),
    case when a.is_purchase then -w.amount end,
    case when a.is_purchase then w.metadata->>'gameId' end,
    case when a.is_purchase then w.metadata->>'clientId' end
from public.student_coin_ledger w
cross join lateral (select w.event_type='spend' and w.event_key like 'arcade:%'
    and nullif(w.metadata->>'gameId','') is not null and w.metadata->>'clientId' is not null
    and -w.amount between 1 and 10000 as is_purchase) a;
insert into private.coin_welcome_recipients
select distinct user_id from private.wallet_entries where source='welcome';

do $$ begin
    if (select count(*) from private.processed_coin_actions) <>
       (select count(*) from private.wallet_entries) then
        raise exception 'Coin action backfill did not preserve every retry key.';
    end if;
end $$;

create function private.record_coin_action_v1(
    owner_id uuid, key text, purchase_cost integer default null,
    purchase_game text default null, purchase_client text default null,
    is_welcome boolean default false, allow_duplicate boolean default false
) returns boolean language plpgsql set search_path='' as $$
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
end $$;

create function private.find_processed_arcade_purchase_v1(owner_id uuid, event_id text, game text, client text)
returns jsonb language plpgsql set search_path='' as $$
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
end $$;
revoke all on function private.pack_coin_action_key_v1(text),
    private.record_coin_action_v1(uuid,text,integer,text,text,boolean,boolean),
    private.find_processed_arcade_purchase_v1(uuid,text,text,text) from public,anon,authenticated;

-- Patch the installed bodies in this rehearsal, keeping existing RPC signatures and grants.
do $rewrite$
declare
    item record;
    body text;
    patched text;
    anchor text;
begin
    for item in select * from (values
        ('private.accept_student_gift_coins_v2(text,text)', 'perform private.record_coin_action_v1(current_user_id,left(''accept:''||event_id,240));'),
        ('private.claim_student_welcome_bonus_v2(text,text)', 'perform private.record_coin_action_v1(current_user_id,left(''welcome:''||event_id,240),is_welcome=>true);'),
        ('private.gift_student_coins_v2(text,uuid,integer,text)', 'perform private.record_coin_action_v1(p_student_id,left(''gift:''||event_id,240));'),
        ('private.spend_student_coins_v2(text,integer,text,text,text)', 'perform private.record_coin_action_v1(current_user_id,left(''spend:''||event_id,240));'),
        ('private.start_student_arcade_minute_v1(text,text,text)', 'perform private.record_coin_action_v1(current_user_id,left(''arcade:''||client_event_id,240),coin_cost,game_id,coalesce(p_client_id,''''));')
    ) v(signature,replacement) loop
        body:=pg_get_functiondef(item.signature::regprocedure);
        patched:=regexp_replace(body,'insert into private\.wallet_entries\s*\([^;]+;',item.replacement);
        if patched=body or patched ~ 'insert into private\.wallet_entries' then raise exception 'Unexpected coin writer %',item.signature; end if;
        if item.signature like 'private.claim_student_welcome%' then
            patched:=regexp_replace(patched,'from private\.wallet_entries\s+where user_id = current_user_id and source = ''welcome''',
                'from private.coin_welcome_recipients where user_id = current_user_id');
        elsif item.signature like 'private.gift_student_coins%' then
            patched:=replace(patched,'    summary_row public.student_progress_summary;','');
            patched:=replace(patched,'summary_row := private.ensure_student_progress_summary_v3(p_student_id);',
                'perform private.ensure_student_progress_summary_v3(p_student_id);');
        elsif item.signature like 'private.start_student_arcade%' then
            anchor:='summary_row := private.ensure_student_progress_summary_v3(current_user_id);';
            if cardinality(string_to_array(patched,anchor))<>2 then raise exception 'Unexpected Arcade purchase body'; end if;
            patched:=replace(patched,anchor,'cached_response := private.find_processed_arcade_purchase_v1(current_user_id,client_event_id,game_id,p_client_id);
    if cached_response is not null then return cached_response; end if;
    '||anchor);
        end if;
        if patched ~ 'private\.wallet_entries' then raise exception 'Remaining ledger dependency in %',item.signature; end if;
        execute patched;
    end loop;

    body:=pg_get_functiondef('private.apply_activity_progress_with_protocol_v1(text,text,jsonb,text,numeric,boolean,jsonb,jsonb,text,boolean,text,boolean,boolean)'::regprocedure);
    patched:=regexp_replace(body,'    if reward > 0 then\s+insert into private\.wallet_entries[^;]+;\s+end if;','');
    anchor:='    insert into public.student_activity_progress (';
    if patched=body or cardinality(string_to_array(patched,anchor))<>2 then raise exception 'Unexpected activity reward body'; end if;
    execute replace(patched,anchor,
        '    if reward > 0 and not private.record_coin_action_v1(current_user_id,left(''activity:''||event_id,240),allow_duplicate=>true) then
        reward:=0;
    end if;

'||anchor);

    body:=pg_get_functiondef('private.apply_learning_progress_rewards_v1(uuid,bigint)'::regprocedure);
    patched:=regexp_replace(body,'insert into private\.wallet_entries[^;]+into progress_award;',
        'if private.record_coin_action_v1(owner_id,''learning:''||attempt.id::text||'':progress:''||p_accepted_revision::text,allow_duplicate=>true) then progress_award:=amount; end if;');
    patched:=regexp_replace(patched,'insert into private\.wallet_entries[^;]+into completion_award;',
        'if private.record_coin_action_v1(owner_id,''learning:''||attempt.id::text||'':completion'',allow_duplicate=>true) then completion_award:=amount; end if;');
    if patched=body or patched ~ 'private\.wallet_entries' then raise exception 'Unexpected learning reward body'; end if;
    execute patched;

    body:=pg_get_functiondef('private.student_progress_snapshot_v2(uuid)'::regprocedure);
    patched:=regexp_replace(body,'''coinHistory'', coalesce\(\(select jsonb_agg\(.+?limit 100\) ledger\), ''\[\]''::jsonb\),',
        '''coinHistory'', ''[]''::jsonb,');
    if patched=body or patched ~ 'private\.wallet_entries' then raise exception 'Unexpected wallet snapshot body'; end if;
    execute patched;

    body:=pg_get_functiondef('private.recover_student_arcade_minute_v1(text,text,text)'::regprocedure);
    anchor:='if not found then return jsonb_build_object(''receiptFound'', false); end if;';
    if cardinality(string_to_array(body,anchor))<>2 then raise exception 'Unexpected arcade lookup body'; end if;
    execute replace(body,anchor,'if not found then
        cached_response:=private.find_processed_arcade_purchase_v1(current_user_id,client_event_id,game_id,p_client_id);
        if cached_response is null then return jsonb_build_object(''receiptFound'',false); end if;
        return jsonb_build_object(''receiptFound'',true,''purchase'',cached_response);
    end if;');
end
$rewrite$;

drop view public.student_coin_ledger;
drop function private.write_wallet_compatibility_v1();
drop table private.wallet_entries;
drop table private.wallet_devices;
select cron.schedule(jobname,schedule,replace(command,'private.wallet_entries, private.wallet_devices','private.processed_coin_actions, private.coin_welcome_recipients'))
from cron.job where jobname='sparks-daily-student-storage-cleanup'
  and position('private.wallet_entries, private.wallet_devices' in command)>0;
commit;
