-- =============================================================================
-- Sparks v2: Fix parameter mismatch in Spark submission RPCs
-- =============================================================================
-- Root cause:
--   `v2_check_class_spark`, `v2_save_class_response`, and `v2_submit_spark_response`
--   called `sparks.v2_submit_written_response(p_text_answer => null, ...)` even
--   though `v2_submit_written_response` accepts `p_expected_revision integer`
--   (not `p_text_answer`).
-- =============================================================================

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
    if v_user is null then
        raise exception 'Authentication required.' using errcode = '42501';
    end if;
    if p_expected_user_id is not null and p_expected_user_id <> v_user then
        raise exception 'Authenticated student mismatch.' using errcode = '42501';
    end if;

    v_res := sparks.v2_submit_written_response(
        p_assignment_id => p_assignment_id,
        p_writer_id => gen_random_uuid(),
        p_op_id => gen_random_uuid(),
        p_answers => coalesce(p_answers, '{}'::jsonb),
        p_expected_revision => nullif(p_expected_revision, 0),
        p_activity_type => 'spark-reading'::text,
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
    if v_user is null then
        raise exception 'Authentication required.' using errcode = '42501';
    end if;
    if p_expected_user_id is not null and p_expected_user_id <> v_user then
        raise exception 'Authenticated student mismatch.' using errcode = '42501';
    end if;

    return sparks.v2_submit_written_response(
        p_assignment_id => p_assignment_id,
        p_writer_id => gen_random_uuid(),
        p_op_id => gen_random_uuid(),
        p_answers => v_answers,
        p_expected_revision => nullif(p_expected_revision, 0),
        p_activity_type => 'spark-reading'::text,
        p_active_seconds => 0
    ) || jsonb_build_object('user_id', v_user, 'assignment_id', p_assignment_id);
end;
$$;

create or replace function sparks.v2_submit_spark_response(
    p_expected_user_id uuid,
    p_spark_id text,
    p_answers jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    v_user uuid := sparks.actor_id();
    v_asgn_id uuid;
    v_res jsonb;
begin
    if v_user is null then
        raise exception 'Authentication required.' using errcode = '42501';
    end if;
    if p_expected_user_id is not null and p_expected_user_id <> v_user then
        raise exception 'The authenticated student does not own this Spark response.' using errcode = '42501';
    end if;

    select a.id into v_asgn_id
    from sparks.assignments a
    join sparks.materials m on m.id = a.material_id
    join sparks.class_members cm on cm.class_id = a.class_id and cm.user_id = v_user
    where m.kind = 2
      and m.slug = trim(coalesce(p_spark_id, ''))
      and not a.withdrawn
    order by a.release_at desc
    limit 1;

    if v_asgn_id is not null then
        v_res := sparks.v2_submit_written_response(
            p_assignment_id => v_asgn_id,
            p_writer_id => gen_random_uuid(),
            p_op_id => gen_random_uuid(),
            p_answers => coalesce(p_answers, '{}'::jsonb),
            p_expected_revision => null::integer,
            p_activity_type => 'spark-reading'::text,
            p_active_seconds => 0
        );
        return jsonb_build_object(
            'version', 2,
            'userId', v_user,
            'sparkId', p_spark_id,
            'answers', coalesce(p_answers, '{}'::jsonb),
            'questionSnapshot', '[]'::jsonb,
            'evaluation', jsonb_build_object(
                'autoScore', v_res->'autoScore',
                'needsTeacherReview', v_res->'needsTeacherReview'
            ),
            'isComplete', true,
            'completedAt', now(),
            'createdAt', now(),
            'updatedAt', now()
        );
    end if;

    return jsonb_build_object(
        'version', 2,
        'userId', v_user,
        'sparkId', p_spark_id,
        'answers', coalesce(p_answers, '{}'::jsonb),
        'questionSnapshot', '[]'::jsonb,
        'evaluation', '{}'::jsonb,
        'isComplete', true,
        'completedAt', now(),
        'createdAt', now(),
        'updatedAt', now()
    );
end;
$$;
