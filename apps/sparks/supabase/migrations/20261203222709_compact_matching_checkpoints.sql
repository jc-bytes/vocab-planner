-- Keep the published checkpoint shape stable. New and historical formats that
-- cannot be reconstructed byte-for-byte stay in their original JSON column.
begin;
set local lock_timeout='5s';
lock table public.student_activity_state in access exclusive mode;
alter table public.student_activity_state set schema private;
create type private.matching_checkpoint_v1 as (
    word_slots smallint[], target smallint, finished_rounds smallint, correct integer,
    attempts integer, round_attempts integer, elapsed integer, adjusted boolean,
    active_ids smallint[], terms smallint[], definitions smallint[], matched smallint[], rounds integer[]
);
create type private.game_checkpoint_parts_v1 as (matching private.matching_checkpoint_v1);
alter table private.student_activity_state add column checkpoint_edition uuid references private.class_material_versions(id),
    add column checkpoint_parts private.game_checkpoint_parts_v1;
create index checkpoint_edition_v1 on private.student_activity_state(checkpoint_edition) where checkpoint_edition is not null;

create function private.expand_matching_checkpoint_v1(m private.matching_checkpoint_v1, words jsonb)
returns jsonb language sql immutable set search_path='' as $$
    select jsonb_build_object('mode','adaptive-matching-sprint-v1',
        'wordKeys',(select coalesce(jsonb_agg(words->slot::int->'word' order by n),'[]') from unnest(m.word_slots) with ordinality s(slot,n)),
        'targetRounds',m.target,'roundsCompleted',m.finished_rounds,'correctPairs',m.correct,'attempts',m.attempts,
        'roundAttempts',m.round_attempts,'roundElapsedMs',m.elapsed,'difficultyAdjusted',m.adjusted,
        'currentRoundIds',m.active_ids,'termOrder',m.terms,'definitionOrder',m.definitions,'matchedRoundIds',m.matched,
        'roundStats',(select coalesce(jsonb_agg(jsonb_build_object('roundNumber',m.rounds[n],'size',m.rounds[n+1],
             'elapsedMs',m.rounds[n+2],'attempts',m.rounds[n+3],'accuracy',m.rounds[n+4]) order by n),'[]')
             from generate_series(1,cardinality(m.rounds),5) n))
$$;

create function private.pack_matching_checkpoint_v1(d jsonb,words jsonb)
returns private.matching_checkpoint_v1 language plpgsql immutable set search_path='' as $$
declare m private.matching_checkpoint_v1;
begin
    if d->>'mode' is distinct from 'adaptive-matching-sprint-v1' or jsonb_typeof(words) is distinct from 'array' then return null; end if;
    select array_agg(case when found.n=1 then found.slot end order by p.n) into m.word_slots
    from jsonb_array_elements(d->'wordKeys') with ordinality p(word,n) cross join lateral
      (select count(*) n,(min(w.n)-1)::smallint slot from jsonb_array_elements(words) with ordinality w(data,n)
       where w.data->'word'=p.word) found;
    if m.word_slots is null or array_position(m.word_slots,null) is not null then return null; end if;
    m.target:=(d->>'targetRounds')::smallint; m.finished_rounds:=(d->>'roundsCompleted')::smallint;
    m.correct:=(d->>'correctPairs')::integer; m.attempts:=(d->>'attempts')::integer;
    m.round_attempts:=(d->>'roundAttempts')::integer;m.elapsed:=(d->>'roundElapsedMs')::integer;
    m.adjusted:=(d->>'difficultyAdjusted')::boolean;
    m.active_ids:=array(select x::smallint from jsonb_array_elements_text(d->'currentRoundIds') with ordinality t(x,n) order by n);
    m.terms:=array(select x::smallint from jsonb_array_elements_text(d->'termOrder') with ordinality t(x,n) order by n);
    m.definitions:=array(select x::smallint from jsonb_array_elements_text(d->'definitionOrder') with ordinality t(x,n) order by n);
    m.matched:=array(select x::smallint from jsonb_array_elements_text(d->'matchedRoundIds') with ordinality t(x,n) order by n);
    m.rounds:=array(select (r.data->>k.field)::integer from jsonb_array_elements(d->'roundStats') with ordinality r(data,n)
      cross join unnest(array['roundNumber','size','elapsedMs','attempts','accuracy']) with ordinality k(field,n) order by r.n,k.n);
    if private.expand_matching_checkpoint_v1(m,words)::text=d::text then return m; end if;
    return null;
exception when data_exception then return null;
end;
$$;

