-- Sparks v2 Slice 1: Curriculum, Subjects & Leaderboards RLS, Views, and RPCs
-- Enables direct authenticated reads/writes on sparks.v_vocabularies, sparks.v_weekly_sparks,
-- and sparks.v_teacher_subjects via RLS + INSTEAD OF triggers, and keeps sparks.profiles private
-- by serving Arcade leaderboards through authorized RPCs.

begin;

-- ============================================================================
-- 1. RLS Policies on sparks.materials & sparks.subjects
-- ============================================================================

drop policy if exists materials_school_select on sparks.materials;
create policy materials_school_select on sparks.materials
    for select to authenticated
    using (
        exists (
            select 1 from sparks.school_memberships m
            where m.school_id = materials.school_id
              and m.user_id = sparks.actor_id()
              and m.active
              and (
                  (m.role_mask & 6) <> 0
                  or (materials.archived_at is null and materials.status = 1)
              )
        )
    );

drop policy if exists materials_teacher_write on sparks.materials;
create policy materials_teacher_write on sparks.materials
    for all to authenticated
    using (sparks.is_school_teacher(materials.school_id))
    with check (sparks.is_school_teacher(materials.school_id));

drop policy if exists subjects_school_select on sparks.subjects;
create policy subjects_school_select on sparks.subjects
    for select to authenticated
    using (
        exists (
            select 1 from sparks.school_memberships m
            where m.school_id = subjects.school_id
              and m.user_id = sparks.actor_id()
              and m.active
        )
    );

drop policy if exists subjects_teacher_write on sparks.subjects;
create policy subjects_teacher_write on sparks.subjects
    for all to authenticated
    using (sparks.is_school_teacher(subjects.school_id))
    with check (sparks.is_school_teacher(subjects.school_id));

-- ============================================================================
-- 2. Security-Invoker Views + INSTEAD OF Triggers for Subjects & Weekly Sparks
-- ============================================================================

alter view sparks.v_vocabularies set (security_invoker = true);
alter view sparks.v_weekly_sparks set (security_invoker = true);
alter view sparks.v_teacher_subjects set (security_invoker = true);

grant select on sparks.materials to authenticated;
grant insert, update on sparks.materials to authenticated;
grant select, insert, update on sparks.subjects to authenticated;

grant select on sparks.v_vocabularies to authenticated;
grant select, insert, update on sparks.v_weekly_sparks to authenticated;
grant select, insert, update on sparks.v_teacher_subjects to authenticated;

create or replace function sparks.v_teacher_subjects_write_trg()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
    v_slug text;
    v_row sparks.subjects;
begin
    if v_actor is null or not sparks.is_school_teacher(new.school_id, v_actor) then
        raise exception 'Only school teachers can manage subjects.' using errcode = '42501';
    end if;

    v_slug := coalesce(
        nullif(trim(new.slug), ''),
        nullif(trim(both '-' from lower(regexp_replace(coalesce(new.name, ''), '[^a-zA-Z0-9]+', '-', 'g'))), ''),
        'subject'
    );

    if tg_op = 'INSERT' then
        insert into sparks.subjects (
            id, school_id, owner_id, slug, name, color, sort_order, archived
        ) values (
            coalesce(new.id, gen_random_uuid()),
            new.school_id,
            v_actor,
            v_slug,
            trim(new.name),
            coalesce(nullif(trim(new.color), ''), '#2563eb'),
            coalesce(new.sort_order, 0),
            coalesce(new.archived, false)
        )
        returning * into v_row;
    else
        update sparks.subjects
        set name = coalesce(nullif(trim(new.name), ''), name),
            slug = v_slug,
            color = coalesce(nullif(trim(new.color), ''), color),
            sort_order = coalesce(new.sort_order, sort_order),
            archived = coalesce(new.archived, archived),
            updated_at = now()
        where id = old.id and school_id = old.school_id
        returning * into v_row;
    end if;

    new.id := v_row.id;
    new.school_id := v_row.school_id;
    new.owner_id := v_row.owner_id;
    new.slug := v_row.slug;
    new.name := v_row.name;
    new.color := v_row.color;
    new.sort_order := v_row.sort_order;
    new.archived := v_row.archived;
    new.created_at := v_row.created_at;
    new.updated_at := v_row.updated_at;
    return new;
end;
$$;

