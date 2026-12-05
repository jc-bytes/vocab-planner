-- Keep shuffled order as positions in the exact published edition. Older words
-- that differ from that edition survive at their precise positions as literals.
begin;
set local lock_timeout='5s';
lock table private.student_activity_state in share row exclusive mode;
create type private.fill_in_checkpoint_v1 as (position integer,score integer,attempts integer,word_slots smallint[],other_words jsonb);
alter type private.game_checkpoint_parts_v1 add attribute fill_in private.fill_in_checkpoint_v1 cascade;

create function private.expand_fill_in_checkpoint_v1(f private.fill_in_checkpoint_v1,words jsonb)
returns jsonb language sql immutable set search_path='' as $$
 select jsonb_build_object('currentIndex',f.position,'score',f.score,'attempts',f.attempts,
 'shuffledWords',(select coalesce(jsonb_agg(case when slot<0 then f.other_words->(-1-slot)::integer else words->slot::integer end order by n),'[]')
                 from unnest(f.word_slots) with ordinality s(slot,n)))
$$;
create function private.pack_fill_in_checkpoint_v1(d jsonb,words jsonb)
returns private.fill_in_checkpoint_v1 language plpgsql immutable set search_path='' as $$
declare f private.fill_in_checkpoint_v1; w record; linked integer:=0; slot smallint; misses integer:=0;
begin
 if jsonb_typeof(words) is distinct from 'array' or jsonb_typeof(d->'shuffledWords') is distinct from 'array' then return null;end if;
 f.position:=(d->>'currentIndex')::integer;f.score:=(d->>'score')::integer;f.attempts:=(d->>'attempts')::integer;
 f.word_slots:='{}';f.other_words:='[]';
 for w in select item from jsonb_array_elements(d->'shuffledWords') with ordinality x(item,n) order by n loop
    select case when count(*)=1 then (min(n)-1)::smallint end into slot from jsonb_array_elements(words) with ordinality x(item,n) where x.item::text=w.item::text;
    if slot is null then
        misses:=misses+1;slot:=(-misses)::smallint;f.other_words:=jsonb_insert(f.other_words,array['-1'],w.item,true);
    else linked:=linked+1;end if;
    f.word_slots:=array_append(f.word_slots,slot);
 end loop;
 if linked>0 and private.expand_fill_in_checkpoint_v1(f,words)::text=d::text then return f;end if;
 return null;
exception when data_exception then return null;
end;
$$;

create or replace function private.pack_game_checkpoint_v1(kind text,d jsonb,words jsonb)
returns private.game_checkpoint_parts_v1 language plpgsql immutable set search_path='' as $$
declare p private.game_checkpoint_parts_v1;
begin
 case kind when 'matching' then p.matching:=private.pack_matching_checkpoint_v1(d,words);
           when 'fill-in-blank' then p.fill_in:=private.pack_fill_in_checkpoint_v1(d,words);
           else return null;end case;
 if p.matching is distinct from null or p.fill_in is distinct from null then return p;end if;
 return null;
end $$;
create or replace function private.expand_game_checkpoint_v1(kind text,d jsonb,parts private.game_checkpoint_parts_v1,words jsonb)
returns jsonb language sql immutable set search_path='' as $$
 select case when (parts).matching is distinct from null then private.expand_matching_checkpoint_v1((parts).matching,words)
             when (parts).fill_in is distinct from null then private.expand_fill_in_checkpoint_v1((parts).fill_in,words) else d end
$$;
do $$
declare original text:=pg_get_functiondef('private.pack_inserted_game_checkpoint_v1()'::regprocedure);
begin
 if cardinality(string_to_array(original,'new.activity_type=''matching'''))<>2 then raise exception 'Expected Matching encoder';end if;
 execute replace(original,'new.activity_type=''matching''','new.activity_type in (''matching'',''fill-in-blank'')');
end $$;
revoke all on function private.pack_fill_in_checkpoint_v1(jsonb,jsonb) from public,anon,authenticated;
with converted as materialized (
 select r.user_id,r.unit_key,r.activity_type,a.version_id,private.pack_game_checkpoint_v1(r.activity_type,r.state_data,v.student_content->'words') parts
 from private.student_activity_state r join public.class_assignments a on a.id=r.assignment_id
 join private.class_material_versions v on v.id=a.version_id where r.activity_type='fill-in-blank' and r.checkpoint_parts is not distinct from null
)
update private.student_activity_state r set state_data='{}',checkpoint_parts=c.parts,checkpoint_edition=c.version_id
from converted c where c.parts is distinct from null and (c.user_id,c.unit_key,c.activity_type)=(r.user_id,r.unit_key,r.activity_type);
commit;
