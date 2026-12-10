-- ============================================================================
-- Sparks v2 — Slice 3A: Profiles, School Admin, Settings, Roster & Exports
-- Uses ONLY the 25 sparks.* tables; strict RLS + security_invoker views.
-- ============================================================================

begin;

-- ============================================================================
-- 1. Profiles RLS & Self-Service Update Trigger (Students see ONLY own row)
-- ============================================================================
drop policy if exists profiles_self_select on sparks.profiles;
create policy profiles_self_select on sparks.profiles
    for select to authenticated
    using (user_id = sparks.actor_id());

drop policy if exists profiles_self_update on sparks.profiles;
create policy profiles_self_update on sparks.profiles
    for update to authenticated
    using (user_id = sparks.actor_id())
    with check (user_id = sparks.actor_id());

alter view sparks.v_profiles set (security_invoker = true);

create or replace function sparks.v_profiles_instead_update()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_row sparks.profiles;
begin
    if v_user is null or old.user_id <> v_user then
        raise exception 'You can only update your own profile.' using errcode = '42501';
    end if;

    update sparks.profiles
    set first_name = coalesce(nullif(trim(new.first_name), ''), first_name),
        last_name = coalesce(nullif(trim(new.last_name), ''), last_name),
        must_change_password = coalesce(new.must_change_password, must_change_password),
        updated_at = now()
    where user_id = v_user
    returning * into v_row;

    new.first_name := v_row.first_name;
    new.last_name := v_row.last_name;
    new.must_change_password := v_row.must_change_password;
    new.updated_at := v_row.updated_at;
    return new;
end;
$$;

drop trigger if exists v_profiles_instead_update on sparks.v_profiles;
create trigger v_profiles_instead_update
    instead of update on sparks.v_profiles
    for each row execute function sparks.v_profiles_instead_update();

create or replace function sparks.v2_ensure_allowlisted_teacher_profile()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_profile sparks.profiles;
begin
    if v_user is null then
        raise exception 'Authentication required.' using errcode = '42501';
    end if;

    select * into v_profile from sparks.profiles where user_id = v_user;
    if not found then
        return null;
    end if;

    if v_profile.role < 2 and not exists (
        select 1 from sparks.school_memberships
        where user_id = v_user and active and (role_mask & 6) <> 0
    ) then
        return null;
    end if;

    return jsonb_build_object(
        'user_id', v_profile.user_id,
        'role', case when v_profile.role >= 2 then 'teacher' else 'student' end,
        'is_platform_admin', (v_profile.role = 3),
        'first_name', v_profile.first_name,
        'last_name', v_profile.last_name,
        'email', v_profile.email::text,
        'grade_level', v_profile.grade_level,
        'section_letter', v_profile.section_letter::text,
        'must_change_password', v_profile.must_change_password,
        'created_at', v_profile.created_at,
        'updated_at', v_profile.updated_at
    );
end;
$$;

-- ============================================================================
-- 2. Group Pair Restrictions & Export Logs (RLS + Zero-Storage Views)
-- ============================================================================
drop policy if exists group_pair_teacher_all on sparks.group_pair_restrictions;
create policy group_pair_teacher_all on sparks.group_pair_restrictions
    for all to authenticated
    using (teacher_id = sparks.actor_id() and sparks.is_school_teacher(school_id))
    with check (teacher_id = sparks.actor_id() and sparks.is_school_teacher(school_id));

create or replace view sparks.v_teacher_group_pair_restrictions
with (security_invoker = true) as
select id, school_id, teacher_id, student_a_id, student_b_id, created_at
from sparks.group_pair_restrictions;

create or replace function sparks.v_group_pair_instead_write()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_a uuid;
    v_b uuid;
    v_row sparks.group_pair_restrictions;
begin
    if v_user is null then raise exception 'Authentication required.' using errcode = '42501'; end if;
    if tg_op = 'DELETE' then
        delete from sparks.group_pair_restrictions
        where id = old.id and teacher_id = v_user and school_id = old.school_id;
        return old;
    end if;

    if not sparks.is_school_teacher(new.school_id, v_user) then
        raise exception 'Only school teachers can manage group restrictions.' using errcode = '42501';
    end if;
    if new.student_a_id < new.student_b_id then
        v_a := new.student_a_id; v_b := new.student_b_id;
    else
        v_a := new.student_b_id; v_b := new.student_a_id;
    end if;

    insert into sparks.group_pair_restrictions (teacher_id, school_id, student_a_id, student_b_id)
    values (v_user, new.school_id, v_a, v_b)
    on conflict (teacher_id, school_id, student_a_id, student_b_id) do update
        set created_at = sparks.group_pair_restrictions.created_at
    returning * into v_row;

    new.id := v_row.id;
    new.teacher_id := v_row.teacher_id;
    new.student_a_id := v_row.student_a_id;
    new.student_b_id := v_row.student_b_id;
    new.created_at := v_row.created_at;
    return new;
