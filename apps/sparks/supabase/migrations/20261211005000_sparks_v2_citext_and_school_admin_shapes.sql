-- =============================================================================
-- Sparks v2: Fix citext search_path crashes and align School/Platform admin RPC
-- response shapes with js/schoolAdminView.js & js/platformAdministrationView.js
-- =============================================================================
-- Root cause:
--   1. On hosted Supabase, the `citext` extension is installed in schema
--      `extensions`. Functions declared with `set search_path = ''` failed at
--      runtime with `type "citext" does not exist` whenever they cast `::citext`.
--   2. `schoolAdminView.js` and `platformAdministrationView.js` expect:
--      - `v2_list_school_members_page` -> `members` (+ `items`), `user_id`, `display_name`
--      - `v2_my_school_invitations`    -> `school_id`, `school_name`
--      - `v2_list_school_invitations`  -> `revoked_at`, `accepted_at`
--      - `v2_list_school_audit`        -> allow `p_school_id is null` for platform admins
--                                         and include `created_at`, `actor_id`, `actor_name`, `actor_email`
--      - `v2_list_platform_admins`     -> `user_id`, `display_name`, `active`
-- =============================================================================

-- 1) Fix citext casts in all 5 invitation RPCs (portable across extensions/public schemas)

create or replace function sparks.v2_my_school_invitations()
returns jsonb
language plpgsql
stable
security definer
set search_path = extensions, pg_temp
as $$
declare
    v_user uuid := sparks.actor_id();
    v_email text;
