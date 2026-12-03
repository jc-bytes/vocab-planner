-- A finished attempt can reuse its student's exact saved board. Public checkpoints
-- and their existing RLS, versioned writes, timestamps and response shape stay intact.
begin;
set local lock_timeout='4s';
lock table public.student_activity_state, public.student_activity_progress, private.student_activity_attempts in share row exclusive mode;

alter table private.student_activity_attempts add column checkpoint_owner uuid,
    add constraint finished_board_owner_check check (checkpoint_owner is null or
       (checkpoint_owner = user_id and assignment_id is not null and finished_at is not null and state_snapshot is null)),
    add constraint finished_board_source_fk foreign key(checkpoint_owner,unit_key,activity_type)
       references public.student_activity_state(user_id,unit_key,activity_type) deferrable initially deferred;
create index student_activity_attempts_shared_board_idx on private.student_activity_attempts(checkpoint_owner,unit_key,activity_type)
    where checkpoint_owner is not null;

create function private.student_activity_attempt_board_v1(p_attempt private.student_activity_attempts)
returns jsonb language sql stable set search_path='' as $$
    select case when p_attempt.checkpoint_owner is null then p_attempt.state_snapshot else
       (select s.state_data from public.student_activity_state s where s.user_id=p_attempt.checkpoint_owner
        and s.unit_key=p_attempt.unit_key and s.activity_type=p_attempt.activity_type
        and s.assignment_id=p_attempt.assignment_id) end;
$$;
revoke all on function private.student_activity_attempt_board_v1(private.student_activity_attempts) from public,anon,authenticated;

-- This formatter owns student and teacher projections, including exports and
-- best/latest attempts. Only the backing field changes.
do $$
declare original text:=pg_get_functiondef('private.student_activity_attempt_json(private.student_activity_attempts)'::regprocedure);
    previous text:=$old$'state', p_attempt.state_snapshot,$old$;
begin
    if cardinality(string_to_array(original,previous))<>2 then raise exception 'Expected one finished-board projection'; end if;
    execute replace(original,previous,$new$'state', private.student_activity_attempt_board_v1(p_attempt),$new$);
end $$;

-- An explicit replacement, even replacement by SQL NULL, supersedes the old
-- frozen body. Updating a score alone does not disturb its link.
create function private.replace_linked_attempt_board_v1() returns trigger
language plpgsql set search_path='' as $$
begin
    new.checkpoint_owner:=null;
    return new;
end $$;
create trigger finished_board_01_replace before update of state_snapshot on private.student_activity_attempts for each row
    when (old.checkpoint_owner is not null and new.checkpoint_owner=old.checkpoint_owner)
    execute function private.replace_linked_attempt_board_v1();

create function private.guard_finished_board_link_v1() returns trigger language plpgsql set search_path='' as $$
declare source jsonb;
begin
    if new.checkpoint_owner is null then return new; end if;
    if tg_op='INSERT' then raise check_violation using message='Link only a verified existing finished board'; end if;
    if old.checkpoint_owner is not null then
        if (new.user_id,new.unit_key,new.activity_type,new.assignment_id,new.finished_at is not null)
           is distinct from (old.user_id,old.unit_key,old.activity_type,old.assignment_id,old.finished_at is not null) then
            -- On an administrative reassignment the old attempt keeps its old
            -- evidence, even if the destination already has a different board.
            new.state_snapshot:=private.student_activity_attempt_board_v1(old);
            if new.state_snapshot is null then raise check_violation using message='Missing original finished board'; end if;
            new.checkpoint_owner:=null;
        end if;
        return new;
    end if;
    if new.checkpoint_owner<>new.user_id or new.assignment_id is null or new.finished_at is null or new.state_snapshot is not null
       or old.state_snapshot is null or old.state_snapshot='{}'::jsonb then
       raise check_violation using message='Invalid finished board link';
    end if;
    select s.state_data into source from public.student_activity_state s
    where s.user_id=new.user_id and s.unit_key=new.unit_key and s.activity_type=new.activity_type and s.assignment_id=new.assignment_id
    for share;
    if source::text is distinct from old.state_snapshot::text then raise check_violation using message='Finished board does not match checkpoint'; end if;
    return new;
end $$;
create trigger finished_board_02_guard before insert or update of checkpoint_owner,user_id,unit_key,activity_type,assignment_id,finished_at,state_snapshot
    on private.student_activity_attempts for each row execute function private.guard_finished_board_link_v1();