end;
$$;

drop trigger if exists v_group_pair_instead_write on sparks.v_teacher_group_pair_restrictions;
create trigger v_group_pair_instead_write
    instead of insert or delete on sparks.v_teacher_group_pair_restrictions
    for each row execute function sparks.v_group_pair_instead_write();

-- Export logs backed by sparks.audit_logs (kind = 2, auto-pruned after 90 days)
drop policy if exists audit_logs_teacher_select on sparks.audit_logs;
create policy audit_logs_teacher_select on sparks.audit_logs
    for select to authenticated
    using (school_id is not null and sparks.is_school_teacher(school_id));

create or replace view sparks.v_export_logs
with (security_invoker = true) as
select
    id,
    school_id,
    actor_id as teacher_id,
    coalesce(details->'dataTypes', '[]'::jsonb) as data_types,
    coalesce((details->>'studentCount')::int, 0) as student_count,
    coalesce(details->>'format', 'json') as format,
    coalesce(details->>'filename', '') as filename,
    coalesce(details->'metadata', '{}'::jsonb) as metadata,
    created_at as timestamp
from sparks.audit_logs
where kind = 2;

create or replace function sparks.v_export_logs_instead_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_row sparks.audit_logs;
begin
    if v_user is null or not sparks.is_school_teacher(new.school_id, v_user) then
        raise exception 'Only school teachers can log exports.' using errcode = '42501';
    end if;

    insert into sparks.audit_logs (school_id, actor_id, kind, action, details, created_at)
    values (
        new.school_id,
        v_user,
        2,
        'export',
        jsonb_build_object(
            'dataTypes', coalesce(new.data_types, '[]'::jsonb),
            'studentCount', coalesce(new.student_count, 0),
            'format', coalesce(new.format, 'json'),
            'filename', coalesce(new.filename, ''),
            'metadata', coalesce(new.metadata, '{}'::jsonb)
        ),
        coalesce(new.timestamp, now())
    )
    returning * into v_row;

    new.id := v_row.id;
    new.teacher_id := v_row.actor_id;
    new.timestamp := v_row.created_at;
    return new;
end;
$$;

drop trigger if exists v_export_logs_instead_insert on sparks.v_export_logs;
create trigger v_export_logs_instead_insert
    instead of insert on sparks.v_export_logs
    for each row execute function sparks.v_export_logs_instead_insert();

-- ============================================================================
-- 3. School Admin & Settings RPCs (exact UI shapes)
-- ============================================================================
create or replace function sparks.is_school_admin(p_school_id uuid, p_user_id uuid default sparks.actor_id())
returns boolean
language sql
stable
set search_path = ''
as $$
    select exists (
        select 1 from sparks.profiles where user_id = p_user_id and role = 3
    ) or exists (
        select 1 from sparks.school_memberships
        where school_id = p_school_id and user_id = p_user_id and active and (role_mask & 4) <> 0
    );
$$;

create or replace function sparks.is_platform_admin(p_user_id uuid default sparks.actor_id())
returns boolean
language sql
stable
set search_path = ''
as $$
    select exists (select 1 from sparks.profiles where user_id = p_user_id and role = 3);
$$;

create or replace function sparks.roles_to_mask(p_roles text[])
returns smallint
language sql
immutable
set search_path = ''
as $$
    select greatest(1,
        (case when 'student' = any(coalesce(p_roles, '{}'::text[])) then 1 else 0 end) +
        (case when 'teacher' = any(coalesce(p_roles, '{}'::text[])) then 2 else 0 end) +
        (case when 'school_admin' = any(coalesce(p_roles, '{}'::text[])) then 4 else 0 end)
    )::smallint;
$$;

create or replace function sparks.mask_to_roles(p_mask smallint)
returns text[]
language sql
immutable
set search_path = ''
as $$
    select array_remove(ARRAY[
        case when (coalesce(p_mask, 1) & 1) <> 0 then 'student' end,
        case when (coalesce(p_mask, 1) & 2) <> 0 then 'teacher' end,
        case when (coalesce(p_mask, 1) & 4) <> 0 then 'school_admin' end
    ], null);
$$;

-- Upgrade v2_my_school_access to return both 'id' and 'schoolId' + 'platformAdmin'
create or replace function sparks.v2_my_school_access()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_profile sparks.profiles;
    v_schools jsonb;
begin
    if v_user is null then raise exception 'Authentication required.' using errcode = '42501'; end if;
    select * into v_profile from sparks.profiles where user_id = v_user;

    select coalesce(jsonb_agg(jsonb_build_object(
        'id', s.id,
        'schoolId', s.id,
        'name', s.name,
        'timezone', s.timezone,
        'active', s.active,
        'roleMask', m.role_mask,
        'roles', sparks.mask_to_roles(m.role_mask)
    ) order by s.name), '[]'::jsonb)
    into v_schools
    from sparks.school_memberships m
    join sparks.schools s on s.id = m.school_id
    where m.user_id = v_user and m.active;

    return jsonb_build_object(
        'userId', v_user,
        'platformAdmin', coalesce(v_profile.role = 3, false),
        'isPlatformAdmin', coalesce(v_profile.role = 3, false),
        'schools', v_schools
    );
