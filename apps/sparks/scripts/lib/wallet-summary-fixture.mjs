// Some rehearsals still clone a schema from before wallet counters were typed.
export function hasTypedWalletCounters(sql) {
    return sql(`select exists (
        select from pg_attribute
        where attrelid='public.student_progress_summary'::regclass
          and attname='gift_coins' and not attisdropped
    )`) === 't';
}

export function walletSummaryAssignments(coins, { typed, reset = false }) {
    if (!Number.isSafeInteger(coins) || coins < 0) throw new Error('Invalid fixture coin balance.');
    if (typed) {
        const counters = reset ? `, gift_coins=0, total_coins_earned=${coins}, total_coins_spent=0, total_coins_gifted=0` : '';
        return `coins=${coins}${counters}`;
    }
    const wallet = reset
        ? `jsonb_build_object('balance',${coins},'giftCoins',0,'totalEarned',${coins},'totalSpent',0,'totalGifted',0)`
        : `jsonb_set(coin_data,'{balance}','${coins}')`;
    return `coins=${coins}, coin_data=${wallet}`;
}

export function coinActionFixture(sql) {
    const compact = String(sql("select to_regclass('private.processed_coin_actions') is not null"))
        .split('\n').some(line => line.trim() === 't');
    return {
        compact,
        table: compact ? 'private.processed_coin_actions' : 'public.student_coin_ledger',
        key(value) {
            return compact ? `action_key=private.pack_coin_action_key_v1(${value})` : `event_key=${value}`;
        }
    };
}