-- This codec and its inverse are the only expressions extended for each game.
create function private.pack_game_checkpoint_v1(kind text, d jsonb, words jsonb)
returns private.game_checkpoint_parts_v1 language plpgsql immutable set search_path='' as $$
declare parts private.game_checkpoint_parts_v1;
begin
    if kind='matching' then parts.matching:=private.pack_matching_checkpoint_v1(d,words); end if;
    if parts.matching is distinct from null then return parts; end if;
    return null;
end;
$$;

create function private.expand_game_checkpoint_v1(kind text, d jsonb, parts private.game_checkpoint_parts_v1, words jsonb)
returns jsonb language sql immutable set search_path='' as $$
    select case when (parts).matching is distinct from null then private.expand_matching_checkpoint_v1((parts).matching,words) else d end
$$;

create function private.pack_inserted_game_checkpoint_v1() returns trigger language plpgsql security definer set search_path='' as $$
declare words jsonb; edition uuid;
begin
    if new.activity_type='matching' and new.assignment_id is not null and octet_length(new.state_data::text)<=51200 then
        select v.id,v.student_content->'words' into edition,words from public.class_assignments a
        join private.class_material_versions v on v.id=a.version_id where a.id=new.assignment_id for share of a,v;
        new.checkpoint_parts:=private.pack_game_checkpoint_v1(new.activity_type,new.state_data,words);
        if new.checkpoint_parts is distinct from null then new.checkpoint_edition:=edition;new.state_data:='{}'; end if;
    end if;
    return new;
end;
$$;
-- Runs after the existing assignment-scope trigger on the physical table.
create trigger zz_pack_game_checkpoint before insert on private.student_activity_state
    for each row execute function private.pack_inserted_game_checkpoint_v1();

-- The elevated view returns only the student's pre-existing public board, never
-- a lesson word list, an answer key, or an editable caller-supplied checkpoint.
-- current_user here is the invoking user (including a trusted grading routine).
create view private.expanded_game_checkpoints_v1 with(security_barrier=true) as
 select r.user_id,r.unit_key,r.activity_type,private.expand_game_checkpoint_v1(r.activity_type,r.state_data,r.checkpoint_parts,v.student_content->'words') as doc
 from private.student_activity_state r left join private.class_material_versions v on v.id=r.checkpoint_edition
 where r.checkpoint_parts is distinct from null and
    (exists(select from pg_roles where rolname=current_user and (rolsuper or rolbypassrls)) or private.can_read_student_assignment(r.assignment_id,r.user_id));

create view public.student_activity_state with(security_invoker=true) as
 select r.user_id,r.unit_key,r.activity_type,case when r.checkpoint_parts is not distinct from null then r.state_data else
    (select e.doc from private.expanded_game_checkpoints_v1 e where (e.user_id,e.unit_key,e.activity_type)=(r.user_id,r.unit_key,r.activity_type)) end as state_data,
    r.state_version,r.created_at,r.updated_at,r.assignment_id
 from private.student_activity_state r;
revoke all on public.student_activity_state,private.expanded_game_checkpoints_v1 from public,anon,authenticated,service_role;
grant select on public.student_activity_state,private.expanded_game_checkpoints_v1 to authenticated,service_role;
grant insert,update,delete on public.student_activity_state to service_role;
alter view public.student_activity_state alter column state_data set default '{}';
alter view public.student_activity_state alter column state_version set default 1;
alter view public.student_activity_state alter column created_at set default now();
alter view public.student_activity_state alter column updated_at set default now();

-- Standard administrative INSERT/UPDATE/DELETE keep their old semantics.
create function private.write_public_game_checkpoint_v1() returns trigger language plpgsql set search_path='' as $$
begin
    if tg_op='INSERT' then
        insert into private.student_activity_state(user_id,unit_key,activity_type,state_data,state_version,created_at,updated_at,assignment_id)
        values(new.user_id,new.unit_key,new.activity_type,new.state_data,new.state_version,new.created_at,new.updated_at,new.assignment_id)
        returning assignment_id into new.assignment_id;
    elsif tg_op='UPDATE' then
        if new.state_data::text is not distinct from old.state_data::text then
            update private.student_activity_state set user_id=new.user_id,unit_key=new.unit_key,activity_type=new.activity_type,
                state_version=new.state_version,created_at=new.created_at,updated_at=new.updated_at,assignment_id=new.assignment_id
            where (user_id,unit_key,activity_type)=(old.user_id,old.unit_key,old.activity_type);
            return new;
        end if;
        update private.student_activity_state set user_id=new.user_id,unit_key=new.unit_key,activity_type=new.activity_type,state_data=new.state_data,
          state_version=new.state_version,created_at=new.created_at,updated_at=new.updated_at,assignment_id=new.assignment_id,checkpoint_parts=null,checkpoint_edition=null
        where (user_id,unit_key,activity_type)=(old.user_id,old.unit_key,old.activity_type);
    else
        delete from private.student_activity_state where (user_id,unit_key,activity_type)=(old.user_id,old.unit_key,old.activity_type);
        return old;
    end if;
    return new;
