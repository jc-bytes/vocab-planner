begin;

-- Size a page using the accepted canonical bytes. Only admitted events need JSON
-- decoding. The extra row distinguishes a complete page from a continuation.
create function private.learning_evidence_page_v1(p_attempt uuid, p_after_sequence integer, p_summary jsonb)
returns jsonb language sql stable set search_path = '' as $page$
    with envelope as materialized (
        -- Subtract the placeholder cursor digit; each candidate supplies its own.
        select octet_length(convert_to(private.learning_json_canonical_v1(
            (p_summary || jsonb_build_object('events','[]'::jsonb,'nextAfterSequence',0,'hasMore',true))::json
        ),'UTF8')) - 1 as fixed_bytes
    ), candidates as (
        select sequence, canonical_bytes
        from private.learning_result_evidence
        where attempt_id = p_attempt and sequence > p_after_sequence
        order by sequence limit 1001
    ), totals as (
        select *, row_number() over page_order as position,
            sum(octet_length(canonical_bytes)) over page_order as event_bytes
        from candidates
        window page_order as (order by sequence rows unbounded preceding)
    ), page as (
        -- A JSON array of n events adds n - 1 comma bytes, including at cursor
        -- digit boundaries. Keep the same tentative hasMore=true size as v1.
        select sequence, canonical_bytes, position <= 1000
            and fixed_bytes + length(sequence::text) + event_bytes + position - 1 <= 196608 as fits
        from totals cross join envelope
    )
    select p_summary || jsonb_build_object(
        'events', coalesce(jsonb_agg(convert_from(canonical_bytes,'UTF8')::jsonb order by sequence)
            filter (where fits), '[]'::jsonb),
        'nextAfterSequence', coalesce(max(sequence) filter (where fits),p_after_sequence),
        'hasMore', coalesce(bool_or(not fits),false)
    ) from page;
$page$;
revoke all on function private.learning_evidence_page_v1(uuid,integer,jsonb) from public, anon, authenticated;

create or replace function private.learning_read_v1(p_expected_user_id uuid,p_payload text,p_teacher_class uuid default null) returns jsonb
language plpgsql stable security definer set search_path='' as $f$
declare p jsonb;attempt private.learning_result_attempts;task private.learning_result_tasks;result private.learning_result_results;support private.learning_result_support;
 response jsonb;after_sequence integer;
begin
 if auth.uid() is null or auth.uid() is distinct from p_expected_user_id then raise exception 'OWNER_CHANGED' using errcode='42501';end if;
 if p_payload is null or octet_length(p_payload)>16384 then raise exception 'INVALID_REQUEST';end if;p:=p_payload::jsonb;
 perform private.learning_keys_v1(p,array['attemptId'],array['afterSequence','expectedRevision']);
 select * into attempt from private.learning_result_attempts a where a.id=(p->>'attemptId')::uuid and (p_teacher_class is not null or a.user_id=p_expected_user_id);
 if attempt.id is null then raise exception 'ATTEMPT_UNAVAILABLE' using errcode='42501';end if;
 select * into task from private.learning_result_tasks where id=attempt.task_id;
 if p_teacher_class is not null then
  if not private.owns_teaching_class(p_teacher_class) or not exists(select 1 from public.teaching_classes c join public.class_memberships cm on cm.class_id=c.id and cm.active where c.id=p_teacher_class and c.school_id=task.school_id and cm.student_id=attempt.user_id)
  or (attempt.assignment_id is not null and not exists(select 1 from public.class_assignments ca where ca.id=attempt.assignment_id and ca.class_id=p_teacher_class)) then raise exception 'ATTEMPT_UNAVAILABLE' using errcode='42501';end if;
 else
  if not private.has_school_role(task.school_id,'student') or (attempt.assignment_id is not null and not private.can_read_student_assignment(attempt.assignment_id,p_expected_user_id)) then raise exception 'ATTEMPT_UNAVAILABLE' using errcode='42501';end if;
 end if;
 if p->>'expectedRevision' is not null and (p->>'expectedRevision')::bigint<>attempt.accepted_revision then return jsonb_build_object('status','refresh_required');end if;
 select * into result from private.learning_result_results where attempt_id=attempt.id;
 select * into support from private.learning_result_support s where s.user_id=attempt.user_id and s.context_key=attempt.context_key and s.activity_type=attempt.activity_type;
 response:=private.learning_head_v1(attempt)||jsonb_build_object('status','ok','attemptId',attempt.id,'taskId',task.id,'state',attempt.state,
 'result',case when result.attempt_id is not null then to_jsonb(result)||jsonb_build_object('weighted_numerator',result.weighted_numerator::text,'weighted_denominator',result.weighted_denominator::text,'speed_numerator',result.speed_numerator::text,'speed_denominator',result.speed_denominator::text) else null end,
 'confirmedResult',(select r.response->'result' from private.learning_result_receipts r where r.user_id=attempt.user_id and r.kind='submit' and r.response->'result'->>'attemptId'=attempt.id::text order by r.committed_at,r.operation_id limit 1),'support',case when support.user_id is not null then jsonb_build_object('help',support.help,'failureCount',jsonb_array_length(support.failures),'passEventId',support.pass_event_id,'earnedCompletion',support.earned_completion,'revision',support.revision) else null end);
 if p_teacher_class is not null and not (p ? 'afterSequence') then response:=response||jsonb_build_object('task',task.task);end if;
 if p ? 'afterSequence' then
  if jsonb_typeof(p->'afterSequence') is distinct from 'number' or coalesce(p->>'afterSequence','') !~ '^[0-9]+$' then raise exception 'INVALID_CURSOR';end if;
  after_sequence:=(p->>'afterSequence')::integer;if after_sequence>attempt.accepted_sequence then raise exception 'INVALID_CURSOR';end if;
  return private.learning_evidence_page_v1(attempt.id,after_sequence,response);
 end if;
 return response;
end $f$;

commit;
