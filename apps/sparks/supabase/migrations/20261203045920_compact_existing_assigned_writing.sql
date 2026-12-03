begin;
-- Normalize recognizable older short writing revisions and prepared retake
-- snapshots. All represented bytes must match the owner-scoped frozen original.
with matched as (
    select w.id,w.user_id,(array_agg(r.operation_id))[1] as op
    from private.learning_result_writing_revisions w
    join private.learning_result_receipts r on r.user_id=w.user_id and r.kind='writing' and r.response->>'writingRevisionId'=w.id::text
    where w.assignment_id is not null and w.receipt_operation_id is null and jsonb_send(r.response->'responses')=jsonb_send(w.responses)
    group by w.id,w.user_id having count(*)=1)
update private.learning_result_writing_revisions w set responses='{}',receipt_operation_id=m.op from matched m where w.id=m.id;

do $retakes$
declare snapshot private.learning_result_receipts; expected jsonb; original jsonb; writing uuid; candidate jsonb;
begin
    for snapshot in select * from private.learning_result_receipts where kind='prepare'
        and response->>'_receiptFormat' in ('prepare-content-v1','prepare-shared-v1')
        and response#>>'{content,writing,writingRevisionId}' is not null and not response?'_writingSource' for update loop
        begin
            writing:=(snapshot.response#>>'{content,writing,writingRevisionId}')::uuid;
        exception when invalid_text_representation then continue;
        end;
        select w.id,private.learning_writing_answers_v1(w) into writing,original from private.learning_result_writing_revisions w
        where w.id=writing and w.user_id=snapshot.user_id and w.assignment_id is not null for key share;
        if writing is null or jsonb_send(original) is distinct from jsonb_send(snapshot.response#>'{content,writing,responses}') then continue;end if;
        expected:=private.learning_expand_prepare_receipt_v1(snapshot.response,snapshot.lesson_key);
        candidate:=(snapshot.response#-'{content,writing,responses}')||jsonb_build_object('_writingSource',snapshot.operation_id);
        insert into private.prepare_writing_references(user_id,operation_id,writing_id) values(snapshot.user_id,snapshot.operation_id,writing);
        if jsonb_send(private.learning_expand_prepare_receipt_v1(candidate,snapshot.lesson_key)) is distinct from jsonb_send(expected) then
            raise exception 'Historical preparation contents changed';
        end if;
        update private.learning_result_receipts set response=candidate where user_id=snapshot.user_id and operation_id=snapshot.operation_id;
    end loop;
end;
$retakes$;

-- Convert old submissions only when the frozen source can reproduce each
-- public field exactly. No previous writing revision is inferred from time.
do $backfill$
declare oldrow private.class_response_records; wr private.learning_result_writing_revisions; frozen jsonb; material uuid;
    rendered record; base_answers jsonb; staged record;
begin
    for oldrow in select * from private.class_response_records where representation=0 and jsonb_typeof(answers)='object' for update loop
        begin
            if oldrow.evaluation is null then
                -- An older client may have saved writing before submitting its score.
                -- Only its matching writing head, revision and frozen task can supply the order.
                select distinct w.id,private.learning_writing_answers_v1(w) as body,
                    array(select q->>'id' from jsonb_array_elements(t.task->'writingQuestions')
                          with ordinality questions(q,pos) order by pos) as question_order into strict staged
                from private.learning_result_writing_heads h
                join private.learning_result_writing_revisions w on w.id=h.writing_revision_id and w.user_id=h.user_id
                join private.learning_result_preparations p on p.user_id=w.user_id and p.assignment_id=w.assignment_id
                join private.learning_result_tasks t on t.id=p.task_id and t.canonical_digest=w.content_version
                where w.assignment_id=oldrow.assignment_id and w.user_id=oldrow.student_id and h.legacy_revision=oldrow.revision;
                update private.class_response_records set response=null,representation=2,writing_revision=staged.id,
                    answers=oldrow.answers-array(select jsonb_object_keys(staged.body)),writing_order=staged.question_order
                where assignment_id=oldrow.assignment_id and student_id=oldrow.student_id;
            elsif oldrow.evaluation?'learningAttemptId' then
                select w.* into wr from private.learning_result_attempts a join private.learning_result_writing_revisions w
                    on w.id=(a.state->>'writingRevisionId')::uuid and w.user_id=a.user_id and w.assignment_id=a.assignment_id
                    where a.id=(oldrow.evaluation->>'learningAttemptId')::uuid and a.user_id=oldrow.student_id and a.assignment_id=oldrow.assignment_id;
                if not found then continue;end if;
                frozen:=private.learning_writing_answers_v1(wr);
                base_answers:=oldrow.answers-array(select jsonb_object_keys(frozen));
                if jsonb_send(frozen||base_answers)<>jsonb_send(oldrow.answers) then continue;end if;
                update private.class_response_records set response=null,answers=base_answers,representation=3,writing_revision=wr.id
                where assignment_id=oldrow.assignment_id and student_id=oldrow.student_id;
            else
                select a.version_id into material from public.class_assignments a where a.id=oldrow.assignment_id;
                if material is null then continue;end if;
                update private.class_response_records set response=null,representation=1,material_version=material
                where assignment_id=oldrow.assignment_id and student_id=oldrow.student_id;
            end if;
            select * into rendered from private.class_response_display_v1(oldrow.assignment_id,oldrow.student_id);
            if rendered.display_text is distinct from oldrow.response or jsonb_send(rendered.answer_map) is distinct from jsonb_send(oldrow.answers) then
                raise sqlstate 'P9801' using message='Keep unchanged historical record';
            end if;
        exception when sqlstate 'P9801' or no_data_found or too_many_rows or invalid_text_representation or numeric_value_out_of_range or invalid_parameter_value then
            null; -- subtransaction restores the exact original row
        end;
    end loop;
end;
$backfill$;
commit;
