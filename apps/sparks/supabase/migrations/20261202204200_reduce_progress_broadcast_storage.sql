begin;
set local lock_timeout = '2s';

-- The private student-progress channel drives the wallet and XP display.
-- A saved answer can advance the summary version without changing either.
create or replace function private.broadcast_student_progress_summary_v2()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
    if tg_op = 'UPDATE' and (old.user_id, old.coins, old.coin_data, old.total_xp)
        is not distinct from (new.user_id, new.coins, new.coin_data, new.total_xp) then
        return null;
    end if;

    -- Existing subscribers read payload.record. Keep the private event names
    -- and retain the deletion notification without including an obsolete wallet.
    perform realtime.send(jsonb_build_object('record', to_jsonb(new)), tg_op,
        'student-progress:' || coalesce(new.user_id, old.user_id)::text, true);
    return null;
end;
$$;
revoke all on function private.broadcast_student_progress_summary_v2() from public, anon, authenticated;
commit;