end;
$$;
create trigger write_public_game_checkpoint instead of insert or update or delete on public.student_activity_state
 for each row execute function private.write_public_game_checkpoint_v1();

-- The two actual upsert routines address the same physical primary key. Keep
-- their old revision checks, atomically copy every part and skip unchanged rows.
do $$
declare cfg record; original text; body text;
begin
 for cfg in select * from (values
 ('private.apply_unit_draft_v1(public.student_unit_progress,uuid,jsonb)'::regprocedure,'set state_data=excluded.state_data',
 'saved.state_data::text is distinct from excluded.state_data::text','saved'),
 ('private.upsert_student_unit_work_v3(uuid,text,jsonb,jsonb)'::regprocedure,'state_data = excluded.state_data',
 'public.student_activity_state.state_data::text is distinct from excluded.state_data::text','private.student_activity_state')
 ) x(fn,sets,predicate,ref) loop
   original:=pg_get_functiondef(cfg.fn);
   if cardinality(string_to_array(original,'insert into public.student_activity_state'))<>2
      or cardinality(string_to_array(original,cfg.sets))<>2 or cardinality(string_to_array(original,cfg.predicate))<>2 then raise exception 'Unexpected checkpoint writer %',cfg.fn; end if;
   body:=replace(original,cfg.predicate,cfg.predicate||format(' or %s.checkpoint_parts is distinct from excluded.checkpoint_parts or %s.checkpoint_edition is distinct from excluded.checkpoint_edition',cfg.ref,cfg.ref));
   body:=replace(body,cfg.sets,cfg.sets||',checkpoint_parts=excluded.checkpoint_parts,checkpoint_edition=excluded.checkpoint_edition');
   execute replace(body,'public.student_activity_state','private.student_activity_state');
 end loop;
end $$;


-- Lock and decode the same physical row. A compatibility view can issue an
-- additional snapshot lookup while a locking SELECT waits for a concurrent
-- writer. Frozen grading evidence must use the row that actually won the lock.
create function private.lock_game_checkpoint_document_v1(owner uuid,unit text,activity text,assigned uuid,skip_busy boolean)
returns jsonb language plpgsql security definer set search_path='' as $$
declare r private.student_activity_state;
begin
 if skip_busy then
    select * into r from private.student_activity_state s where s.user_id=owner and s.unit_key=unit and s.activity_type=activity and s.assignment_id=assigned for share skip locked;
 else
    select * into r from private.student_activity_state s where s.user_id=owner and s.unit_key=unit and s.activity_type=activity and s.assignment_id=assigned for share;
 end if;
 if not found then return null;end if;
 if r.checkpoint_parts is not distinct from null then return r.state_data;end if;
 return private.expand_game_checkpoint_v1(r.activity_type,r.state_data,r.checkpoint_parts,
     (select v.student_content->'words' from private.class_material_versions v where v.id=r.checkpoint_edition));
end $$;
revoke all on function private.lock_game_checkpoint_document_v1(uuid,text,text,uuid,boolean) from public,anon,authenticated;
grant execute on function private.lock_game_checkpoint_document_v1(uuid,text,text,uuid,boolean) to service_role;
do $$
declare cfg record;src text;
begin
 for cfg in select * from (values
 ('private.guard_finished_board_link_v1()'::regprocedure,$old$    select s.state_data into source from public.student_activity_state s
    where s.user_id=new.user_id and s.unit_key=new.unit_key and s.activity_type=new.activity_type and s.assignment_id=new.assignment_id
    for share;
$old$,$new$    source:=private.lock_game_checkpoint_document_v1(new.user_id,new.unit_key,new.activity_type,new.assignment_id,false);
$new$),
 ('private.try_share_finished_board_v1(uuid,text,text,uuid)'::regprocedure,$old$    select s.state_data into source from public.student_activity_state s
    where s.user_id=owner and s.unit_key=unit and s.activity_type=activity and s.assignment_id=assigned
    for share skip locked;
$old$,$new$    source:=private.lock_game_checkpoint_document_v1(owner,unit,activity,assigned,true);
$new$)) x(fn,before_sql,after_sql) loop
   src:=pg_get_functiondef(cfg.fn);
   if cardinality(string_to_array(src,cfg.before_sql))<>2 then raise exception 'Unexpected board lock in %',cfg.fn;end if;
   execute replace(src,cfg.before_sql,cfg.after_sql);
 end loop;
