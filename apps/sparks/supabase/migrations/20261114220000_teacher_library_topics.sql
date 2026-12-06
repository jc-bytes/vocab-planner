create table public.library_material_topics (
    id uuid primary key default gen_random_uuid(),
    school_id uuid not null references public.schools(id),
    vocabulary_id text references public.vocabularies(id),
    spark_id text references public.weekly_sparks(id),
    topics text[] not null default '{}',
    revision integer not null default 1 check (revision > 0),
    check (num_nonnulls(vocabulary_id, spark_id) = 1),
    check (cardinality(topics) <= 12),
    unique (school_id, vocabulary_id),
    unique (school_id, spark_id)
);

alter table public.library_material_topics enable row level security;
revoke all on public.library_material_topics from public, anon, authenticated;
grant select on public.library_material_topics to authenticated;
create policy library_topics_read on public.library_material_topics for select to authenticated
    using (private.can_edit_school_library(school_id));

create function public.save_library_topics_v1(p_school_id uuid, p_kind text, p_material_id text,
    p_topics text[], p_expected_revision integer) returns public.library_material_topics
language plpgsql security definer set search_path = '' as $$
declare
    result public.library_material_topics;
    material_school uuid;
    topic text;
begin
    if private.can_edit_school_library(p_school_id) is not true then
        raise exception 'School library unavailable.' using errcode='42501';
    end if;
    if p_kind = 'vocabulary' then
        select school_id into material_school from public.vocabularies where id=p_material_id for share;
    elsif p_kind = 'spark' then
        select school_id into material_school from public.weekly_sparks where id=p_material_id for share;
    else
        raise exception 'Unsupported material type.' using errcode='22023';
    end if;
    if material_school is null or material_school is distinct from p_school_id then
        raise exception 'Material unavailable.' using errcode='42501';
    end if;
    if p_topics is null or cardinality(p_topics)>12 or p_expected_revision is null or p_expected_revision<0 then
        raise exception 'Choose up to 12 topics.' using errcode='22023';
    end if;
    foreach topic in array p_topics loop
        if topic is null or topic <> btrim(topic) or length(topic) not between 1 and 60 then
            raise exception 'Topics must contain 1 to 60 characters.' using errcode='22023';
        end if;
    end loop;
    if (select count(distinct lower(value)) from unnest(p_topics) value) <> cardinality(p_topics) then
        raise exception 'Remove duplicate topics.' using errcode='22023';
    end if;
    perform pg_advisory_xact_lock(hashtextextended(p_school_id::text||':'||p_kind||':'||p_material_id,0));
    select * into result from public.library_material_topics
        where school_id=p_school_id and case when p_kind='vocabulary' then vocabulary_id=p_material_id else spark_id=p_material_id end
        for update;
    if coalesce(result.revision,0) <> p_expected_revision then
        raise exception 'Topics changed elsewhere. Reopen Topics and try again.' using errcode='40001';
    end if;
    if result.id is null then
        insert into public.library_material_topics(school_id,vocabulary_id,spark_id,topics)
        values(p_school_id,case when p_kind='vocabulary' then p_material_id end,
            case when p_kind='spark' then p_material_id end,p_topics) returning * into result;
    else
        update public.library_material_topics set topics=p_topics,revision=revision+1 where id=result.id returning * into result;
    end if;
    return result;
end;
$$;
revoke all on function public.save_library_topics_v1(uuid,text,text,text[],integer) from public,anon;
grant execute on function public.save_library_topics_v1(uuid,text,text,text[],integer) to authenticated;

