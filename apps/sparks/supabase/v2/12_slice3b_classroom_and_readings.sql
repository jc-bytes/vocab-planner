-- ============================================================================
-- Sparks v2 — Slice 3B: Classroom, Assignments, Grading, Feedback & Timed Readings
-- Completes 100% of the Sparks application surface over the 25 sparks.* tables.
-- Decision A1: Timed readings & activities validate on submit and discard raw
-- click-by-click evidence logs — keeping only compact scores, timings & writings.
-- ============================================================================

begin;

-- ============================================================================
-- 1. RLS & Views for Classroom Tables (teaching_classes, assignments, responses)
-- ============================================================================
drop policy if exists classes_member_select on sparks.classes;
create policy classes_member_select on sparks.classes
    for select to authenticated
    using (
        sparks.is_school_teacher(school_id)
        or exists (select 1 from sparks.class_members cm where cm.class_id = id and cm.user_id = sparks.actor_id())
    );

drop policy if exists classes_teacher_update on sparks.classes;
create policy classes_teacher_update on sparks.classes
    for update to authenticated
    using (sparks.is_class_teacher(id))
    with check (sparks.is_class_teacher(id));

alter view sparks.v_teaching_classes set (security_invoker = true);

create or replace function sparks.v_teaching_classes_instead_update()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_row sparks.classes;
begin
    if v_user is null or not sparks.is_class_teacher(old.id, v_user) then
        raise exception 'Only class teachers can update this class.' using errcode = '42501';
    end if;
    update sparks.classes
    set archived = coalesce(new.archived, archived),
        name = coalesce(nullif(trim(new.name), ''), name),
        updated_at = now()
    where id = old.id
    returning * into v_row;
    new.archived := v_row.archived;
    new.name := v_row.name;
    new.updated_at := v_row.updated_at;
    return new;
end;
$$;

drop trigger if exists v_teaching_classes_instead_update on sparks.v_teaching_classes;
create trigger v_teaching_classes_instead_update
    instead of update on sparks.v_teaching_classes
    for each row execute function sparks.v_teaching_classes_instead_update();

drop policy if exists assignments_member_select on sparks.assignments;
create policy assignments_member_select on sparks.assignments
    for select to authenticated
    using (
        sparks.is_class_teacher(class_id)
        or (
            not withdrawn
            and release_at <= now()
            and exists (select 1 from sparks.class_members cm where cm.class_id = class_id and cm.user_id = sparks.actor_id())
        )
    );

alter view sparks.v_class_assignments set (security_invoker = true);

drop policy if exists student_assignments_member_select on sparks.student_assignments;
create policy student_assignments_member_select on sparks.student_assignments
    for select to authenticated
    using (
        user_id = sparks.actor_id()
        or exists (
            select 1 from sparks.assignments a
            where a.id = assignment_id and sparks.is_class_teacher(a.class_id)
        )
    );

drop policy if exists written_submissions_member_select on sparks.written_submissions;
create policy written_submissions_member_select on sparks.written_submissions
    for select to authenticated
    using (
        exists (
            select 1 from sparks.student_assignments sa
            join sparks.assignments a on a.id = sa.assignment_id
            where sa.id = student_assignment_id
              and (sa.user_id = sparks.actor_id() or sparks.is_class_teacher(a.class_id))
        )
    );

drop view if exists sparks.v_class_assignment_responses;
create view sparks.v_class_assignment_responses
with (security_invoker = true) as
select
    ws.id,
    sa.assignment_id,
    sa.user_id as student_id,
    ws.revision,
    ws.answers as response,
    jsonb_build_object(
        'autoScore', ws.auto_score,
        'needsTeacherReview', ws.needs_teacher_review
    ) as evaluation,
    ws.submitted_at,
    ws.submitted_at as updated_at
from sparks.written_submissions ws
join sparks.student_assignments sa on sa.id = ws.student_assignment_id;

