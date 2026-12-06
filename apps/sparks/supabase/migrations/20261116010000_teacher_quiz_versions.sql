create table public.teacher_quiz_drafts (
    school_id uuid not null references public.schools(id),
    owner_id uuid not null references auth.users(id) on delete cascade,
    quiz_id text not null check (length(quiz_id) between 1 and 200),
    draft jsonb not null,
    revision integer not null default 1 check (revision > 0),
    updated_at timestamptz not null default now(),
    primary key (school_id, owner_id, quiz_id),
    check (jsonb_typeof(draft) = 'object' and draft->>'quizId' = quiz_id)
);

alter table public.teacher_quiz_drafts enable row level security;
revoke all on public.teacher_quiz_drafts from public, anon, authenticated;
grant select on public.teacher_quiz_drafts to authenticated;
create policy teacher_quiz_owner_read on public.teacher_quiz_drafts for select to authenticated
    using (owner_id = (select auth.uid()) and private.can_edit_school_library(school_id));

create function public.save_teacher_quiz_draft_v1(p_school_id uuid, p_quiz_id text,
    p_draft jsonb, p_expected_revision integer) returns public.teacher_quiz_drafts
language plpgsql security definer set search_path = '' as $$
declare
    result public.teacher_quiz_drafts;
    actor uuid := auth.uid();
begin
    if actor is null or private.can_edit_school_library(p_school_id) is not true then
        raise exception 'Quiz storage unavailable.' using errcode = '42501';
    end if;
    if p_quiz_id is null or length(p_quiz_id) not between 1 and 200
        or p_expected_revision is null or p_expected_revision < 0
        or p_draft is null or jsonb_typeof(p_draft) is distinct from 'object'
        or p_draft->>'quizId' is distinct from p_quiz_id
        or jsonb_typeof(p_draft->'vocabSet') is distinct from 'object'
        or jsonb_typeof(p_draft->'state') is distinct from 'object'
        or jsonb_typeof(p_draft->'state'->'questions') is distinct from 'array'
        or jsonb_typeof(p_draft->'state'->'quizSections') is distinct from 'array' then
        raise exception 'Invalid quiz draft.' using errcode = '22023';
    end if;
    perform pg_advisory_xact_lock(hashtextextended(p_school_id::text || ':' || actor::text || ':' || p_quiz_id, 0));
    select * into result from public.teacher_quiz_drafts
        where school_id = p_school_id and owner_id = actor and quiz_id = p_quiz_id for update;
    if coalesce(result.revision, 0) <> p_expected_revision then
        raise exception 'This quiz changed on another device. Create a version to keep your changes.' using errcode = '40001';
    end if;
    if result.quiz_id is null then
        insert into public.teacher_quiz_drafts(school_id, owner_id, quiz_id, draft)
            values(p_school_id, actor, p_quiz_id, p_draft) returning * into result;
    else
        update public.teacher_quiz_drafts set draft = p_draft, revision = revision + 1, updated_at = now()
            where school_id = p_school_id and owner_id = actor and quiz_id = p_quiz_id returning * into result;
    end if;
    return result;
end;
$$;
revoke all on function public.save_teacher_quiz_draft_v1(uuid,text,jsonb,integer) from public, anon;
grant execute on function public.save_teacher_quiz_draft_v1(uuid,text,jsonb,integer) to authenticated;