begin
    if v_user is null then
        raise exception 'Authentication required.' using errcode = '42501';
    end if;
    select email::text into v_email from sparks.profiles where user_id = v_user;
    if v_email is null then return '[]'::jsonb; end if;

    return coalesce((
        select jsonb_agg(jsonb_build_object(
            'id', i.id,
            'school_id', i.school_id,
            'schoolId', i.school_id,
            'school_name', s.name,
            'schoolName', s.name,
            'email', i.email::text,
            'roles', sparks.mask_to_roles(i.role_mask),
            'expires_at', i.expires_at,
            'expiresAt', i.expires_at,
            'created_at', i.created_at,
            'createdAt', i.created_at
        ) order by i.created_at desc)
        from sparks.invitations i
        join sparks.schools s on s.id = i.school_id
        where i.class_id is null
          and lower(i.email::text) = lower(v_email)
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
set search_path = extensions, pg_temp
as $$
declare
    v_user uuid := sparks.actor_id();
    v_email text;
    v_inv sparks.invitations;
begin
    if v_user is null then
        raise exception 'Authentication required.' using errcode = '42501';
    end if;
    select email::text into v_email from sparks.profiles where user_id = v_user;

    select * into v_inv
    from sparks.invitations
    where id = p_invitation_id and class_id is null
      and accepted_at is null and revoked_at is null and expires_at > now()
    for update;

    if not found or v_email is null or lower(v_inv.email::text) <> lower(v_email) then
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

create or replace function sparks.v2_invite_class_student(p_class_id uuid, p_email text)
returns jsonb
language plpgsql
security definer
set search_path = extensions, pg_temp
as $$
declare
    v_actor uuid := sparks.actor_id();
    v_class sparks.classes;
    v_inv sparks.invitations;
    v_existing_user uuid;
    v_norm_email text := lower(trim(coalesce(p_email, '')));
begin
    if v_actor is null or not sparks.is_class_teacher(p_class_id, v_actor) then
        raise exception 'Not authorized to invite students to this class.' using errcode = '42501';
    end if;
    select * into v_class from sparks.classes where id = p_class_id;

    select user_id into v_existing_user
    from sparks.profiles
    where lower(email::text) = v_norm_email
    limit 1;

    if v_existing_user is not null then
        insert into sparks.school_memberships (school_id, user_id, role_mask, active)
        values (v_class.school_id, v_existing_user, 1, true)
        on conflict (school_id, user_id) do update set active = true;
        insert into sparks.class_members (class_id, user_id, role)
        values (p_class_id, v_existing_user, 1)
        on conflict (class_id, user_id) do nothing;
    end if;

    insert into sparks.invitations (school_id, class_id, email, role_mask, invited_by, accepted_at)
    values (v_class.school_id, p_class_id, v_norm_email, 1, v_actor, case when v_existing_user is not null then now() else null end)
    returning * into v_inv;

    return jsonb_build_object(
        'id', v_inv.id,
        'classId', v_inv.class_id,
        'email', v_inv.email::text,
        'enrolled', (v_existing_user is not null),
        'createdAt', v_inv.created_at
    );
end;
$$;

create or replace function sparks.v2_my_class_invitations()
returns jsonb
language plpgsql
stable
security definer
set search_path = extensions, pg_temp
as $$
declare
    v_user uuid := sparks.actor_id();
    v_email text;
begin
    if v_user is null then
        raise exception 'Authentication required.' using errcode = '42501';
    end if;
    select email::text into v_email from sparks.profiles where user_id = v_user;
    if v_email is null then return '[]'::jsonb; end if;

    return coalesce((
        select jsonb_agg(jsonb_build_object(
            'id', i.id,
            'class_id', i.class_id,
            'classId', i.class_id,
            'class_name', c.name,
            'className', c.name,
            'school_id', i.school_id,
            'schoolId', i.school_id,
            'school_name', s.name,
            'schoolName', s.name,
            'email', i.email::text,
            'expires_at', i.expires_at,
            'expiresAt', i.expires_at,
            'created_at', i.created_at,
            'createdAt', i.created_at
        ) order by i.created_at desc)
        from sparks.invitations i
        join sparks.classes c on c.id = i.class_id
        join sparks.schools s on s.id = i.school_id
        where i.class_id is not null
          and lower(i.email::text) = lower(v_email)
          and i.accepted_at is null
          and i.revoked_at is null
          and i.expires_at > now()
    ), '[]'::jsonb);
end;
$$;

create or replace function sparks.v2_accept_class_invitation(p_invitation_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = extensions, pg_temp
as $$
declare
    v_user uuid := sparks.actor_id();
    v_email text;
    v_inv sparks.invitations;
begin
    if v_user is null then
        raise exception 'Authentication required.' using errcode = '42501';
    end if;
    select email::text into v_email from sparks.profiles where user_id = v_user;

    select * into v_inv
    from sparks.invitations
    where id = p_invitation_id and class_id is not null
      and accepted_at is null and revoked_at is null and expires_at > now()
    for update;

    if not found or v_email is null or lower(v_inv.email::text) <> lower(v_email) then
        raise exception 'Class invitation is invalid or expired.' using errcode = '42501';
    end if;

    insert into sparks.school_memberships (school_id, user_id, role_mask, active)
    values (v_inv.school_id, v_user, 1, true)
    on conflict (school_id, user_id) do update set active = true;

    insert into sparks.class_members (class_id, user_id, role)
    values (v_inv.class_id, v_user, 1)
    on conflict (class_id, user_id) do nothing;

    update sparks.invitations set accepted_at = now() where id = v_inv.id;
    return jsonb_build_object('accepted', true, 'classId', v_inv.class_id, 'schoolId', v_inv.school_id);
end;
$$;

-- 2) Align School & Platform admin read RPC shapes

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
set search_path = extensions, pg_temp
as $$
declare
    v_actor uuid := sparks.actor_id();
    v_limit integer := least(greatest(coalesce(p_limit, 25), 1), 200);
    v_offset integer := greatest(coalesce(p_offset, 0), 0);
    v_q text := lower(trim(coalesce(p_search, '')));
    v_total integer;
    v_items jsonb;
begin
    if v_actor is null or not sparks.is_school_admin(p_school_id, v_actor) then
        raise exception 'Only school admins can list school members.' using errcode = '42501';
    end if;

    select count(*)::int into v_total
    from sparks.school_memberships m
    join sparks.profiles p on p.user_id = m.user_id
    where m.school_id = p_school_id
      and (v_q = '' or lower(p.first_name || ' ' || p.last_name || ' ' || p.email::text) like '%' || v_q || '%');

    select coalesce(jsonb_agg(item), '[]'::jsonb) into v_items
    from (
        select jsonb_build_object(
            'user_id', p.user_id,
            'userId', p.user_id,
            'email', p.email::text,
            'display_name', nullif(trim(coalesce(p.first_name, '') || ' ' || coalesce(p.last_name, '')), ''),
            'firstName', p.first_name,
            'lastName', p.last_name,
            'grade', coalesce(p.grade_level::text, ''),
            'section', coalesce(p.section_letter::text, ''),
            'active', m.active,
            'roles', sparks.mask_to_roles(m.role_mask),
            'created_at', m.created_at,
            'createdAt', m.created_at
        ) as item
        from sparks.school_memberships m
        join sparks.profiles p on p.user_id = m.user_id
        where m.school_id = p_school_id
          and (v_q = '' or lower(p.first_name || ' ' || p.last_name || ' ' || p.email::text) like '%' || v_q || '%')
        order by p.last_name, p.first_name, p.email
        limit v_limit offset v_offset
    ) t;

    return jsonb_build_object(
        'members', v_items,
        'items', v_items,
        'total', v_total,
        'limit', v_limit,
        'offset', v_offset
    );
end;
$$;

create or replace function sparks.v2_list_school_invitations(p_school_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = extensions, pg_temp
as $$
declare
    v_actor uuid := sparks.actor_id();
begin
    if v_actor is null or not sparks.is_school_admin(p_school_id, v_actor) then
        raise exception 'Only school admins can list invitations.' using errcode = '42501';
    end if;

    return coalesce((
        select jsonb_agg(jsonb_build_object(
            'id', i.id,
            'school_id', i.school_id,
            'schoolId', i.school_id,
            'email', i.email::text,
            'roles', sparks.mask_to_roles(i.role_mask),
            'expires_at', i.expires_at,
            'expiresAt', i.expires_at,
            'accepted_at', i.accepted_at,
            'acceptedAt', i.accepted_at,
            'revoked_at', i.revoked_at,
            'revokedAt', i.revoked_at,
            'created_at', i.created_at,
            'createdAt', i.created_at
        ) order by i.created_at desc)
        from sparks.invitations i
        where i.school_id = p_school_id and i.class_id is null
    ), '[]'::jsonb);
end;
$$;

create or replace function sparks.v2_list_school_audit(p_school_id uuid default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = extensions, pg_temp
as $$
declare
    v_actor uuid := sparks.actor_id();
begin
    if v_actor is null then
        raise exception 'Authentication required.' using errcode = '42501';
    end if;
    if p_school_id is null then
        if not sparks.is_platform_admin(v_actor) then
            raise exception 'Only platform admins can view platform audit logs.' using errcode = '42501';
        end if;
    elsif not sparks.is_school_admin(p_school_id, v_actor) then
        raise exception 'Only school admins can view audit logs.' using errcode = '42501';
    end if;

    return coalesce((
        select jsonb_agg(jsonb_build_object(
            'id', a.id,
            'school_id', a.school_id,
            'schoolId', a.school_id,
            'actor_id', a.actor_id,
            'actorId', a.actor_id,
            'actor_name', nullif(trim(coalesce(p.first_name, '') || ' ' || coalesce(p.last_name, '')), ''),
            'actor_email', p.email::text,
            'action', a.action,
            'details', a.details,
            'target_email', a.details->>'adminEmail',
            'target_name', coalesce(a.details->>'name', a.details->>'email', a.details->>'userId'),
            'created_at', a.created_at,
            'createdAt', a.created_at
        ) order by a.created_at desc)
        from (
            select * from sparks.audit_logs
            where kind = 1
              and (p_school_id is null or school_id = p_school_id)
            order by created_at desc
            limit 200
        ) a
        left join sparks.profiles p on p.user_id = a.actor_id
    ), '[]'::jsonb);
end;
$$;

create or replace function sparks.v2_list_platform_admins()
returns jsonb
language plpgsql
stable
security definer
set search_path = extensions, pg_temp
as $$
declare
    v_actor uuid := sparks.actor_id();
begin
    if v_actor is null or not sparks.is_platform_admin(v_actor) then
        raise exception 'Only platform admins can list platform admins.' using errcode = '42501';
    end if;

    return coalesce((
        select jsonb_agg(jsonb_build_object(
            'user_id', p.user_id,
            'userId', p.user_id,
            'email', p.email::text,
            'display_name', nullif(trim(coalesce(p.first_name, '') || ' ' || coalesce(p.last_name, '')), ''),
            'firstName', p.first_name,
            'lastName', p.last_name,
            'active', true
        ) order by p.email)
        from sparks.profiles p
        where p.role = 3
    ), '[]'::jsonb);
end;
$$;