drop trigger if exists v_teacher_subjects_instead_write on sparks.v_teacher_subjects;
create trigger v_teacher_subjects_instead_write
    instead of insert or update on sparks.v_teacher_subjects
    for each row execute function sparks.v_teacher_subjects_write_trg();

create or replace function sparks.v_weekly_sparks_write_trg()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
    v_slug text;
    v_grades smallint[];
    v_status smallint;
    v_content jsonb;
    v_row sparks.materials;
begin
    if v_actor is null or not sparks.is_school_teacher(new.school_id, v_actor) then
        raise exception 'Only school teachers can manage weekly sparks.' using errcode = '42501';
    end if;

    v_slug := case when new.id like 'spark:%' then new.id else 'spark:' || new.id end;
    v_grades := coalesce(
        (select array_agg(g::smallint) from unnest(coalesce(new.target_grades, array['6','7','8','9'])) g where g ~ '^[0-9]+$'),
        '{6,7,8,9}'::smallint[]
    );
    v_status := case new.status when 'draft' then 0::smallint when 'archived' then 2::smallint else 1::smallint end;
    v_content := jsonb_build_object(
        'sparkType', coalesce(new.spark_type, 'cool_fact'),
        'sparkText', coalesce(new.spark_text, ''),
        'whyItMatters', coalesce(new.why_it_matters, ''),
        'question', coalesce(new.question, ''),
        'gradeQuestions', coalesce(new.grade_questions, '{}'::jsonb),
        'checkMode', coalesce(new.check_mode, 'open'),
        'questions', coalesce(new.questions, '[]'::jsonb),
        'sourceTitle', coalesce(new.source_title, ''),
        'sourceUrl', coalesce(new.source_url, '')
    );

    if tg_op = 'INSERT' then
        insert into sparks.materials (
            school_id, owner_id, subject_id, slug, kind, title,
            grades, topics, schedule_date, status, content
        ) values (
            new.school_id, v_actor, new.teacher_subject_id, v_slug, 2::smallint,
            coalesce(new.title, ''), v_grades, coalesce(new.topics, '{}'::text[]),
            new.scheduled_date, v_status, v_content
        )
        on conflict (school_id, slug) do update
        set title = excluded.title,
            subject_id = coalesce(excluded.subject_id, sparks.materials.subject_id),
            grades = excluded.grades,
            topics = excluded.topics,
            schedule_date = excluded.schedule_date,
            status = excluded.status,
            content = excluded.content,
            content_revision = sparks.materials.content_revision + 1,
            updated_at = now()
        returning * into v_row;
    else
        update sparks.materials
        set title = coalesce(new.title, title),
            subject_id = coalesce(new.teacher_subject_id, subject_id),
            grades = v_grades,
            topics = coalesce(new.topics, topics),
            schedule_date = new.scheduled_date,
            status = v_status,
            content = v_content,
            content_revision = content_revision + 1,
            updated_at = now()
        where school_id = old.school_id
          and kind = 2
          and slug = case when old.id like 'spark:%' then old.id else 'spark:' || old.id end
        returning * into v_row;
    end if;

    new.material_id := v_row.id;
    new.created_at := v_row.created_at;
    new.updated_at := v_row.updated_at;
    return new;
end;
$$;

drop trigger if exists v_weekly_sparks_instead_write on sparks.v_weekly_sparks;
create trigger v_weekly_sparks_instead_write
    instead of insert or update on sparks.v_weekly_sparks
    for each row execute function sparks.v_weekly_sparks_write_trg();

-- ============================================================================
-- 3. Vocabulary Placement Bulk Update & Authorized Arcade Leaderboard RPCs
-- ============================================================================