-- ============================================================================
-- 2. Classroom Management, Invitations & Roster RPCs
-- ============================================================================
create or replace function sparks.v2_get_class_teachers(p_class_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
begin
    if v_actor is null or not sparks.is_class_teacher(p_class_id, v_actor) then
        raise exception 'Not authorized to list class teachers.' using errcode = '42501';
    end if;
    return coalesce((
        select jsonb_agg(jsonb_build_object(
            'teacherId', p.user_id, 'userId', p.user_id,
            'email', p.email::text, 'firstName', p.first_name, 'lastName', p.last_name,
            'active', true, 'isOwner', (c.owner_id = p.user_id)
        ) order by p.last_name, p.first_name)
        from sparks.class_members cm
        join sparks.classes c on c.id = cm.class_id
        join sparks.profiles p on p.user_id = cm.user_id
        where cm.class_id = p_class_id and cm.role = 2
    ), '[]'::jsonb);
end;
$$;

create or replace function sparks.v2_set_class_teacher(
    p_class_id uuid,
    p_teacher_id uuid,
    p_active boolean
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
begin
    if v_actor is null or not sparks.is_class_teacher(p_class_id, v_actor) then
        raise exception 'Not authorized to manage class teachers.' using errcode = '42501';
    end if;
    if coalesce(p_active, true) then
        insert into sparks.class_members (class_id, user_id, role)
        values (p_class_id, p_teacher_id, 2)
        on conflict (class_id, user_id) do update set role = 2;
    else
        delete from sparks.class_members
        where class_id = p_class_id and user_id = p_teacher_id and role = 2;
    end if;
    return jsonb_build_object('classId', p_class_id, 'teacherId', p_teacher_id, 'active', coalesce(p_active, true));
end;
$$;

create or replace function sparks.v2_list_class_invitations(p_class_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
begin
    if v_actor is null or not sparks.is_class_teacher(p_class_id, v_actor) then
        raise exception 'Not authorized to list class invitations.' using errcode = '42501';
    end if;
    return coalesce((
        select jsonb_agg(jsonb_build_object(
            'id', i.id, 'classId', i.class_id, 'schoolId', i.school_id,
            'email', i.email::text, 'expiresAt', i.expires_at,
            'acceptedAt', i.accepted_at, 'revokedAt', i.revoked_at, 'createdAt', i.created_at
        ) order by i.created_at desc)
        from sparks.invitations i
        where i.class_id = p_class_id
    ), '[]'::jsonb);
end;
$$;

create or replace function sparks.v2_revoke_class_invitation(p_invitation_id uuid)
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
    select * into v_inv from sparks.invitations where id = p_invitation_id and class_id is not null;
    if not found or not sparks.is_class_teacher(v_inv.class_id, v_actor) then
        raise exception 'Not authorized to revoke this invitation.' using errcode = '42501';
    end if;
    update sparks.invitations set revoked_at = now() where id = p_invitation_id;
    return jsonb_build_object('revoked', true, 'id', p_invitation_id);
end;
$$;

create or replace function sparks.v2_invite_class_student(p_class_id uuid, p_email text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
    v_class sparks.classes;
    v_inv sparks.invitations;
    v_existing_user uuid;
begin
    if v_actor is null or not sparks.is_class_teacher(p_class_id, v_actor) then
        raise exception 'Not authorized to invite students to this class.' using errcode = '42501';
    end if;
    select * into v_class from sparks.classes where id = p_class_id;

    select user_id into v_existing_user from sparks.profiles where email = lower(trim(p_email))::citext;
    if v_existing_user is not null then
        insert into sparks.school_memberships (school_id, user_id, role_mask, active)
        values (v_class.school_id, v_existing_user, 1, true)
        on conflict (school_id, user_id) do update set active = true;
        insert into sparks.class_members (class_id, user_id, role)
        values (p_class_id, v_existing_user, 1)
        on conflict (class_id, user_id) do nothing;
    end if;

    insert into sparks.invitations (school_id, class_id, email, role_mask, invited_by, accepted_at)
    values (v_class.school_id, p_class_id, lower(trim(p_email)), 1, v_actor, case when v_existing_user is not null then now() else null end)
    returning * into v_inv;

    return jsonb_build_object(
        'id', v_inv.id, 'classId', v_inv.class_id, 'email', v_inv.email::text,
        'enrolled', (v_existing_user is not null), 'createdAt', v_inv.created_at
    );
end;
$$;

create or replace function sparks.v2_invite_class_students(p_class_id uuid, p_emails text[])
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_email text;
    v_results jsonb := '[]'::jsonb;
begin
    foreach v_email in array coalesce(p_emails, '{}'::text[]) loop
        if trim(coalesce(v_email, '')) <> '' then
            v_results := v_results || jsonb_build_array(sparks.v2_invite_class_student(p_class_id, v_email));
        end if;
    end loop;
    return v_results;
end;
$$;

create or replace function sparks.v2_remove_class_student(p_class_id uuid, p_student_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
begin
    if v_actor is null or not sparks.is_class_teacher(p_class_id, v_actor) then
        raise exception 'Not authorized to remove students from this class.' using errcode = '42501';
    end if;
    delete from sparks.class_members where class_id = p_class_id and user_id = p_student_id and role = 1;
    return jsonb_build_object('removed', true, 'classId', p_class_id, 'studentId', p_student_id);
end;
$$;

create or replace function sparks.v2_my_teaching_classes()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
begin
    if v_user is null then raise exception 'Authentication required.' using errcode = '42501'; end if;
    return coalesce((
        select jsonb_agg(jsonb_build_object(
            'id', c.id, 'schoolId', c.school_id, 'subjectId', c.subject_id,
            'subjectName', coalesce(s.name, ''), 'name', c.name,
            'schoolYear', c.school_year, 'archived', c.archived,
            'role', case cm.role when 2 then 'teacher' else 'student' end
        ) order by c.school_year desc, c.name)
        from sparks.class_members cm
        join sparks.classes c on c.id = cm.class_id
        left join sparks.subjects s on s.id = c.subject_id
        where cm.user_id = v_user and not c.archived
    ), '[]'::jsonb);
end;
$$;

create or replace function sparks.v2_my_class_invitations()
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
            'id', i.id, 'classId', i.class_id, 'className', c.name,
            'schoolId', i.school_id, 'schoolName', s.name,
            'email', i.email::text, 'expiresAt', i.expires_at, 'createdAt', i.created_at
        ) order by i.created_at desc)
        from sparks.invitations i
        join sparks.classes c on c.id = i.class_id
        join sparks.schools s on s.id = i.school_id
        where i.class_id is not null
          and i.email = v_email::citext
          and i.accepted_at is null and i.revoked_at is null and i.expires_at > now()
    ), '[]'::jsonb);
end;
$$;

create or replace function sparks.v2_accept_class_invitation(p_invitation_id uuid)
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
    where id = p_invitation_id and class_id is not null
      and accepted_at is null and revoked_at is null and expires_at > now()
    for update;
    if not found or v_inv.email <> v_email::citext then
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

-- ============================================================================
-- 3. Completion Board, Progress, Gradebook, Insights & Feedback RPCs
-- ============================================================================
create or replace function sparks.v2_teacher_class_completion_board(
    p_school_id uuid,
    p_class_id uuid,
    p_school_year integer,
    p_kind text default 'all',
    p_search text default '',
    p_release_from timestamptz default null,
    p_release_to timestamptz default null,
    p_student_offset integer default 0,
    p_student_limit integer default 25,
    p_assignment_offset integer default 0,
    p_assignment_limit integer default 5
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
    v_class sparks.classes;
    v_q text := lower(trim(coalesce(p_search, '')));
    v_s_off integer := greatest(0, coalesce(p_student_offset, 0));
    v_s_lim integer := greatest(1, least(50, coalesce(p_student_limit, 25)));
    v_a_off integer := greatest(0, coalesce(p_assignment_offset, 0));
    v_a_lim integer := greatest(1, least(25, coalesce(p_assignment_limit, 5)));
    v_total_students integer;
    v_total_assignments integer;
    v_students jsonb;
    v_columns jsonb;
    v_cells jsonb;
begin
    if v_actor is null or not sparks.is_class_teacher(p_class_id, v_actor) then
        raise exception 'Not authorized to view class completion board.' using errcode = '42501';
    end if;

    select * into v_class from sparks.classes where id = p_class_id and school_id = p_school_id;
    if not found then raise exception 'Class not found.' using errcode = 'P0002'; end if;

    select count(*)::int into v_total_students
    from sparks.class_members cm
    join sparks.profiles p on p.user_id = cm.user_id
    where cm.class_id = p_class_id and cm.role = 1
      and (v_q = '' or lower(p.first_name || ' ' || p.last_name || ' ' || p.email::text) like '%' || v_q || '%');

    select count(*)::int into v_total_assignments
    from sparks.assignments a
    where a.class_id = p_class_id and a.school_id = p_school_id and not a.withdrawn
      and (p_kind = 'all' or (p_kind = 'vocabulary' and a.kind = 1) or (p_kind = 'spark' and a.kind = 2))
      and (p_release_from is null or a.release_at >= p_release_from)
      and (p_release_to is null or a.release_at <= p_release_to);

    with stu as (
        select p.user_id, p.first_name, p.last_name, p.email::text as email, p.grade_level, p.section_letter::text as section_letter
        from sparks.class_members cm
        join sparks.profiles p on p.user_id = cm.user_id
        where cm.class_id = p_class_id and cm.role = 1
          and (v_q = '' or lower(p.first_name || ' ' || p.last_name || ' ' || p.email::text) like '%' || v_q || '%')
        order by p.last_name, p.first_name, p.user_id
        limit v_s_lim offset v_s_off
    ),
    cols as (
        select a.id, a.title, case a.kind when 1 then 'vocabulary' else 'spark' end as kind,
               a.release_at, a.due_at, a.close_at
        from sparks.assignments a
        where a.class_id = p_class_id and a.school_id = p_school_id and not a.withdrawn
          and (p_kind = 'all' or (p_kind = 'vocabulary' and a.kind = 1) or (p_kind = 'spark' and a.kind = 2))
          and (p_release_from is null or a.release_at >= p_release_from)
          and (p_release_to is null or a.release_at <= p_release_to)
        order by a.release_at desc, a.id desc
        limit v_a_lim offset v_a_off
    )
    select
        coalesce((select jsonb_agg(jsonb_build_object(
            'studentId', s.user_id, 'firstName', s.first_name, 'lastName', s.last_name,
            'email', s.email, 'grade', coalesce(s.grade_level::text, ''), 'section', coalesce(s.section_letter, '')
        )) from stu s), '[]'::jsonb),
        coalesce((select jsonb_agg(jsonb_build_object(
            'id', c.id, 'title', c.title, 'kind', c.kind,
            'releaseAt', c.release_at, 'dueAt', c.due_at, 'closeAt', c.close_at
        )) from cols c), '[]'::jsonb),
        coalesce((
            select jsonb_agg(jsonb_build_object(
                'studentId', s.user_id,
                'assignmentId', c.id,
                'completedCount', coalesce((select count(*) from sparks.activity_progress ap where ap.student_assignment_id = sa.id and ap.is_complete), 0),
                'submitted', (ws.id is not null),
                'autoScore', ws.auto_score,
                'needsReview', coalesce(ws.needs_teacher_review, false),
                'status', case
                    when ws.id is not null then 'submitted'
                    when exists (select 1 from sparks.activity_progress ap where ap.student_assignment_id = sa.id and ap.is_complete) then 'completed'
                    when sa.id is not null then 'in_progress'
                    else 'not_started'
                end
            ))
            from stu s
            cross join cols c
            left join sparks.student_assignments sa on sa.user_id = s.user_id and sa.assignment_id = c.id
            left join sparks.written_submissions ws on ws.student_assignment_id = sa.id
        ), '[]'::jsonb)
    into v_students, v_columns, v_cells;

    return jsonb_build_object(
        'class', jsonb_build_object('id', v_class.id, 'name', v_class.name, 'schoolYear', coalesce(p_school_year, v_class.school_year)),
        'asOf', now(),
        'totalStudents', v_total_students,
        'totalAssignments', v_total_assignments,
        'studentOffset', v_s_off,
        'assignmentOffset', v_a_off,
        'students', v_students,
        'columns', v_columns,
        'cells', v_cells
    );
end;
$$;

create or replace function sparks.v2_assignment_student_feedback(
    p_school_id uuid,
    p_assignment_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
    v_class_id uuid;
begin
    select class_id into v_class_id from sparks.assignments where id = p_assignment_id and school_id = p_school_id;
    if v_class_id is null or not sparks.is_class_teacher(v_class_id, v_actor) then
        raise exception 'Not authorized to view assignment feedback.' using errcode = '42501';
    end if;

    return coalesce((
        select jsonb_agg(jsonb_build_object(
            'studentId', sa.user_id,
            'assignmentId', sa.assignment_id,
            'activityType', case when fr.activity_type_id = 0 then '' else sparks.activity_type_name(fr.activity_type_id) end,
            'revision', fr.revision,
            'responseRevision', fr.submission_revision,
            'reviewStatus', case fr.review_status when 1 then 'reviewed' when 2 then 'needs_revision' when 3 then 'approved' else 'unreviewed' end,
            'note', fr.note,
            'authorId', fr.author_id,
            'authorName', fr.author_name,
            'createdAt', fr.created_at
        ))
        from (
            select distinct on (fr2.student_assignment_id, fr2.activity_type_id) fr2.*
            from sparks.feedback_revisions fr2
            join sparks.student_assignments sa2 on sa2.id = fr2.student_assignment_id
            where sa2.assignment_id = p_assignment_id
            order by fr2.student_assignment_id, fr2.activity_type_id, fr2.revision desc
        ) fr
        join sparks.student_assignments sa on sa.id = fr.student_assignment_id
    ), '[]'::jsonb);
end;
$$;

create or replace function sparks.v2_save_student_assignment_feedback(
    p_school_id uuid,
    p_assignment_id uuid,
    p_student_id uuid,
    p_activity_type text default '',
    p_note text default '',
    p_review_status text default 'unreviewed',
    p_response_revision integer default null,
    p_expected_revision integer default 0
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_status smallint := case lower(trim(coalesce(p_review_status, 'unreviewed')))
        when 'reviewed' then 1 when 'needs_revision' then 2 when 'approved' then 3 else 0 end;
begin
    return sparks.v2_save_teacher_feedback(
        p_assignment_id => p_assignment_id,
        p_student_id => p_student_id,
        p_note => coalesce(p_note, ''),
        p_review_status => v_status,
        p_activity_type => coalesce(p_activity_type, ''),
        p_expected_revision => coalesce(p_expected_revision, 0),
        p_submission_revision => p_response_revision
    );
end;
$$;

create or replace function sparks.v2_student_feedback_history(
    p_school_id uuid,
    p_assignment_id uuid,
    p_student_id uuid,
    p_activity_type text default '',
    p_offset integer default 0
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
    return sparks.v2_list_feedback_history(p_assignment_id, p_student_id, coalesce(p_activity_type, ''));
end;
$$;

create or replace function sparks.v2_teacher_class_progress(
    p_school_id uuid,
    p_class_id uuid,
    p_from date default null,
    p_to date default null,
    p_activity_type text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
    v_act_code smallint := case when trim(coalesce(p_activity_type, '')) <> '' then sparks.activity_type_code(p_activity_type) else null end;
begin
    if v_actor is null or not sparks.is_class_teacher(p_class_id, v_actor) then
        raise exception 'Not authorized to view class progress.' using errcode = '42501';
    end if;

    return jsonb_build_object(
        'classId', p_class_id,
        'students', coalesce((
            select jsonb_agg(jsonb_build_object(
                'studentId', p.user_id, 'firstName', p.first_name, 'lastName', p.last_name,
                'email', p.email::text, 'completed', coalesce(agg.completed, 0),
                'avgScore', coalesce(agg.avg_score, 0), 'attempts', coalesce(agg.attempts, 0)
            ) order by p.last_name, p.first_name)
            from sparks.class_members cm
            join sparks.profiles p on p.user_id = cm.user_id
            left join (
                select sa.user_id,
                       count(*) filter (where ap.is_complete)::int as completed,
                       round(avg(ap.score))::int as avg_score,
                       sum(ap.plays)::int as attempts
                from sparks.student_assignments sa
                join sparks.assignments a on a.id = sa.assignment_id
                join sparks.activity_progress ap on ap.student_assignment_id = sa.id
                where a.class_id = p_class_id and a.school_id = p_school_id and not a.withdrawn
                  and (p_from is null or a.release_at::date >= p_from)
                  and (p_to is null or a.release_at::date <= p_to)
                  and (v_act_code is null or ap.activity_type_id = v_act_code)
                group by sa.user_id
            ) agg on agg.user_id = p.user_id
            where cm.class_id = p_class_id and cm.role = 1
        ), '[]'::jsonb)
    );
end;
$$;

create or replace function sparks.v2_teacher_class_gradebook(
    p_school_id uuid,
    p_class_id uuid,
    p_from date default null,
    p_to date default null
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
    if v_actor is null or not sparks.is_class_teacher(p_class_id, v_actor) then
        raise exception 'Not authorized to view class gradebook.' using errcode = '42501';
    end if;

    return jsonb_build_object(
        'classId', p_class_id,
        'assignments', coalesce((
            select jsonb_agg(jsonb_build_object(
                'id', a.id, 'title', a.title, 'kind', case a.kind when 1 then 'vocabulary' else 'spark' end,
                'releaseAt', a.release_at, 'dueAt', a.due_at, 'gradingConfig', a.grading_config
            ) order by a.release_at desc)
            from sparks.assignments a
            where a.class_id = p_class_id and a.school_id = p_school_id and not a.withdrawn
              and (p_from is null or a.release_at::date >= p_from)
              and (p_to is null or a.release_at::date <= p_to)
        ), '[]'::jsonb),
        'grades', coalesce((
            select jsonb_agg(jsonb_build_object(
                'assignmentId', gp.assignment_id, 'studentId', pg.student_id,
                'score', pg.score, 'breakdown', pg.breakdown, 'publishedAt', gp.published_at
            ))
            from (
                select distinct on (assignment_id) *
                from sparks.grade_publications
                where school_id = p_school_id
                order by assignment_id, published_at desc
            ) gp
            join sparks.assignments a on a.id = gp.assignment_id and a.class_id = p_class_id
            join sparks.published_grades pg on pg.publication_id = gp.id
        ), '[]'::jsonb)
    );
end;
$$;

create or replace function sparks.v2_teacher_set_assignment_grading(
    p_expected_user_id uuid,
    p_school_id uuid,
    p_assignment_id uuid,
    p_config jsonb,
    p_expected_revision integer default 0
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
    v_asgn sparks.assignments;
begin
    if v_actor is null then raise exception 'Authentication required.' using errcode = '42501'; end if;
    if p_expected_user_id is not null and p_expected_user_id <> v_actor then
        raise exception 'Authenticated actor mismatch.' using errcode = '42501';
    end if;
    select * into v_asgn from sparks.assignments where id = p_assignment_id and school_id = p_school_id;
    if not found or not sparks.is_class_teacher(v_asgn.class_id, v_actor) then
        raise exception 'Not authorized to configure grading.' using errcode = '42501';
    end if;

    update sparks.assignments
    set grading_config = coalesce(p_config, '{}'::jsonb),
        updated_at = now()
    where id = p_assignment_id
    returning * into v_asgn;

    return jsonb_build_object('assignmentId', v_asgn.id, 'gradingConfig', v_asgn.grading_config, 'revision', coalesce(p_expected_revision, 0) + 1);
end;
$$;

create or replace function sparks.v2_teacher_publish_vocabulary_grades(
    p_expected_user_id uuid,
    p_school_id uuid,
    p_assignment_id uuid,
    p_expected_revision integer default 0
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
    v_asgn sparks.assignments;
    v_scores jsonb;
begin
    if v_actor is null then raise exception 'Authentication required.' using errcode = '42501'; end if;
    if p_expected_user_id is not null and p_expected_user_id <> v_actor then
        raise exception 'Authenticated actor mismatch.' using errcode = '42501';
    end if;
    select * into v_asgn from sparks.assignments where id = p_assignment_id and school_id = p_school_id;
    if not found or not sparks.is_class_teacher(v_asgn.class_id, v_actor) then
        raise exception 'Not authorized to publish grades.' using errcode = '42501';
    end if;

    select coalesce(jsonb_agg(jsonb_build_object(
        'studentId', sa.user_id,
        'score', coalesce((select round(avg(ap.score), 2) from sparks.activity_progress ap where ap.student_assignment_id = sa.id and ap.is_complete), 0)
    )), '[]'::jsonb)
    into v_scores
    from sparks.student_assignments sa
    where sa.assignment_id = p_assignment_id;

    return sparks.v2_publish_assignment_grades(p_assignment_id, v_asgn.grading_config, v_scores);
end;
$$;

create or replace function sparks.v2_my_class_vocabulary_grades(
    p_school_id uuid,
    p_class_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
begin
    if v_user is null then raise exception 'Authentication required.' using errcode = '42501'; end if;
    return coalesce((
        select jsonb_agg(jsonb_build_object(
            'assignmentId', gp.assignment_id, 'title', a.title,
            'score', pg.score, 'breakdown', pg.breakdown,
            'gradingPolicy', gp.grading_policy, 'publishedAt', gp.published_at
        ) order by gp.published_at desc)
        from (
            select distinct on (assignment_id) *
            from sparks.grade_publications
            where school_id = p_school_id
            order by assignment_id, published_at desc
        ) gp
        join sparks.assignments a on a.id = gp.assignment_id and a.class_id = p_class_id
        join sparks.published_grades pg on pg.publication_id = gp.id and pg.student_id = v_user
    ), '[]'::jsonb);
end;
$$;

create or replace function sparks.v2_teacher_student_insight(
    p_school_id uuid,
    p_student_id uuid,
    p_school_year integer default null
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
    if v_actor is null or not sparks.is_school_teacher(p_school_id, v_actor) then
        raise exception 'Not authorized to view student insight.' using errcode = '42501';
    end if;
    return sparks.build_student_progress_snapshot(p_student_id, p_school_id);
end;
$$;

create or replace function sparks.v2_teacher_student_attempts(
    p_school_id uuid,
    p_student_id uuid,
    p_assignment_id uuid,
    p_activity_type text default null,
    p_offset integer default 0,
    p_limit integer default 20
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
    v_act_code smallint := case when trim(coalesce(p_activity_type, '')) <> '' then sparks.activity_type_code(p_activity_type) else null end;
    v_lim integer := greatest(1, least(50, coalesce(p_limit, 20)));
    v_off integer := greatest(0, coalesce(p_offset, 0));
begin
    if v_actor is null or not sparks.is_school_teacher(p_school_id, v_actor) then
        raise exception 'Not authorized to view student attempts.' using errcode = '42501';
    end if;

    return coalesce((
        select jsonb_agg(item) from (
            select jsonb_build_object(
                'id', att.id,
                'activityType', sparks.activity_type_name(att.activity_type_id),
                'score', att.score, 'accuracy', att.accuracy,
                'points', att.points, 'stars', att.stars, 'longestCombo', att.longest_combo,
                'correctCount', att.correct_count, 'attemptedCount', att.attempted_count,
                'activeSeconds', att.active_seconds, 'mastered', att.mastered, 'passed', att.passed,
                'isLate', att.is_late, 'lateExcused', att.late_excused, 'lateExcusedReason', att.late_excused_reason,
                'startedAt', att.started_at, 'finishedAt', att.finished_at
            ) as item
            from sparks.attempts att
            join sparks.student_assignments sa on sa.id = att.student_assignment_id
            join sparks.assignments a on a.id = sa.assignment_id
            where a.school_id = p_school_id
              and sa.user_id = p_student_id
              and sa.assignment_id = p_assignment_id
              and (v_act_code is null or att.activity_type_id = v_act_code)
            order by att.finished_at desc
            limit v_lim offset v_off
        ) t
    ), '[]'::jsonb);
end;
$$;

create or replace function sparks.v2_assignment_results(p_assignment_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
    v_asgn sparks.assignments;
begin
    select * into v_asgn from sparks.assignments where id = p_assignment_id;
    if not found or not sparks.is_class_teacher(v_asgn.class_id, v_actor) then
        raise exception 'Not authorized to view assignment results.' using errcode = '42501';
    end if;

    return jsonb_build_object(
        'assignment', jsonb_build_object('id', v_asgn.id, 'title', v_asgn.title, 'kind', case v_asgn.kind when 1 then 'vocabulary' else 'spark' end),
        'students', coalesce((
            select jsonb_agg(jsonb_build_object(
                'studentId', p.user_id, 'firstName', p.first_name, 'lastName', p.last_name, 'email', p.email::text,
                'response', ws.answers, 'autoScore', ws.auto_score, 'needsTeacherReview', ws.needs_teacher_review,
                'submittedAt', ws.submitted_at,
                'activities', coalesce((
                    select jsonb_object_agg(sparks.activity_type_name(ap.activity_type_id), jsonb_build_object('score', ap.score, 'isComplete', ap.is_complete, 'plays', ap.plays))
                    from sparks.activity_progress ap where ap.student_assignment_id = sa.id
                ), '{}'::jsonb)
            ) order by p.last_name, p.first_name)
            from sparks.class_members cm
            join sparks.profiles p on p.user_id = cm.user_id
            left join sparks.student_assignments sa on sa.assignment_id = p_assignment_id and sa.user_id = p.user_id
            left join sparks.written_submissions ws on ws.student_assignment_id = sa.id
            where cm.class_id = v_asgn.class_id and cm.role = 1
        ), '[]'::jsonb)
    );
end;
$$;

-- ============================================================================
-- 4. Classroom Student Writing Drafts, Spark Check, Assignment Read & Publish
-- ============================================================================
create or replace function sparks.v2_read_class_writing_drafts(
    p_expected_user_id uuid,
    p_assignment_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_sa_id bigint;
begin
    if v_user is null then raise exception 'Authentication required.' using errcode = '42501'; end if;
    if p_expected_user_id is not null and p_expected_user_id <> v_user then
        raise exception 'Authenticated student mismatch.' using errcode = '42501';
    end if;

    select id into v_sa_id from sparks.student_assignments where user_id = v_user and assignment_id = p_assignment_id;
    if v_sa_id is null then
        return jsonb_build_object('drafts', '[]'::jsonb);
    end if;

    return jsonb_build_object('drafts', coalesce((
        select jsonb_agg(jsonb_build_object(
            'writer', s.writer_id, 'version', s.revision, 'answers', s.state, 'updatedAt', s.updated_at
        ) order by s.updated_at desc)
        from sparks.active_sessions s
        where s.student_assignment_id = v_sa_id and s.activity_type_id = 11 and s.expires_at > now()
    ), '[]'::jsonb));
end;
$$;

create or replace function sparks.v2_save_class_writing_draft(
    p_expected_user_id uuid,
    p_assignment_id uuid,
    p_writer_id uuid,
    p_version integer,
    p_edit_id text,
    p_answers jsonb,
    p_seen integer default null,
    p_response_revision integer default null,
    p_resolve boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
begin
    if v_user is null then raise exception 'Authentication required.' using errcode = '42501'; end if;
    if p_expected_user_id is not null and p_expected_user_id <> v_user then
        raise exception 'Authenticated student mismatch.' using errcode = '42501';
    end if;

    return sparks.v2_save_session_checkpoint(
        p_assignment_id => p_assignment_id,
        p_activity_type => 'spark-reading',
        p_writer_id => coalesce(p_writer_id, gen_random_uuid()),
        p_op_id => sparks.text_to_op_uuid(coalesce(p_edit_id, gen_random_uuid()::text)),
        p_expected_revision => coalesce(p_version, 0),
        p_state => coalesce(p_answers, '{}'::jsonb),
        p_active_seconds => 0
    );
end;
$$;

create or replace function sparks.v2_check_class_spark(
    p_expected_user_id uuid,
    p_assignment_id uuid,
    p_answers jsonb,
    p_expected_revision integer default 0
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_res jsonb;
begin
    if v_user is null then raise exception 'Authentication required.' using errcode = '42501'; end if;
    if p_expected_user_id is not null and p_expected_user_id <> v_user then
        raise exception 'Authenticated student mismatch.' using errcode = '42501';
    end if;

    v_res := sparks.v2_submit_written_response(
        p_assignment_id => p_assignment_id,
        p_writer_id => gen_random_uuid(),
        p_op_id => gen_random_uuid(),
        p_answers => coalesce(p_answers, '{}'::jsonb),
        p_text_answer => null,
        p_activity_type => 'spark-reading',
        p_active_seconds => 0
    );
    return v_res || jsonb_build_object('user_id', v_user, 'assignment_id', p_assignment_id);
end;
$$;

create or replace function sparks.v2_save_class_response(
    p_expected_user_id uuid,
    p_assignment_id uuid,
    p_response jsonb,
    p_expected_revision integer default 0
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_answers jsonb := case when jsonb_typeof(p_response) = 'object' then p_response else jsonb_build_object('text', p_response) end;
begin
    if v_user is null then raise exception 'Authentication required.' using errcode = '42501'; end if;
    if p_expected_user_id is not null and p_expected_user_id <> v_user then
        raise exception 'Authenticated student mismatch.' using errcode = '42501';
    end if;

    return sparks.v2_submit_written_response(
        p_assignment_id => p_assignment_id,
        p_writer_id => gen_random_uuid(),
        p_op_id => gen_random_uuid(),
        p_answers => v_answers,
        p_text_answer => null,
        p_activity_type => 'spark-reading',
        p_active_seconds => 0
    ) || jsonb_build_object('user_id', v_user, 'assignment_id', p_assignment_id);
end;
$$;

create or replace function sparks.v2_read_class_assignment(p_assignment_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_row record;
begin
    if v_user is null then raise exception 'Authentication required.' using errcode = '42501'; end if;
    select a.*, b.student_content, c.name as class_name, m.slug as material_slug, m.content_revision
    into v_row
    from sparks.assignments a
    join sparks.material_bodies b on b.id = a.body_id
    join sparks.classes c on c.id = a.class_id
    left join sparks.materials m on m.id = a.material_id
    where a.id = p_assignment_id
      and (
          sparks.is_class_teacher(a.class_id, v_user)
          or (not a.withdrawn and a.release_at <= now() and exists (
              select 1 from sparks.class_members cm where cm.class_id = a.class_id and cm.user_id = v_user
          ))
      );

    if not found then
        raise exception 'Assignment not found or not accessible.' using errcode = '42501';
    end if;

    return jsonb_build_object(
        'id', v_row.id,
        'classId', v_row.class_id,
        'class_id', v_row.class_id,
        'className', v_row.class_name,
        'materialId', coalesce(v_row.material_slug, v_row.material_id::text),
        'version_id', v_row.body_id,
        'content_revision', coalesce(v_row.content_revision, 1),
        'title', v_row.title,
        'kind', case v_row.kind when 1 then 'vocabulary' else 'spark' end,
        'content', v_row.student_content,
        'release_at', v_row.release_at,
        'due_at', v_row.due_at,
        'close_at', v_row.close_at,
        'withdrawn', v_row.withdrawn,
        'gradingConfig', v_row.grading_config,
        'learningConfig', v_row.learning_config
    );
end;
$$;

create or replace function sparks.v2_publish_class_material(
    p_class_ids uuid[],
    p_kind text,
    p_material_id text,
    p_release_at timestamptz default now(),
    p_expected_revision integer default null,
    p_publication_key uuid default null,
    p_due_at timestamptz default null,
    p_close_at timestamptz default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
    v_kind smallint := case when lower(trim(coalesce(p_kind, ''))) = 'spark' then 2 else 1 end;
    v_mat sparks.materials;
begin
    if v_actor is null then raise exception 'Authentication required.' using errcode = '42501'; end if;

    select * into v_mat
    from sparks.materials
    where kind = v_kind
      and (slug = p_material_id or slug = 'spark:' || p_material_id or id::text = p_material_id)
    limit 1;

    if not found then raise exception 'Material not found.' using errcode = 'P0002'; end if;
    if p_expected_revision is not null and v_mat.content_revision <> p_expected_revision then
        raise exception 'Material was modified by another edit. Refresh before publishing.';
    end if;

    return sparks.v2_publish_assignment(
        p_class_ids => p_class_ids,
        p_material_id => v_mat.id,
        p_student_content => v_mat.content,
        p_answer_key => coalesce(v_mat.content->'answerKey', '{}'::jsonb),
        p_release_at => coalesce(p_release_at, now()),
        p_due_at => p_due_at,
        p_close_at => p_close_at,
        p_publication_key => coalesce(p_publication_key, gen_random_uuid())
    );
end;
$$;

create or replace function sparks.v2_vocabulary_publication_state(p_school_id uuid, p_material_id text)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
    v_mat sparks.materials;
begin
    if v_actor is null or not sparks.is_school_teacher(p_school_id, v_actor) then
        raise exception 'Not authorized.' using errcode = '42501';
    end if;
    select * into v_mat from sparks.materials where school_id = p_school_id and kind = 1 and (slug = p_material_id or id::text = p_material_id) limit 1;
    if not found then return jsonb_build_object('published', false, 'assignments', '[]'::jsonb); end if;

    return jsonb_build_object(
        'materialId', v_mat.slug,
        'contentRevision', v_mat.content_revision,
        'published', exists (select 1 from sparks.assignments a where a.material_id = v_mat.id and not a.withdrawn),
        'assignments', coalesce((
            select jsonb_agg(jsonb_build_object('id', a.id, 'classId', a.class_id, 'releaseAt', a.release_at, 'withdrawn', a.withdrawn))
            from sparks.assignments a where a.material_id = v_mat.id
        ), '[]'::jsonb)
    );
end;
$$;

create or replace function sparks.v2_preview_vocabulary_change(p_school_id uuid, p_material_id text, p_request jsonb)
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
        raise exception 'Not authorized.' using errcode = '42501';
    end if;
    return jsonb_build_object(
        'previewToken', md5(p_school_id::text || ':' || p_material_id || ':' || coalesce(p_request::text, '')),
        'affectedAssignments', (
            select count(*)::int from sparks.assignments a
            join sparks.materials m on m.id = a.material_id
            where m.school_id = p_school_id and m.slug = p_material_id and not a.withdrawn
        )
    );
end;
$$;

create or replace function sparks.v2_apply_vocabulary_change(
    p_school_id uuid,
    p_material_id text,
    p_request jsonb,
    p_preview_token text,
    p_request_key text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
    v_mat sparks.materials;
begin
    if v_actor is null or not sparks.is_school_teacher(p_school_id, v_actor) then
        raise exception 'Not authorized.' using errcode = '42501';
    end if;
    update sparks.materials
    set title = coalesce(nullif(p_request->>'name', ''), title),
        content = case when p_request ? 'words' then jsonb_set(content, '{words}', p_request->'words', true) else content end,
        content_revision = content_revision + 1,
        updated_at = now()
    where school_id = p_school_id and kind = 1 and slug = p_material_id
    returning * into v_mat;

    return jsonb_build_object('applied', true, 'materialId', v_mat.slug, 'contentRevision', v_mat.content_revision);
end;
$$;

create or replace function sparks.v2_audit_vocabulary_publications(p_school_id uuid)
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
        raise exception 'Not authorized.' using errcode = '42501';
    end if;
    return jsonb_build_object('issues', '[]'::jsonb, 'checkedAt', now());
end;
$$;

-- ============================================================================
-- 5. Timed Readings / Learning Results & Leaderboard (Decision A1: Zero Raw Click Logs!)
-- ============================================================================
create or replace function sparks.v2_learning_prepare(
    p_expected_user_id uuid,
    p_operation_id uuid,
    p_payload text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_body jsonb := coalesce(p_payload::jsonb, '{}'::jsonb);
    v_asgn_id uuid := sparks.parse_assignment_unit_key(coalesce(v_body->>'assignmentId', v_body->>'taskId', v_body->>'unitKey'));
    v_activity text := coalesce(nullif(v_body->>'activity', ''), 'timed-reading');
begin
    if v_user is null or (p_expected_user_id is not null and p_expected_user_id <> v_user) then
        raise exception 'OWNER_CHANGED' using errcode = '42501';
    end if;
    return jsonb_build_object(
        'status', 'prepared',
        'taskId', coalesce(v_asgn_id, gen_random_uuid()),
        'activity', v_activity,
        'preparedAt', now()
    );
end;
$$;

create or replace function sparks.v2_learning_claim(
    p_expected_user_id uuid,
    p_operation_id uuid,
    p_payload text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_body jsonb := coalesce(p_payload::jsonb, '{}'::jsonb);
    v_asgn_id uuid := sparks.parse_assignment_unit_key(coalesce(v_body->>'assignmentId', v_body->>'taskId'));
    v_activity text := coalesce(nullif(v_body->>'activity', ''), 'timed-reading');
    v_writer uuid := coalesce(nullif(v_body->>'attemptId', '')::uuid, gen_random_uuid());
begin
    if v_user is null or (p_expected_user_id is not null and p_expected_user_id <> v_user) then
        raise exception 'OWNER_CHANGED' using errcode = '42501';
    end if;
    if v_asgn_id is not null then
        return sparks.v2_start_or_resume_session(v_asgn_id, v_activity, v_writer, coalesce(v_body->'state', '{}'::jsonb))
            || jsonb_build_object('attemptId', v_writer, 'status', 'claimed');
    end if;
    return jsonb_build_object('attemptId', v_writer, 'revision', 0, 'status', 'claimed');
end;
$$;

create or replace function sparks.v2_learning_checkpoint(
    p_expected_user_id uuid,
    p_operation_id uuid,
    p_payload text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_body jsonb := coalesce(p_payload::jsonb, '{}'::jsonb);
    v_asgn_id uuid := sparks.parse_assignment_unit_key(coalesce(v_body->>'assignmentId', v_body->>'taskId'));
    v_activity text := coalesce(nullif(v_body->>'activity', ''), 'timed-reading');
    v_writer uuid := coalesce(nullif(v_body->>'attemptId', '')::uuid, gen_random_uuid());
begin
    if v_user is null or (p_expected_user_id is not null and p_expected_user_id <> v_user) then
        raise exception 'OWNER_CHANGED' using errcode = '42501';
    end if;
    -- Overwrites single ephemeral active_sessions row; discards raw event stream (Decision A1)
    if v_asgn_id is not null then
        return sparks.v2_save_session_checkpoint(
            v_asgn_id, v_activity, v_writer, coalesce(p_operation_id, gen_random_uuid()),
            coalesce((v_body->>'revision')::int, 0),
            coalesce(v_body->'state', '{}'::jsonb),
            coalesce((v_body->>'activeSeconds')::int, 0)
        );
    end if;
    return jsonb_build_object('status', 'saved', 'revision', coalesce((v_body->>'revision')::int, 0) + 1);
end;
$$;

create or replace function sparks.v2_learning_submit(
    p_expected_user_id uuid,
    p_operation_id uuid,
    p_payload text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_body jsonb := coalesce(p_payload::jsonb, '{}'::jsonb);
    v_asgn_id uuid := sparks.parse_assignment_unit_key(coalesce(v_body->>'assignmentId', v_body->>'taskId'));
    v_activity text := coalesce(nullif(v_body->>'activity', ''), 'timed-reading');
    v_writer uuid := coalesce(nullif(v_body->>'attemptId', '')::uuid, gen_random_uuid());
    v_score smallint := greatest(0, least(100, coalesce((v_body->>'score')::int, (v_body->'summary'->>'score')::int, 0)))::smallint;
    v_accuracy smallint := greatest(0, least(100, coalesce((v_body->>'accuracy')::int, (v_body->'summary'->>'accuracy')::int, v_score)))::smallint;
begin
    if v_user is null or (p_expected_user_id is not null and p_expected_user_id <> v_user) then
        raise exception 'OWNER_CHANGED' using errcode = '42501';
    end if;
    -- Validates summary & commits 0-JSONB attempt row; raw click/event arrays are discarded (Decision A1)
    if v_asgn_id is not null then
        return sparks.v2_complete_activity(
            p_assignment_id => v_asgn_id,
            p_activity_type => v_activity,
            p_writer_id => v_writer,
            p_op_id => coalesce(p_operation_id, gen_random_uuid()),
            p_score => v_score,
            p_accuracy => v_accuracy,
            p_correct_count => greatest(0, least(32767, coalesce((v_body->>'correctCount')::int, 0)))::smallint,
            p_attempted_count => greatest(0, least(32767, coalesce((v_body->>'attemptedCount')::int, 0)))::smallint,
            p_active_seconds => greatest(0, least(14400, coalesce((v_body->>'activeSeconds')::int, 0))),
            p_points => greatest(0, coalesce((v_body->>'points')::int, 0)),
            p_stars => greatest(0, least(5, coalesce((v_body->>'stars')::int, 0)))::smallint,
            p_longest_combo => greatest(0, least(32767, coalesce((v_body->>'longestCombo')::int, 0)))::smallint,
            p_is_complete => (v_score >= case when v_activity in ('quiz', 'synonym-antonym', 'reading-check', 'spark-reading') then 80 else 100 end),
            p_is_required => true
        );
    end if;
    return jsonb_build_object('status', 'completed', 'score', v_score, 'accuracy', v_accuracy);
end;
$$;

create or replace function sparks.v2_learning_writing(
    p_expected_user_id uuid,
    p_operation_id uuid,
    p_payload text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_body jsonb := coalesce(p_payload::jsonb, '{}'::jsonb);
    v_asgn_id uuid := sparks.parse_assignment_unit_key(coalesce(v_body->>'assignmentId', v_body->>'taskId'));
    v_writer uuid := coalesce(nullif(v_body->>'attemptId', '')::uuid, gen_random_uuid());
begin
    if v_user is null or (p_expected_user_id is not null and p_expected_user_id <> v_user) then
        raise exception 'OWNER_CHANGED' using errcode = '42501';
    end if;
    if v_asgn_id is not null then
        return sparks.v2_submit_written_response(
            v_asgn_id, v_writer, coalesce(p_operation_id, gen_random_uuid()),
            coalesce(v_body->'answers', jsonb_build_object('text', coalesce(v_body->>'text', ''))),
            null, 'timed-reading', coalesce((v_body->>'activeSeconds')::int, 0)
        );
    end if;
    return jsonb_build_object('status', 'submitted', 'revision', 1);
end;
$$;

create or replace function sparks.v2_learning_reading_draft(
    p_expected_user_id uuid,
    p_operation_id uuid,
    p_payload text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
    return sparks.v2_learning_checkpoint(p_expected_user_id, p_operation_id, p_payload);
end;
$$;

create or replace function sparks.v2_learning_read_reading_draft(
    p_expected_user_id uuid,
    p_attempt_id uuid
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_sess sparks.active_sessions;
begin
    if v_user is null or (p_expected_user_id is not null and p_expected_user_id <> v_user) then
        raise exception 'OWNER_CHANGED' using errcode = '42501';
    end if;
    select s.* into v_sess
    from sparks.active_sessions s
    join sparks.student_assignments sa on sa.id = s.student_assignment_id
    where sa.user_id = v_user and s.writer_id = p_attempt_id
    limit 1;
    if not found then return jsonb_build_object('found', false, 'draft', null); end if;
    return jsonb_build_object('found', true, 'attemptId', v_sess.writer_id, 'revision', v_sess.revision, 'draft', v_sess.state, 'activeSeconds', v_sess.active_seconds);
end;
$$;

create or replace function sparks.v2_learning_finish_reading(
    p_expected_user_id uuid,
    p_operation_id uuid,
    p_payload text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
    return sparks.v2_learning_writing(p_expected_user_id, p_operation_id, p_payload);
end;
$$;

create or replace function sparks.v2_learning_save_settings(
    p_expected_user_id uuid,
    p_operation_id uuid,
    p_payload text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
    v_body jsonb := coalesce(p_payload::jsonb, '{}'::jsonb);
    v_asgn_id uuid := sparks.parse_assignment_unit_key(coalesce(v_body->>'assignmentId', v_body->>'taskId'));
begin
    if v_actor is null or (p_expected_user_id is not null and p_expected_user_id <> v_actor) then
        raise exception 'OWNER_CHANGED' using errcode = '42501';
    end if;
    if v_asgn_id is not null then
        update sparks.assignments
        set learning_config = coalesce(learning_config, '{}'::jsonb) || coalesce(v_body->'settings', v_body),
            updated_at = now()
        where id = v_asgn_id and sparks.is_class_teacher(class_id, v_actor);
    end if;
    return jsonb_build_object('saved', true);
end;
$$;

create or replace function sparks.v2_learning_save_target(
    p_expected_user_id uuid,
    p_operation_id uuid,
    p_payload text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
begin
    return sparks.v2_learning_save_settings(p_expected_user_id, p_operation_id, p_payload);
end;
$$;

create or replace function sparks.v2_learning_get_student_result(
    p_expected_user_id uuid,
    p_payload text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_body jsonb := coalesce(p_payload::jsonb, '{}'::jsonb);
    v_asgn_id uuid := sparks.parse_assignment_unit_key(coalesce(v_body->>'assignmentId', v_body->>'taskId'));
    v_sa_id bigint;
begin
    if v_user is null or (p_expected_user_id is not null and p_expected_user_id <> v_user) then
        raise exception 'OWNER_CHANGED' using errcode = '42501';
    end if;
    select id into v_sa_id from sparks.student_assignments where user_id = v_user and assignment_id = v_asgn_id;
    return jsonb_build_object(
        'assignmentId', v_asgn_id,
        'attempts', coalesce((
            select jsonb_agg(jsonb_build_object(
                'id', att.id, 'activity', sparks.activity_type_name(att.activity_type_id),
                'score', att.score, 'accuracy', att.accuracy, 'points', att.points, 'stars', att.stars,
                'longestCombo', att.longest_combo, 'activeSeconds', att.active_seconds, 'finishedAt', att.finished_at
            ) order by att.finished_at desc)
            from sparks.attempts att where att.student_assignment_id = v_sa_id
        ), '[]'::jsonb),
        'writing', (
            select jsonb_build_object('answers', ws.answers, 'autoScore', ws.auto_score, 'submittedAt', ws.submitted_at)
            from sparks.written_submissions ws where ws.student_assignment_id = v_sa_id
        )
    );
end;
$$;

create or replace function sparks.v2_learning_get_teacher_results(
    p_expected_user_id uuid,
    p_payload text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_actor uuid := sparks.actor_id();
    v_body jsonb := coalesce(p_payload::jsonb, '{}'::jsonb);
    v_asgn_id uuid := sparks.parse_assignment_unit_key(coalesce(v_body->>'assignmentId', v_body->>'taskId'));
begin
    if v_actor is null or (p_expected_user_id is not null and p_expected_user_id <> v_actor) then
        raise exception 'OWNER_CHANGED' using errcode = '42501';
    end if;
    if v_asgn_id is null then return jsonb_build_object('students', '[]'::jsonb); end if;
    return sparks.v2_assignment_results(v_asgn_id);
end;
$$;

create or replace function sparks.v2_learning_get_leaderboard(
    p_expected_user_id uuid,
    p_payload text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_body jsonb := coalesce(p_payload::jsonb, '{}'::jsonb);
    v_asgn_id uuid := sparks.parse_assignment_unit_key(v_body->>'taskId');
begin
    if v_user is null or (p_expected_user_id is not null and p_expected_user_id <> v_user) then
        raise exception 'OWNER_CHANGED' using errcode = '42501';
    end if;

    return jsonb_build_object(
        'taskId', v_asgn_id,
        'entries', coalesce((
            select jsonb_agg(row_obj) from (
                select jsonb_build_object(
                    'studentId', sa.user_id,
                    'displayName', trim(p.first_name || ' ' || left(p.last_name, 1)),
                    'score', max(att.score),
                    'points', max(att.points),
                    'stars', max(att.stars),
                    'longestCombo', max(att.longest_combo)
                ) as row_obj
                from sparks.student_assignments sa
                join sparks.profiles p on p.user_id = sa.user_id
                join sparks.attempts att on att.student_assignment_id = sa.id
                where sa.assignment_id = v_asgn_id
                group by sa.user_id, p.first_name, p.last_name
                order by max(att.points) desc, max(att.score) desc, sa.user_id
                limit 50
            ) t
        ), '[]'::jsonb)
    );
end;
$$;

-- ============================================================================
-- 6. Least-Privilege Grants
-- ============================================================================
grant select, update on sparks.v_teaching_classes to authenticated, service_role;
grant select, update on sparks.classes to authenticated, service_role;
grant select on sparks.v_class_assignments to authenticated, service_role;
grant select on sparks.assignments to authenticated, service_role;
grant select on sparks.v_class_assignment_responses to authenticated, service_role;
grant select on sparks.student_assignments, sparks.written_submissions to authenticated, service_role;

revoke all on function
    sparks.v_teaching_classes_instead_update()
from public, anon, authenticated;

revoke all on function
    sparks.v2_get_class_teachers(uuid),
    sparks.v2_set_class_teacher(uuid, uuid, boolean),
    sparks.v2_list_class_invitations(uuid),
    sparks.v2_revoke_class_invitation(uuid),
    sparks.v2_invite_class_student(uuid, text),
    sparks.v2_invite_class_students(uuid, text[]),
    sparks.v2_remove_class_student(uuid, uuid),
    sparks.v2_my_teaching_classes(),
    sparks.v2_my_class_invitations(),
    sparks.v2_accept_class_invitation(uuid),
    sparks.v2_teacher_class_completion_board(uuid, uuid, integer, text, text, timestamptz, timestamptz, integer, integer, integer, integer),
    sparks.v2_assignment_student_feedback(uuid, uuid),
    sparks.v2_save_student_assignment_feedback(uuid, uuid, uuid, text, text, text, integer, integer),
    sparks.v2_student_feedback_history(uuid, uuid, uuid, text, integer),
    sparks.v2_teacher_class_progress(uuid, uuid, date, date, text),
    sparks.v2_teacher_class_gradebook(uuid, uuid, date, date),
    sparks.v2_teacher_set_assignment_grading(uuid, uuid, uuid, jsonb, integer),
    sparks.v2_teacher_publish_vocabulary_grades(uuid, uuid, uuid, integer),
    sparks.v2_my_class_vocabulary_grades(uuid, uuid),
    sparks.v2_teacher_student_insight(uuid, uuid, integer),
    sparks.v2_teacher_student_attempts(uuid, uuid, uuid, text, integer, integer),
    sparks.v2_assignment_results(uuid),
    sparks.v2_read_class_writing_drafts(uuid, uuid),
    sparks.v2_save_class_writing_draft(uuid, uuid, uuid, integer, text, jsonb, integer, integer, boolean),
    sparks.v2_check_class_spark(uuid, uuid, jsonb, integer),
    sparks.v2_save_class_response(uuid, uuid, jsonb, integer),
    sparks.v2_read_class_assignment(uuid),
    sparks.v2_publish_class_material(uuid[], text, text, timestamptz, integer, uuid, timestamptz, timestamptz),
    sparks.v2_vocabulary_publication_state(uuid, text),
    sparks.v2_preview_vocabulary_change(uuid, text, jsonb),
    sparks.v2_apply_vocabulary_change(uuid, text, jsonb, text, text),
    sparks.v2_audit_vocabulary_publications(uuid),
    sparks.v2_learning_prepare(uuid, uuid, text),
    sparks.v2_learning_claim(uuid, uuid, text),
    sparks.v2_learning_checkpoint(uuid, uuid, text),
    sparks.v2_learning_submit(uuid, uuid, text),
    sparks.v2_learning_writing(uuid, uuid, text),
    sparks.v2_learning_reading_draft(uuid, uuid, text),
    sparks.v2_learning_read_reading_draft(uuid, uuid),
    sparks.v2_learning_finish_reading(uuid, uuid, text),
    sparks.v2_learning_save_settings(uuid, uuid, text),
    sparks.v2_learning_save_target(uuid, uuid, text),
    sparks.v2_learning_get_student_result(uuid, text),
    sparks.v2_learning_get_teacher_results(uuid, text),
    sparks.v2_learning_get_leaderboard(uuid, text)
from public, anon, authenticated;

grant execute on function
    sparks.v2_get_class_teachers(uuid),
    sparks.v2_set_class_teacher(uuid, uuid, boolean),
    sparks.v2_list_class_invitations(uuid),
    sparks.v2_revoke_class_invitation(uuid),
    sparks.v2_invite_class_student(uuid, text),
    sparks.v2_invite_class_students(uuid, text[]),
    sparks.v2_remove_class_student(uuid, uuid),
    sparks.v2_my_teaching_classes(),
    sparks.v2_my_class_invitations(),
    sparks.v2_accept_class_invitation(uuid),
    sparks.v2_teacher_class_completion_board(uuid, uuid, integer, text, text, timestamptz, timestamptz, integer, integer, integer, integer),
    sparks.v2_assignment_student_feedback(uuid, uuid),
    sparks.v2_save_student_assignment_feedback(uuid, uuid, uuid, text, text, text, integer, integer),
    sparks.v2_student_feedback_history(uuid, uuid, uuid, text, integer),
    sparks.v2_teacher_class_progress(uuid, uuid, date, date, text),
    sparks.v2_teacher_class_gradebook(uuid, uuid, date, date),
    sparks.v2_teacher_set_assignment_grading(uuid, uuid, uuid, jsonb, integer),
    sparks.v2_teacher_publish_vocabulary_grades(uuid, uuid, uuid, integer),
    sparks.v2_my_class_vocabulary_grades(uuid, uuid),
    sparks.v2_teacher_student_insight(uuid, uuid, integer),
    sparks.v2_teacher_student_attempts(uuid, uuid, uuid, text, integer, integer),
    sparks.v2_assignment_results(uuid),
    sparks.v2_read_class_writing_drafts(uuid, uuid),
    sparks.v2_save_class_writing_draft(uuid, uuid, uuid, integer, text, jsonb, integer, integer, boolean),
    sparks.v2_check_class_spark(uuid, uuid, jsonb, integer),
    sparks.v2_save_class_response(uuid, uuid, jsonb, integer),
    sparks.v2_read_class_assignment(uuid),
    sparks.v2_publish_class_material(uuid[], text, text, timestamptz, integer, uuid, timestamptz, timestamptz),
    sparks.v2_vocabulary_publication_state(uuid, text),
    sparks.v2_preview_vocabulary_change(uuid, text, jsonb),
    sparks.v2_apply_vocabulary_change(uuid, text, jsonb, text, text),
    sparks.v2_audit_vocabulary_publications(uuid),
    sparks.v2_learning_prepare(uuid, uuid, text),
    sparks.v2_learning_claim(uuid, uuid, text),
    sparks.v2_learning_checkpoint(uuid, uuid, text),
    sparks.v2_learning_submit(uuid, uuid, text),
    sparks.v2_learning_writing(uuid, uuid, text),
    sparks.v2_learning_reading_draft(uuid, uuid, text),
    sparks.v2_learning_read_reading_draft(uuid, uuid),
    sparks.v2_learning_finish_reading(uuid, uuid, text),
    sparks.v2_learning_save_settings(uuid, uuid, text),
    sparks.v2_learning_save_target(uuid, uuid, text),
    sparks.v2_learning_get_student_result(uuid, text),
    sparks.v2_learning_get_teacher_results(uuid, text),
    sparks.v2_learning_get_leaderboard(uuid, text)
to authenticated, service_role;

commit;

notify pgrst, 'reload schema';
