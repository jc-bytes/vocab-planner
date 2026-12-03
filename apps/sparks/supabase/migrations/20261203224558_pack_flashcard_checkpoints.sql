-- Card indices, per-card counters and the device clock have bounded native
-- types. The order seen by the student, guide hints and every old optional
-- field must reconstruct exactly before a checkpoint can use this format.
begin;
set local lock_timeout='5s';
lock table private.student_activity_state in share row exclusive mode;
create type private.flashcard_checkpoint_v1 as
 (version smallint,saved_at bigint,position integer,score integer,answered smallint[],ready smallint[],first_correct smallint[],
  viewed smallint[],attempt_indices smallint[],attempt_counts integer[],guide jsonb);
alter type private.game_checkpoint_parts_v1 add attribute cards private.flashcard_checkpoint_v1 cascade;
create function private.checkpoint_small_indices_v1(j jsonb) returns smallint[] language sql immutable strict set search_path='' as $$
 select array(select i::smallint from jsonb_array_elements_text(j) with ordinality x(i,n) order by n)
$$;
create function private.expand_flashcard_checkpoint_v1(f private.flashcard_checkpoint_v1)
returns jsonb language sql immutable set search_path='' as $$
 select coalesce(jsonb_object_agg(key,value) filter(where value<>'null'::jsonb),'{}')
 from jsonb_each(jsonb_build_object('masteryVersion',f.version,'savedAt',f.saved_at,'currentIndex',f.position,'score',f.score,
 'answeredCards',f.answered,'questionReadyCards',f.ready,'firstAttemptCorrectCards',f.first_correct,'viewedCards',f.viewed,
 'attemptsByCard',case when f.attempt_indices is not null then (select coalesce(jsonb_object_agg(i::text,n),'{}') from unnest(f.attempt_indices,f.attempt_counts) t(i,n)) end,
 'ember',f.guide))
$$;
create function private.pack_flashcard_checkpoint_v1(d jsonb) returns private.flashcard_checkpoint_v1 language plpgsql immutable set search_path='' as $$
declare f private.flashcard_checkpoint_v1;
begin
 if jsonb_typeof(d)<>'object' or d->'currentIndex' is null then return null;end if;
 f.version:=(d->>'masteryVersion')::smallint; f.saved_at:=(d->>'savedAt')::bigint;
 f.position:=(d->>'currentIndex')::integer; f.score:=(d->>'score')::integer;
 f.answered:=private.checkpoint_small_indices_v1(d->'answeredCards');
 f.ready:=private.checkpoint_small_indices_v1(d->'questionReadyCards');
 f.first_correct:=private.checkpoint_small_indices_v1(d->'firstAttemptCorrectCards');
 f.viewed:=private.checkpoint_small_indices_v1(d->'viewedCards');
 if d?'attemptsByCard' then
    select coalesce(array_agg(k::smallint order by k),'{}'),coalesce(array_agg(v::integer order by k),'{}') into f.attempt_indices,f.attempt_counts
    from jsonb_each_text(d->'attemptsByCard') t(k,v);
 end if;
 f.guide:=d->'ember';
 if private.expand_flashcard_checkpoint_v1(f)::text=d::text then return f;end if;
 return null;
exception when data_exception then return null;
end $$;

create or replace function private.pack_game_checkpoint_v1(kind text,d jsonb,words jsonb)
returns private.game_checkpoint_parts_v1 language plpgsql immutable set search_path='' as $$
declare p private.game_checkpoint_parts_v1;
begin
 case kind when 'matching' then p.matching:=private.pack_matching_checkpoint_v1(d,words);
           when 'fill-in-blank' then p.fill_in:=private.pack_fill_in_checkpoint_v1(d,words);
           when 'flashcards' then p.cards:=private.pack_flashcard_checkpoint_v1(d);
           else return null;end case;
 if p.matching is distinct from null or p.fill_in is distinct from null or p.cards is distinct from null then return p;end if;
 return null;
end $$;
create or replace function private.expand_game_checkpoint_v1(kind text,d jsonb,parts private.game_checkpoint_parts_v1,words jsonb)
returns jsonb language sql immutable set search_path='' as $$
 select case when (parts).matching is distinct from null then private.expand_matching_checkpoint_v1((parts).matching,words)
             when (parts).fill_in is distinct from null then private.expand_fill_in_checkpoint_v1((parts).fill_in,words)
             when (parts).cards is distinct from null then private.expand_flashcard_checkpoint_v1((parts).cards) else d end
$$;
do $$
declare original text:=pg_get_functiondef('private.pack_inserted_game_checkpoint_v1()'::regprocedure);
begin
 if cardinality(string_to_array(original,'    return new;'))<>2 then raise exception 'Expected checkpoint insert encoder';end if;
 execute replace(original,'    return new;',$body$    if new.activity_type='flashcards' and octet_length(new.state_data::text)<=51200 then
        new.checkpoint_parts:=private.pack_game_checkpoint_v1(new.activity_type,new.state_data,null);
        if new.checkpoint_parts is distinct from null then new.state_data:='{}';end if;
    end if;
    return new;$body$);
end $$;
revoke all on function private.pack_flashcard_checkpoint_v1(jsonb) from public,anon,authenticated;
with converted as materialized (
 select r.user_id,r.unit_key,r.activity_type,private.pack_game_checkpoint_v1(r.activity_type,r.state_data,null) parts
 from private.student_activity_state r where r.activity_type='flashcards' and r.checkpoint_parts is not distinct from null
)
update private.student_activity_state r set state_data='{}',checkpoint_parts=c.parts
from converted c where c.parts is distinct from null and (c.user_id,c.unit_key,c.activity_type)=(r.user_id,r.unit_key,r.activity_type);
commit;