create or replace function sparks.v2_update_vocabulary_placements(
    p_school_id uuid,
    p_updates jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
    v_item jsonb;
    v_requested integer := 0;
    v_updated integer := 0;
    v_rc integer := 0;
    v_exp integer;
begin
    if v_actor is null or not sparks.is_school_teacher(p_school_id, v_actor) then
        raise exception 'Only school teachers can update vocabulary placements.' using errcode = '42501';
    end if;
    if jsonb_typeof(coalesce(p_updates, '[]'::jsonb)) <> 'array' then
        raise exception 'Placement updates must be an array.';
    end if;

    for v_item in select value from jsonb_array_elements(coalesce(p_updates, '[]'::jsonb)) loop
        v_requested := v_requested + 1;
        v_exp := case when (v_item ->> 'expected_revision') ~ '^[0-9]+$' then (v_item ->> 'expected_revision')::integer else null end;

        update sparks.materials
        set schedule_date = nullif(v_item ->> 'assigned_date', '')::date,
            trimester = coalesce(v_item ->> 'trimester', ''),
            month = coalesce(v_item ->> 'month', ''),
            week = case when (v_item ->> 'week') ~ '^[0-9]+$' then (v_item ->> 'week')::smallint else null end,
            content_revision = content_revision + 1,
            updated_at = now()
        where school_id = p_school_id
          and kind = 1
          and slug = v_item ->> 'id'
          and (v_exp is null or content_revision = v_exp);

        get diagnostics v_rc = row_count;
        v_updated := v_updated + v_rc;
    end loop;

    return jsonb_build_object('requested', v_requested, 'updated', v_updated);
end;
$$;

create or replace function sparks.v2_list_arcade_scores_top(
    p_grade smallint,
    p_game_id text,
    p_lower_is_better boolean default false,
    p_limit integer default 5
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_lim integer := least(greatest(coalesce(p_limit, 5), 1), 50);
    v_rows jsonb;
begin
    if v_user is null then raise exception 'Authentication required.' using errcode = '42501'; end if;

    if coalesce(p_lower_is_better, false) then
        select coalesce(jsonb_agg(to_jsonb(r)), '[]'::jsonb) into v_rows
        from (
            select sc.user_id, sc.game_id, sc.best_score as score,
                   trim(concat_ws(' ', p.first_name, p.last_name)) as name,
                   p.grade_level, sc.metadata, sc.updated_at as timestamp, sc.updated_at
            from sparks.arcade_scores sc
            join sparks.profiles p on p.user_id = sc.user_id
            where sc.game_id = trim(p_game_id)
              and (p_grade is null or p.grade_level = p_grade)
            order by sc.best_score asc, sc.updated_at asc
            limit v_lim
        ) r;
    else
        select coalesce(jsonb_agg(to_jsonb(r)), '[]'::jsonb) into v_rows
        from (
            select sc.user_id, sc.game_id, sc.best_score as score,
                   trim(concat_ws(' ', p.first_name, p.last_name)) as name,
                   p.grade_level, sc.metadata, sc.updated_at as timestamp, sc.updated_at
            from sparks.arcade_scores sc
            join sparks.profiles p on p.user_id = sc.user_id
            where sc.game_id = trim(p_game_id)
              and (p_grade is null or p.grade_level = p_grade)
            order by sc.best_score desc, sc.updated_at asc
            limit v_lim
        ) r;
    end if;

    return v_rows;
end;
$$;

create or replace function sparks.v2_list_user_arcade_scores(p_user_id uuid default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
    v_target uuid := coalesce(p_user_id, v_actor);
begin
    if v_actor is null then raise exception 'Authentication required.' using errcode = '42501'; end if;
    if v_target <> v_actor and not exists (
        select 1
        from sparks.school_memberships mt
        join sparks.school_memberships ms on ms.school_id = mt.school_id
        where mt.user_id = v_actor and mt.active and (mt.role_mask & 6) <> 0
          and ms.user_id = v_target and ms.active
    ) then
        raise exception 'Not authorized to read scores for this user.' using errcode = '42501';
    end if;

    return coalesce((
        select jsonb_agg(jsonb_build_object(
            'user_id', sc.user_id,
            'game_id', sc.game_id,
            'score', sc.best_score,
            'name', trim(concat_ws(' ', p.first_name, p.last_name)),
            'grade_level', p.grade_level,
            'metadata', sc.metadata,
            'timestamp', sc.updated_at,
            'updated_at', sc.updated_at
        ) order by sc.game_id)
        from sparks.arcade_scores sc
        join sparks.profiles p on p.user_id = sc.user_id
        where sc.user_id = v_target
    ), '[]'::jsonb);
end;
$$;

grant execute on function
    sparks.v2_update_vocabulary_placements(uuid, jsonb),
    sparks.v2_list_arcade_scores_top(smallint, text, boolean, integer),
    sparks.v2_list_user_arcade_scores(uuid)
to authenticated;

commit;

notify pgrst, 'reload schema';