end;
$$;

create or replace function sparks.v2_list_school_years(p_school_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
begin
    if v_user is null or not exists (
        select 1 from sparks.school_memberships
        where school_id = p_school_id and user_id = v_user and active
    ) and not sparks.is_platform_admin(v_user) then
        raise exception 'Not a member of this school.' using errcode = '42501';
    end if;

    return coalesce((
        select jsonb_agg(jsonb_build_object(
            'schoolId', y.school_id,
            'year', y.year,
            'label', coalesce(nullif(y.label, ''), y.year::text),
            'archived', y.archived,
            'createdAt', y.created_at
        ) order by y.year desc)
        from sparks.academic_years y
        where y.school_id = p_school_id
    ), '[]'::jsonb);
end;
$$;

create or replace function sparks.v2_set_school_year(
    p_school_id uuid,
    p_year integer,
    p_label text,
    p_archived boolean default false,
    p_expected_user_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_row sparks.academic_years;
begin
    if v_user is null then raise exception 'Authentication required.' using errcode = '42501'; end if;
    if p_expected_user_id is not null and p_expected_user_id <> v_user then
        raise exception 'The authenticated user does not match this request.' using errcode = '42501';
    end if;
    if not sparks.is_school_admin(p_school_id, v_user) and not sparks.is_school_teacher(p_school_id, v_user) then
        raise exception 'Not authorized to manage school years.' using errcode = '42501';
    end if;

    insert into sparks.academic_years (school_id, year, label, archived)
    values (p_school_id, p_year::smallint, coalesce(trim(p_label), p_year::text), coalesce(p_archived, false))
    on conflict (school_id, year) do update
        set label = excluded.label,
            archived = excluded.archived
    returning * into v_row;

    insert into sparks.audit_logs (school_id, actor_id, kind, action, details)
    values (p_school_id, v_user, 1, 'set_school_year', jsonb_build_object('year', v_row.year, 'archived', v_row.archived));

    return jsonb_build_object('schoolId', v_row.school_id, 'year', v_row.year, 'label', v_row.label, 'archived', v_row.archived);
end;
$$;

create or replace function sparks.v2_get_school_settings(p_school_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_settings jsonb;
begin
    if v_user is null then raise exception 'Authentication required.' using errcode = '42501'; end if;
    if not exists (
        select 1 from sparks.school_memberships
        where school_id = p_school_id and user_id = v_user and active
    ) and not sparks.is_platform_admin(v_user) then
        raise exception 'Not a member of this school.' using errcode = '42501';
    end if;

    select coalesce(settings, '{}'::jsonb) into v_settings
    from sparks.schools
    where id = p_school_id;

    return coalesce(v_settings, '{}'::jsonb);
end;
$$;

create or replace function sparks.v2_set_school_setting(
    p_school_id uuid,
    p_key text,
    p_value jsonb,
    p_expected_user_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_key text := trim(coalesce(p_key, ''));
    v_settings jsonb;
begin
    if v_user is null then raise exception 'Authentication required.' using errcode = '42501'; end if;
    if p_expected_user_id is not null and p_expected_user_id <> v_user then
        raise exception 'The authenticated user does not match this request.' using errcode = '42501';
    end if;
    if not sparks.is_school_teacher(p_school_id, v_user) then
        raise exception 'Only school teachers or admins can update school settings.' using errcode = '42501';
    end if;
    if v_key = '' then raise exception 'Setting key is required.'; end if;

    update sparks.schools
    set settings = jsonb_set(coalesce(settings, '{}'::jsonb), ARRAY[v_key], coalesce(p_value, '{}'::jsonb), true),
        updated_at = now()
    where id = p_school_id
    returning settings into v_settings;

    insert into sparks.audit_logs (school_id, actor_id, kind, action, details)
    values (p_school_id, v_user, 1, 'set_school_setting', jsonb_build_object('key', v_key));

    return coalesce(v_settings, '{}'::jsonb);
end;
$$;

create or replace function sparks.v2_set_school_settings(
    p_school_id uuid,
    p_settings jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_settings jsonb;
begin
    if v_user is null or not sparks.is_school_admin(p_school_id, v_user) then
        raise exception 'Only school admins can replace school settings.' using errcode = '42501';
    end if;

    update sparks.schools
    set settings = coalesce(settings, '{}'::jsonb) || coalesce(p_settings, '{}'::jsonb),
        updated_at = now()
    where id = p_school_id
    returning settings into v_settings;

    insert into sparks.audit_logs (school_id, actor_id, kind, action, details)
    values (p_school_id, v_user, 1, 'set_school_settings', jsonb_build_object('keys', coalesce((select jsonb_agg(k) from jsonb_object_keys(coalesce(p_settings, '{}'::jsonb)) k), '[]'::jsonb)));

    return coalesce(v_settings, '{}'::jsonb);
end;
$$;

create or replace function sparks.v2_create_school_with_admin_invitation(
    p_name text,
    p_timezone text default 'America/Panama',
    p_admin_email text default '',
    p_request_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_school sparks.schools;
    v_inv sparks.invitations;
begin
    if v_user is null or not sparks.is_platform_admin(v_user) then
        raise exception 'Only platform admins can create schools.' using errcode = '42501';
    end if;

    insert into sparks.schools (name, timezone)
    values (trim(p_name), coalesce(nullif(trim(p_timezone), ''), 'America/Panama'))
    returning * into v_school;

    insert into sparks.invitations (school_id, email, role_mask, invited_by)
    values (v_school.id, lower(trim(p_admin_email)), 6, v_user)
    returning * into v_inv;

    insert into sparks.audit_logs (school_id, actor_id, kind, action, details)
    values (v_school.id, v_user, 1, 'create_school', jsonb_build_object('name', v_school.name, 'adminEmail', v_inv.email::text));

    return jsonb_build_object(
        'school', jsonb_build_object('id', v_school.id, 'name', v_school.name, 'timezone', v_school.timezone, 'active', v_school.active),
        'invitation', jsonb_build_object('id', v_inv.id, 'email', v_inv.email::text, 'roles', sparks.mask_to_roles(v_inv.role_mask))
    );
end;
$$;

create or replace function sparks.v2_set_school_active(
    p_school_id uuid,
    p_active boolean
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_row sparks.schools;
begin
    if v_user is null or not sparks.is_platform_admin(v_user) then
        raise exception 'Only platform admins can change school status.' using errcode = '42501';
    end if;

    update sparks.schools set active = coalesce(p_active, true), updated_at = now()
    where id = p_school_id
    returning * into v_row;

    return jsonb_build_object('id', v_row.id, 'name', v_row.name, 'active', v_row.active);
end;
$$;

create or replace function sparks.v2_list_school_members_page(
    p_school_id uuid,
    p_search text default '',
    p_limit integer default 25,
    p_offset integer default 0
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_q text := lower(trim(coalesce(p_search, '')));
    v_limit integer := greatest(1, least(200, coalesce(p_limit, 25)));
    v_offset integer := greatest(0, coalesce(p_offset, 0));
    v_total integer;
    v_items jsonb;
begin
    if v_user is null or not sparks.is_school_teacher(p_school_id, v_user) then
        raise exception 'Not authorized to list school members.' using errcode = '42501';
    end if;

    select count(*)::int into v_total
    from sparks.school_memberships m
    join sparks.profiles p on p.user_id = m.user_id
    where m.school_id = p_school_id
      and (v_q = '' or lower(p.first_name || ' ' || p.last_name || ' ' || p.email::text) like '%' || v_q || '%');

    select coalesce(jsonb_agg(item), '[]'::jsonb) into v_items
    from (
        select jsonb_build_object(
            'userId', p.user_id,
            'email', p.email::text,
            'firstName', p.first_name,
            'lastName', p.last_name,
            'grade', coalesce(p.grade_level::text, ''),
            'section', coalesce(p.section_letter::text, ''),
            'active', m.active,
            'roles', sparks.mask_to_roles(m.role_mask),
            'createdAt', m.created_at
        ) as item
        from sparks.school_memberships m
        join sparks.profiles p on p.user_id = m.user_id
        where m.school_id = p_school_id
          and (v_q = '' or lower(p.first_name || ' ' || p.last_name || ' ' || p.email::text) like '%' || v_q || '%')
        order by p.last_name, p.first_name, p.email
        limit v_limit offset v_offset
    ) t;

    return jsonb_build_object('items', v_items, 'total', v_total, 'limit', v_limit, 'offset', v_offset);
end;
$$;

create or replace function sparks.v2_list_school_members(p_school_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
    return (sparks.v2_list_school_members_page(p_school_id, '', 200, 0))->'items';
end;
$$;

create or replace function sparks.v2_set_school_member(
    p_school_id uuid,
    p_user_id uuid,
    p_roles text[],
    p_active boolean default true,
    p_grade integer default null,
    p_section text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
    v_mask smallint := sparks.roles_to_mask(p_roles);
    v_sec char(1) := case when trim(coalesce(p_section, '')) ~* '^[A-Z]$' then upper(trim(p_section))::char(1) else null end;
begin
    if v_actor is null or not sparks.is_school_admin(p_school_id, v_actor) then
        raise exception 'Only school admins can update memberships.' using errcode = '42501';
    end if;

    insert into sparks.school_memberships (school_id, user_id, role_mask, active)
    values (p_school_id, p_user_id, v_mask, coalesce(p_active, true))
    on conflict (school_id, user_id) do update
        set role_mask = excluded.role_mask,
            active = excluded.active,
            updated_at = now();

    if p_grade is not null or p_section is not null then
        update sparks.profiles
        set grade_level = coalesce(p_grade::smallint, grade_level),
            section_letter = coalesce(v_sec, section_letter),
            updated_at = now()
        where user_id = p_user_id;
    end if;

    insert into sparks.audit_logs (school_id, actor_id, kind, action, details)
    values (p_school_id, v_actor, 1, 'set_school_member', jsonb_build_object('userId', p_user_id, 'roles', to_jsonb(sparks.mask_to_roles(v_mask)), 'active', coalesce(p_active, true)));

    return jsonb_build_object('schoolId', p_school_id, 'userId', p_user_id, 'roles', sparks.mask_to_roles(v_mask), 'active', coalesce(p_active, true));
end;
$$;

create or replace function sparks.v2_invite_school_member(
    p_school_id uuid,
    p_email text,
    p_roles text[]
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
    v_inv sparks.invitations;
begin
    if v_actor is null or not sparks.is_school_admin(p_school_id, v_actor) then
        raise exception 'Only school admins can invite members.' using errcode = '42501';
    end if;

    insert into sparks.invitations (school_id, email, role_mask, invited_by)
    values (p_school_id, lower(trim(p_email)), sparks.roles_to_mask(p_roles), v_actor)
    returning * into v_inv;

    return jsonb_build_object(
        'id', v_inv.id, 'schoolId', v_inv.school_id, 'email', v_inv.email::text,
        'roles', sparks.mask_to_roles(v_inv.role_mask), 'expiresAt', v_inv.expires_at, 'createdAt', v_inv.created_at
    );
end;
$$;

create or replace function sparks.v2_replace_initial_school_admin_invitation(
    p_school_id uuid,
    p_email text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
begin
    if v_actor is null or not sparks.is_platform_admin(v_actor) then
        raise exception 'Only platform admins can replace initial admin invitations.' using errcode = '42501';
    end if;

    update sparks.invitations
    set revoked_at = now()
    where school_id = p_school_id and class_id is null and (role_mask & 4) <> 0
      and accepted_at is null and revoked_at is null;

    return sparks.v2_invite_school_member(p_school_id, p_email, ARRAY['teacher', 'school_admin']);
end;
$$;

create or replace function sparks.v2_my_school_invitations()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_email text;
begin
    if v_user is null then raise exception 'Authentication required.' using errcode = '42501'; end if;
    select email::text into v_email from sparks.profiles where user_id = v_user;
    if v_email is null then return '[]'::jsonb; end if;

    return coalesce((
        select jsonb_agg(jsonb_build_object(
            'id', i.id, 'schoolId', i.school_id, 'schoolName', s.name,
            'email', i.email::text, 'roles', sparks.mask_to_roles(i.role_mask),
            'expiresAt', i.expires_at, 'createdAt', i.created_at
        ) order by i.created_at desc)
        from sparks.invitations i
        join sparks.schools s on s.id = i.school_id
        where i.class_id is null
          and i.email = v_email::citext
          and i.accepted_at is null
          and i.revoked_at is null
          and i.expires_at > now()
    ), '[]'::jsonb);
end;
$$;

create or replace function sparks.v2_accept_school_invitation(p_invitation_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_email text;
    v_inv sparks.invitations;
begin
    if v_user is null then raise exception 'Authentication required.' using errcode = '42501'; end if;
    select email::text into v_email from sparks.profiles where user_id = v_user;

    select * into v_inv
    from sparks.invitations
    where id = p_invitation_id and class_id is null
      and accepted_at is null and revoked_at is null and expires_at > now()
    for update;

    if not found or v_inv.email <> v_email::citext then
        raise exception 'Invitation is invalid or expired.' using errcode = '42501';
    end if;

    insert into sparks.school_memberships (school_id, user_id, role_mask, active)
    values (v_inv.school_id, v_user, v_inv.role_mask, true)
    on conflict (school_id, user_id) do update
        set role_mask = sparks.school_memberships.role_mask | excluded.role_mask,
            active = true,
            updated_at = now();

    update sparks.invitations set accepted_at = now() where id = v_inv.id;

    return jsonb_build_object('accepted', true, 'schoolId', v_inv.school_id, 'roles', sparks.mask_to_roles(v_inv.role_mask));
end;
$$;

create or replace function sparks.v2_revoke_school_invitation(p_invitation_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
    v_inv sparks.invitations;
begin
    if v_actor is null then raise exception 'Authentication required.' using errcode = '42501'; end if;
    select * into v_inv from sparks.invitations where id = p_invitation_id;
    if not found or not sparks.is_school_admin(v_inv.school_id, v_actor) then
        raise exception 'Not authorized to revoke invitation.' using errcode = '42501';
    end if;

    update sparks.invitations set revoked_at = now() where id = p_invitation_id;
    return jsonb_build_object('revoked', true, 'id', p_invitation_id);
end;
$$;

create or replace function sparks.v2_list_school_invitations(p_school_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
begin
    if v_actor is null or not sparks.is_school_admin(p_school_id, v_actor) then
        raise exception 'Only school admins can list invitations.' using errcode = '42501';
    end if;

    return coalesce((
        select jsonb_agg(jsonb_build_object(
            'id', i.id, 'schoolId', i.school_id, 'email', i.email::text,
            'roles', sparks.mask_to_roles(i.role_mask),
            'expiresAt', i.expires_at, 'acceptedAt', i.accepted_at,
            'revokedAt', i.revoked_at, 'createdAt', i.created_at
        ) order by i.created_at desc)
        from sparks.invitations i
        where i.school_id = p_school_id and i.class_id is null
    ), '[]'::jsonb);
end;
$$;

create or replace function sparks.v2_list_school_audit(p_school_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
begin
    if v_actor is null or not sparks.is_school_admin(p_school_id, v_actor) then
        raise exception 'Only school admins can view audit logs.' using errcode = '42501';
    end if;

    return coalesce((
        select jsonb_agg(jsonb_build_object(
            'id', a.id, 'schoolId', a.school_id, 'actorId', a.actor_id,
            'action', a.action, 'details', a.details, 'createdAt', a.created_at
        ) order by a.created_at desc)
        from (
            select * from sparks.audit_logs
            where school_id = p_school_id and kind = 1
            order by created_at desc
            limit 200
        ) a
    ), '[]'::jsonb);
end;
$$;

create or replace function sparks.v2_set_platform_admin(p_user_id uuid, p_active boolean)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
begin
    if v_actor is null or not sparks.is_platform_admin(v_actor) then
        raise exception 'Only platform admins can manage platform admins.' using errcode = '42501';
    end if;

    update sparks.profiles
    set role = case when coalesce(p_active, false) then 3 else 2 end,
        updated_at = now()
    where user_id = p_user_id;

    return jsonb_build_object('userId', p_user_id, 'active', coalesce(p_active, false));
end;
$$;

create or replace function sparks.v2_list_platform_admins()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
begin
    if v_actor is null or not sparks.is_platform_admin(v_actor) then
        raise exception 'Only platform admins can list platform admins.' using errcode = '42501';
    end if;

    return coalesce((
        select jsonb_agg(jsonb_build_object(
            'userId', p.user_id, 'email', p.email::text,
            'firstName', p.first_name, 'lastName', p.last_name
        ) order by p.email)
        from sparks.profiles p
        where p.role = 3
    ), '[]'::jsonb);
end;
$$;

-- ============================================================================
-- 4. Teacher Roster, Summaries, Word Hunt Reviews & Filters
-- ============================================================================
create or replace function sparks.v2_list_student_progress_summaries(
    p_school_id uuid,
    p_limit integer default 100,
    p_offset integer default 0,
    p_grade integer default null,
    p_section text default null,
    p_search text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
    v_limit integer := greatest(1, least(200, coalesce(p_limit, 100)));
    v_offset integer := greatest(0, coalesce(p_offset, 0));
    v_q text := lower(trim(coalesce(p_search, '')));
    v_sec text := upper(trim(coalesce(p_section, '')));
    v_total integer;
    v_items jsonb;
begin
    if v_actor is null or not sparks.is_school_teacher(p_school_id, v_actor) then
        raise exception 'Only school teachers can list student summaries.' using errcode = '42501';
    end if;

    select count(*)::int into v_total
    from sparks.school_memberships m
    join sparks.profiles p on p.user_id = m.user_id
    where m.school_id = p_school_id and m.active and (m.role_mask & 1) <> 0
      and (p_grade is null or p.grade_level = p_grade)
      and (v_sec = '' or p.section_letter = v_sec)
      and (v_q = '' or lower(p.first_name || ' ' || p.last_name || ' ' || p.email::text) like '%' || v_q || '%');

    select coalesce(jsonb_agg(item), '[]'::jsonb) into v_items
    from (
        select jsonb_build_object(
            'id', p.user_id,
            'userId', p.user_id,
            'email', p.email::text,
            'role', 'student',
            'mustChangePassword', p.must_change_password,
            'studentProfile', jsonb_build_object(
                'firstName', p.first_name, 'lastName', p.last_name,
                'email', p.email::text,
                'grade', coalesce(p.grade_level::text, ''),
                'group', coalesce(p.section_letter::text, '')
            ),
            'coins', coalesce(w.coins, 0),
            'coinData', jsonb_build_object(
                'balance', coalesce(w.coins, 0),
                'giftCoins', coalesce(w.gift_coins, 0),
                'totalEarned', coalesce(w.total_coins_earned, 0),
                'totalSpent', coalesce(w.total_coins_spent, 0),
                'totalGifted', coalesce(w.total_coins_gifted, 0)
            ),
            'totalXp', coalesce(w.total_xp, 0),
            'version', coalesce(w.version, 1),
            'createdAt', p.created_at,
            'updatedAt', coalesce(w.updated_at, p.updated_at)
        ) as item
        from sparks.school_memberships m
        join sparks.profiles p on p.user_id = m.user_id
        left join sparks.student_wallets w on w.user_id = p.user_id
        where m.school_id = p_school_id and m.active and (m.role_mask & 1) <> 0
          and (p_grade is null or p.grade_level = p_grade)
          and (v_sec = '' or p.section_letter = v_sec)
          and (v_q = '' or lower(p.first_name || ' ' || p.last_name || ' ' || p.email::text) like '%' || v_q || '%')
        order by p.grade_level nulls last, p.section_letter nulls last, p.last_name, p.first_name
        limit v_limit offset v_offset
    ) t;

    return jsonb_build_object('items', v_items, 'total', v_total, 'limit', v_limit, 'offset', v_offset);
end;
$$;

create or replace function sparks.v2_list_student_identity_roster(p_school_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
begin
    if v_actor is null or not sparks.is_school_teacher(p_school_id, v_actor) then
        raise exception 'Only school teachers can list student roster.' using errcode = '42501';
    end if;

    return coalesce((
        select jsonb_agg(jsonb_build_object(
            'id', p.user_id, 'userId', p.user_id, 'email', p.email::text, 'role', 'student',
            'mustChangePassword', p.must_change_password,
            'studentProfile', jsonb_build_object(
                'firstName', p.first_name, 'lastName', p.last_name,
                'email', p.email::text,
                'grade', coalesce(p.grade_level::text, ''),
                'group', coalesce(p.section_letter::text, '')
            ),
            'createdAt', p.created_at, 'updatedAt', p.updated_at
        ) order by p.grade_level nulls last, p.section_letter nulls last, p.last_name, p.first_name)
        from sparks.school_memberships m
        join sparks.profiles p on p.user_id = m.user_id
        where m.school_id = p_school_id and m.active and (m.role_mask & 1) <> 0
    ), '[]'::jsonb);
end;
$$;

create or replace function sparks.v2_list_student_identity_roster_by_ids(
    p_expected_user_id uuid,
    p_school_id uuid,
    p_user_ids uuid[]
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
begin
    if v_actor is null then raise exception 'Authentication required.' using errcode = '42501'; end if;
    if p_expected_user_id is not null and p_expected_user_id <> v_actor then
        raise exception 'Authenticated actor mismatch.' using errcode = '42501';
    end if;
    if not sparks.is_school_teacher(p_school_id, v_actor) then
        raise exception 'Only school teachers can inspect student identities.' using errcode = '42501';
    end if;

    return coalesce((
        select jsonb_agg(jsonb_build_object(
            'id', p.user_id, 'userId', p.user_id, 'email', p.email::text, 'role', 'student',
            'mustChangePassword', p.must_change_password,
            'studentProfile', jsonb_build_object(
                'firstName', p.first_name, 'lastName', p.last_name,
                'email', p.email::text,
                'grade', coalesce(p.grade_level::text, ''),
                'group', coalesce(p.section_letter::text, '')
            ),
            'createdAt', p.created_at, 'updatedAt', p.updated_at
        ) order by p.last_name, p.first_name)
        from sparks.school_memberships m
        join sparks.profiles p on p.user_id = m.user_id
        where m.school_id = p_school_id and m.active
          and p.user_id = any(coalesce(p_user_ids, '{}'::uuid[]))
    ), '[]'::jsonb);
end;
$$;

create or replace function sparks.v2_list_student_roster_filters(p_school_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
    v_grades jsonb;
    v_classes jsonb;
begin
    if v_actor is null or not sparks.is_school_teacher(p_school_id, v_actor) then
        raise exception 'Only school teachers can view roster filters.' using errcode = '42501';
    end if;

    select coalesce(jsonb_agg(grade_level order by grade_level), '[]'::jsonb)
    into v_grades
    from (
        select distinct p.grade_level
        from sparks.school_memberships m
        join sparks.profiles p on p.user_id = m.user_id
        where m.school_id = p_school_id and m.active and (m.role_mask & 1) <> 0
          and p.grade_level is not null
    ) g;

    select coalesce(jsonb_agg(jsonb_build_object('grade', grade_level::text, 'section', section_letter::text) order by grade_level, section_letter), '[]'::jsonb)
    into v_classes
    from (
        select distinct p.grade_level, p.section_letter
        from sparks.school_memberships m
        join sparks.profiles p on p.user_id = m.user_id
        where m.school_id = p_school_id and m.active and (m.role_mask & 1) <> 0
          and p.grade_level is not null and p.section_letter is not null
    ) c;

    return jsonb_build_object('grades', v_grades, 'classes', v_classes);
end;
$$;

create or replace function sparks.v2_list_word_hunt_reviews(p_school_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
begin
    if v_actor is null or not sparks.is_school_teacher(p_school_id, v_actor) then
        raise exception 'Only school teachers can review Word Hunt submissions.' using errcode = '42501';
    end if;

    return coalesce((
        select jsonb_agg(sparks.build_student_progress_snapshot(sub.user_id, p_school_id))
        from (
            select distinct sa.user_id
            from sparks.student_assignments sa
            join sparks.assignments a on a.id = sa.assignment_id
            where a.school_id = p_school_id
              and sa.unit_work is not null
              and (sa.unit_work ? 'wordHunt' or sa.unit_work ? 'images')
        ) sub
    ), '[]'::jsonb);
end;
$$;

-- ============================================================================
-- 5. Least-Privilege Grants
-- ============================================================================
grant select, update on sparks.v_profiles to authenticated, service_role;
grant select, update on sparks.profiles to authenticated, service_role;
grant select, insert, delete on sparks.v_teacher_group_pair_restrictions to authenticated, service_role;
grant select, insert, delete on sparks.group_pair_restrictions to authenticated, service_role;
grant select, insert on sparks.v_export_logs to authenticated, service_role;
grant select, insert on sparks.audit_logs to authenticated, service_role;

revoke all on function
    sparks.v_profiles_instead_update(),
    sparks.v_group_pair_instead_write(),
    sparks.v_export_logs_instead_insert(),
    sparks.is_school_admin(uuid, uuid),
    sparks.is_platform_admin(uuid),
    sparks.roles_to_mask(text[]),
    sparks.mask_to_roles(smallint)
from public, anon, authenticated;

revoke all on function
    sparks.v2_ensure_allowlisted_teacher_profile(),
    sparks.v2_my_school_access(),
    sparks.v2_list_school_years(uuid),
    sparks.v2_set_school_year(uuid, integer, text, boolean, uuid),
    sparks.v2_get_school_settings(uuid),
    sparks.v2_set_school_setting(uuid, text, jsonb, uuid),
    sparks.v2_set_school_settings(uuid, jsonb),
    sparks.v2_create_school_with_admin_invitation(text, text, text, text),
    sparks.v2_set_school_active(uuid, boolean),
    sparks.v2_list_school_members_page(uuid, text, integer, integer),
    sparks.v2_list_school_members(uuid),
    sparks.v2_set_school_member(uuid, uuid, text[], boolean, integer, text),
    sparks.v2_invite_school_member(uuid, text, text[]),
    sparks.v2_replace_initial_school_admin_invitation(uuid, text),
    sparks.v2_my_school_invitations(),
    sparks.v2_accept_school_invitation(uuid),
    sparks.v2_revoke_school_invitation(uuid),
    sparks.v2_list_school_invitations(uuid),
    sparks.v2_list_school_audit(uuid),
    sparks.v2_set_platform_admin(uuid, boolean),
    sparks.v2_list_platform_admins(),
    sparks.v2_list_student_progress_summaries(uuid, integer, integer, integer, text, text),
    sparks.v2_list_student_identity_roster(uuid),
    sparks.v2_list_student_identity_roster_by_ids(uuid, uuid, uuid[]),
    sparks.v2_list_student_roster_filters(uuid),
    sparks.v2_list_word_hunt_reviews(uuid)
from public, anon, authenticated;

grant execute on function
    sparks.v2_ensure_allowlisted_teacher_profile(),
    sparks.v2_my_school_access(),
    sparks.v2_list_school_years(uuid),
    sparks.v2_set_school_year(uuid, integer, text, boolean, uuid),
    sparks.v2_get_school_settings(uuid),
    sparks.v2_set_school_setting(uuid, text, jsonb, uuid),
    sparks.v2_set_school_settings(uuid, jsonb),
    sparks.v2_create_school_with_admin_invitation(text, text, text, text),
    sparks.v2_set_school_active(uuid, boolean),
    sparks.v2_list_school_members_page(uuid, text, integer, integer),
    sparks.v2_list_school_members(uuid),
    sparks.v2_set_school_member(uuid, uuid, text[], boolean, integer, text),
    sparks.v2_invite_school_member(uuid, text, text[]),
    sparks.v2_replace_initial_school_admin_invitation(uuid, text),
    sparks.v2_my_school_invitations(),
    sparks.v2_accept_school_invitation(uuid),
    sparks.v2_revoke_school_invitation(uuid),
    sparks.v2_list_school_invitations(uuid),
    sparks.v2_list_school_audit(uuid),
    sparks.v2_set_platform_admin(uuid, boolean),
    sparks.v2_list_platform_admins(),
    sparks.v2_list_student_progress_summaries(uuid, integer, integer, integer, text, text),
    sparks.v2_list_student_identity_roster(uuid),
    sparks.v2_list_student_identity_roster_by_ids(uuid, uuid, uuid[]),
    sparks.v2_list_student_roster_filters(uuid),
    sparks.v2_list_word_hunt_reviews(uuid)
to authenticated, service_role;

commit;

notify pgrst, 'reload schema';