end $$;

-- Expand the old physical tuple before changing a checkpoint linked to a grade.
create or replace function private.preserve_finished_boards_v1() returns trigger language plpgsql security definer set search_path='' as $$
declare old_doc jsonb; new_doc jsonb;
begin
   if tg_op='UPDATE' and
      (new.user_id,new.unit_key,new.activity_type,new.assignment_id,new.state_data::text,new.checkpoint_edition,new.checkpoint_parts)
      is not distinct from (old.user_id,old.unit_key,old.activity_type,old.assignment_id,old.state_data::text,old.checkpoint_edition,old.checkpoint_parts) then return new; end if;
   if not exists(select from private.student_activity_attempts where checkpoint_owner=old.user_id and unit_key=old.unit_key and activity_type=old.activity_type)
      then if tg_op='DELETE' then return old;end if;return new;end if;
   old_doc:=private.expand_game_checkpoint_v1(old.activity_type,old.state_data,old.checkpoint_parts,(select student_content->'words' from private.class_material_versions where id=old.checkpoint_edition));
   if tg_op='UPDATE' and (new.user_id,new.unit_key,new.activity_type,new.assignment_id) is not distinct from (old.user_id,old.unit_key,old.activity_type,old.assignment_id) then
      new_doc:=private.expand_game_checkpoint_v1(new.activity_type,new.state_data,new.checkpoint_parts,(select student_content->'words' from private.class_material_versions where id=new.checkpoint_edition));
      if new_doc::text=old_doc::text then return new;end if;
   end if;
   update private.student_activity_attempts set state_snapshot=old_doc,checkpoint_owner=null
    where checkpoint_owner=old.user_id and unit_key=old.unit_key and activity_type=old.activity_type;
   if tg_op='DELETE' then return old;end if;return new;
end $$;
drop trigger preserve_finished_boards on private.student_activity_state;
create trigger preserve_finished_boards before delete or update of state_data,user_id,unit_key,activity_type,assignment_id,checkpoint_parts,checkpoint_edition
 on private.student_activity_state for each row execute function private.preserve_finished_boards_v1();

-- Rare privileged source corrections must leave the previously published game
-- and all grades intact, including when the current assignment has a new edition.
create function private.detach_checkpoints_before_edition_change_v1() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if tg_op='UPDATE' and (old.student_content->'words')::text is not distinct from (new.student_content->'words')::text then return new;end if;
 update private.student_activity_state r set state_data=private.expand_game_checkpoint_v1(r.activity_type,r.state_data,r.checkpoint_parts,old.student_content->'words'),
     checkpoint_edition=null,checkpoint_parts=null where r.checkpoint_edition=old.id;
 if tg_op='DELETE' then return old;end if;return new;
end $$;
create trigger preserve_game_checkpoints before delete or update of student_content on private.class_material_versions
 for each row execute function private.detach_checkpoints_before_edition_change_v1();
revoke all on function private.pack_inserted_game_checkpoint_v1(),private.write_public_game_checkpoint_v1(),private.detach_checkpoints_before_edition_change_v1() from public,anon,authenticated;
revoke all on function private.pack_game_checkpoint_v1(text,jsonb,jsonb),private.pack_matching_checkpoint_v1(jsonb,jsonb) from public,anon,authenticated;

with converted as materialized (
 select r.user_id,r.unit_key,r.activity_type,a.version_id,private.pack_game_checkpoint_v1(r.activity_type,r.state_data,v.student_content->'words') parts
 from private.student_activity_state r join public.class_assignments a on a.id=r.assignment_id
 join private.class_material_versions v on v.id=a.version_id where r.activity_type='matching' and r.checkpoint_parts is not distinct from null
)
update private.student_activity_state r set state_data='{}',checkpoint_parts=c.parts,checkpoint_edition=c.version_id
from converted c where c.parts is distinct from null and (c.user_id,c.unit_key,c.activity_type)=(r.user_id,r.unit_key,r.activity_type);
-- The public name now resolves to a view. Change this one target in the
-- existing job so the physical checkpoint heap and its indexes are maintained.
select cron.schedule(jobname,schedule,replace(command,'public.student_activity_state','private.student_activity_state'))
from cron.job where jobname='sparks-daily-student-storage-cleanup'
  and position('public.student_activity_state' in command)>0;
commit;