-- Before any checkpoint modification, restore the old bytes to all finished
-- attempts using them. The public save and the preservation commit together.
create function private.preserve_finished_boards_v1() returns trigger language plpgsql security definer set search_path='' as $$
begin
    if tg_op='UPDATE' then
        if (new.user_id,new.unit_key,new.activity_type,new.assignment_id,new.state_data::text)
           is not distinct from (old.user_id,old.unit_key,old.activity_type,old.assignment_id,old.state_data::text) then return new; end if;
    end if;
    update private.student_activity_attempts set state_snapshot=old.state_data,checkpoint_owner=null
    where checkpoint_owner=old.user_id and unit_key=old.unit_key and activity_type=old.activity_type;
    if tg_op='DELETE' then return old; end if;
    return new;
end $$;
create trigger preserve_finished_boards before delete or update of state_data,user_id,unit_key,activity_type,assignment_id
    on public.student_activity_state for each row execute function private.preserve_finished_boards_v1();

-- An optimization must never hold up another device. If the board or attempt
-- is busy, keep the original inline evidence. A later save may share it.
create function private.try_share_finished_board_v1(owner uuid, unit text, activity text, assigned uuid)
returns void language plpgsql security definer set search_path='' as $$
declare source jsonb; candidate uuid;
begin
    if assigned is null then return; end if;
    select s.state_data into source from public.student_activity_state s
    where s.user_id=owner and s.unit_key=unit and s.activity_type=activity and s.assignment_id=assigned
    for share skip locked;
    if source is null or source='{}'::jsonb then return; end if;
    select a.id into candidate from public.student_activity_progress p
    join private.student_activity_attempts a on a.id=p.latest_attempt_id
    where p.user_id=owner and p.unit_key=unit and p.activity_type=activity and p.assignment_id=assigned
      and a.user_id=owner and a.unit_key=unit and a.activity_type=activity and a.assignment_id=assigned
      and a.finished_at is not null and a.checkpoint_owner is null and a.state_snapshot::text=source::text
    for update of a skip locked;
    if candidate is not null then
        update private.student_activity_attempts set checkpoint_owner=user_id,state_snapshot=null where id=candidate;
    end if;
end $$;
create function private.share_after_board_write_v1() returns trigger language plpgsql security definer set search_path='' as $$
begin
    perform private.try_share_finished_board_v1(new.user_id,new.unit_key,new.activity_type,new.assignment_id);
    return null;
end $$;
create trigger share_finished_after_state after insert or update of state_data on public.student_activity_state for each row
    when(new.assignment_id is not null) execute function private.share_after_board_write_v1();
create trigger share_finished_after_progress after insert or update of latest_attempt_id on public.student_activity_progress for each row
    when(new.latest_attempt_id is not null and new.assignment_id is not null) execute function private.share_after_board_write_v1();
-- If a latest attempt already existed when its evidence arrived, the two other
-- triggers might not run again. Exclude materializations from a changing source.
create trigger share_finished_after_attempt_insert after insert on private.student_activity_attempts for each row
    when(new.finished_at is not null and new.state_snapshot is not null and new.assignment_id is not null)
    execute function private.share_after_board_write_v1();
create trigger share_finished_after_attempt_update after update of state_snapshot,finished_at on private.student_activity_attempts for each row
    when(old.checkpoint_owner is null and new.finished_at is not null and new.state_snapshot is not null and new.assignment_id is not null)
    execute function private.share_after_board_write_v1();
revoke all on function private.try_share_finished_board_v1(uuid,text,text,uuid),private.share_after_board_write_v1(),
   private.preserve_finished_boards_v1(),private.replace_linked_attempt_board_v1(),private.guard_finished_board_link_v1() from public,anon,authenticated;

-- TRUNCATE CASCADE follows the table-level foreign key even for attempts that
-- do not share a board. Refuse that operator shortcut while grading history
-- exists. Ordinary scoped DELETE preserves evidence and is safe to reuse.
create function private.protect_board_history_on_truncate_v1() returns trigger
language plpgsql security definer set search_path='' as $$
begin
    if exists(select from private.student_activity_attempts) then
        raise exception 'Use DELETE for checkpoints so finished attempts are preserved.' using errcode='55000';
    end if;
    return null;
end $$;
revoke all on function private.protect_board_history_on_truncate_v1() from public,anon,authenticated;
create trigger protect_finished_attempts_before_truncate before truncate on public.student_activity_state
    for each statement execute function private.protect_board_history_on_truncate_v1();

-- Existing rows are linked only if the entire serialized value matches; jsonb
-- equality alone considers 1 and 1.00 equal. Unassigned/unknown work stays inline.
update private.student_activity_attempts a set checkpoint_owner=a.user_id,state_snapshot=null
from public.student_activity_progress p join public.student_activity_state s using (user_id,unit_key,activity_type,assignment_id)
where a.id=p.latest_attempt_id and a.user_id=p.user_id and a.unit_key=p.unit_key and a.activity_type=p.activity_type
  and a.assignment_id=p.assignment_id and a.finished_at is not null and a.state_snapshot is not null
  and a.state_snapshot<>'{}'::jsonb and a.state_snapshot::text=s.state_data::text;
commit;
