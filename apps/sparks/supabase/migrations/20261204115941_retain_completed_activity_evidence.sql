begin;

-- Store the attempt tag alongside the packed board. It is separate from the
-- board fields the codecs need to round-trip.
do $$
declare encoder text:=pg_get_functiondef('private.pack_inserted_game_checkpoint_v1()'::regprocedure);
begin
    if cardinality(string_to_array(encoder,'new.state_data:=''{}'''))<>3
       or cardinality(string_to_array(encoder,'new.state_data,'))<>3 then
        raise exception 'Unexpected activity checkpoint encoder';
    end if;
    encoder:=replace(encoder,'new.state_data,','new.state_data - ''_attemptId'',');
    execute replace(encoder,'new.state_data:=''{}''',
        'new.state_data:=jsonb_strip_nulls(jsonb_build_object(''_attemptId'',new.state_data->''_attemptId''))');
end $$;

create or replace function private.expand_game_checkpoint_v1(kind text,d jsonb,parts private.game_checkpoint_parts_v1,words jsonb)
returns jsonb language sql immutable set search_path='' as $$
    select case
        when (parts).matching is distinct from null then private.expand_matching_checkpoint_v1((parts).matching,words) || d
        when (parts).fill_in is distinct from null then private.expand_fill_in_checkpoint_v1((parts).fill_in,words) || d
        when (parts).cards is distinct from null then private.expand_flashcard_checkpoint_v1((parts).cards) || d
        else d end
$$;

create function private.finished_review_fields_v1(document jsonb, keys text[])
returns jsonb language sql immutable set search_path='' as $$
    select coalesce(jsonb_object_agg(k,document->k),'{}')
    from unnest(keys) k where document ? k
$$;

create function private.finished_review_rows_v1(document jsonb, keys text[])
returns jsonb language sql immutable set search_path='' as $$
    select case when jsonb_typeof(document)='array' then
        (select coalesce(jsonb_agg(case when jsonb_typeof(row)='object'
            then private.finished_review_fields_v1(row,keys) else row end order by ordinal),'[]')
         from jsonb_array_elements(document) with ordinality items(row,ordinal))
    end
$$;

create function private.retain_finished_activity_review_v1()
returns trigger language plpgsql security definer set search_path='' as $$
declare
    board jsonb:=new.state_snapshot;
    review jsonb;
begin
    -- Untagged historical attempts have no verified checkpoint owner.
    if board->>'_attemptId' is distinct from new.id::text then return new; end if;
    case new.activity_type
        when 'matching' then
            review:=jsonb_build_object('roundStats',private.finished_review_rows_v1(board->'roundStats',
                array['roundNumber','size','attempts','accuracy','elapsedMs']));
        when 'flashcards' then
            review:=private.finished_review_fields_v1(board,array['attemptsByCard','firstAttemptCorrectCards']);
        when 'quiz', 'synonym-antonym' then
            review:=jsonb_build_object(
                'questions',private.finished_review_rows_v1(board->'questions',array['word','prompt','type','correctAnswer']),
                'selectedAnswers',private.finished_review_rows_v1(board->'selectedAnswers',array['selected','correct','isCorrect']));
        when 'crossword' then
            review:=jsonb_build_object('grid',case when jsonb_typeof(board->'grid')='array' then
                (select coalesce(jsonb_agg(private.finished_review_rows_v1(row,array['char','value','isStart','wordIndex'])
                    order by ordinal),'[]')
                 from jsonb_array_elements(board->'grid') with ordinality items(row,ordinal)) end,
                'placedWords',private.finished_review_rows_v1(board->'placedWords',array['number','word','definition']));
        when 'word-search' then
            review:=private.finished_review_fields_v1(board,array['grid','wordPositions','foundWords']);
        when 'hangman', 'scramble', 'wordle', 'speed-match', 'fill-in-blank' then
            review:=null;
        else return new;
    end case;

    -- Both devices may be playing the same attempt. Keep a separately saved
    -- revision unless its full document matches the submitted board.
    delete from private.student_activity_state s
    where (s.user_id,s.unit_key,s.activity_type)=(new.user_id,new.unit_key,new.activity_type)
      and s.state_data->>'_attemptId'=new.id::text
      and private.expand_game_checkpoint_v1(s.activity_type,s.state_data,s.checkpoint_parts,
          (select v.student_content->'words' from private.class_material_versions v
           where v.id=s.checkpoint_edition))::text=board::text;
    if found then
        update public.student_unit_progress
        set draft_revision=draft_revision+1, last_draft_edit_id=null, updated_at=now()
        where user_id=new.user_id and unit_key=new.unit_key;
    end if;
    new.state_snapshot:=nullif(jsonb_strip_nulls(review),'{}');
    return new;
end $$;

create trigger retain_finished_activity_review
    before update of finished_at on private.student_activity_attempts
    for each row when (old.finished_at is null and new.finished_at is not null and new.record_protocol='legacy')
    execute function private.retain_finished_activity_review_v1();

create function private.ignore_finished_activity_checkpoint_v1()
returns trigger language plpgsql security definer set search_path='' as $$
begin
    if new.state_data ? '_attemptId' and exists (
        select from private.student_activity_attempts a
        where a.id=case when new.state_data->>'_attemptId' ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
            then (new.state_data->>'_attemptId')::uuid end
        and (a.user_id,a.unit_key,a.activity_type)=(new.user_id,new.unit_key,new.activity_type)
        and a.finished_at is not null and a.record_protocol='legacy'
    ) then return null; end if;
    return new;
end $$;

create trigger aa_ignore_finished_activity_checkpoint
    before insert on private.student_activity_state
    for each row execute function private.ignore_finished_activity_checkpoint_v1();

-- The durable result can reopen a finished attempt after its receipt expires.
-- A recovered result does not announce the original XP or coins again.
create function private.recover_finished_learning_result_v1(owner_id uuid, attempt_id uuid)
returns jsonb language sql stable strict set search_path='' as $$
    select jsonb_build_object('attemptId',a.id,'taskId',a.task_id,'points',r.points,'stars',r.stars,
        'passed',r.passed,'finished',true,'recordedMilliseconds',r.recorded_milliseconds,
        'longestCombo',r.longest_combo,'eligible',r.eligibility_reason='eligible',
        'weighted',jsonb_build_object('numerator',r.weighted_numerator::text,'denominator',r.weighted_denominator::text),
        'speed',jsonb_build_object('numerator',r.speed_numerator::text,'denominator',r.speed_denominator::text),
        'rewards',jsonb_build_object('coins',0,'xp',0))
    from private.learning_result_attempts a
    join private.learning_result_results r on r.attempt_id=a.id
    where a.id=$2 and a.user_id=$1
      and r.validation_status='validated' and r.full_task_finished_at is not null
$$;

-- Keep accepted digests and events for retry and assessment review. Once the
-- result is final, release the duplicated editable payload.
do $$
declare
    body text:=pg_get_functiondef('private.learning_submit_v1(uuid,uuid,text)'::regprocedure);
    marker text:=' perform private.learning_support_v1(attempt.id);';
    missing_result text:=$old$  if result is null then raise exception 'RESULT_RECOVERY_REQUIRED';end if;$old$;
    receipt_read text;
begin
    if cardinality(string_to_array(body,marker))<>2
       or cardinality(string_to_array(body,missing_result))<>2 then
        raise exception 'Unexpected timed submission finalization';
    end if;
    body:=replace(body,marker,marker || $patch$
        update private.learning_result_attempts
        set state=jsonb_set(state,'{draft}','{}')
        where id=attempt.id and state->'draft' is distinct from '{}'::jsonb;
$patch$);
    execute replace(body,missing_result,$patch$
        result:=coalesce(result,private.recover_finished_learning_result_v1(attempt.user_id,attempt.id));
$patch$ || missing_result);

    body:=pg_get_functiondef('private.learning_read_v1(uuid,text,uuid)'::regprocedure);
    receipt_read:=$old$(select r.response->'result' from private.learning_result_receipts r where r.user_id=attempt.user_id and r.kind='submit' and r.response->'result'->>'attemptId'=attempt.id::text order by r.committed_at,r.operation_id limit 1)$old$;
    if position(receipt_read in body)=0 then
        receipt_read:='private.learning_confirmed_submit_result_v1(attempt.user_id,attempt.id)';
    end if;
    if cardinality(string_to_array(body,receipt_read))<>2 then
        raise exception 'Unexpected timed result reader';
    end if;
    execute replace(body,receipt_read,
        'coalesce('||receipt_read||',private.recover_finished_learning_result_v1(attempt.user_id,attempt.id))');
end $$;

revoke all on function private.finished_review_fields_v1(jsonb,text[]),
    private.finished_review_rows_v1(jsonb,text[]), private.retain_finished_activity_review_v1(),
    private.ignore_finished_activity_checkpoint_v1(), private.recover_finished_learning_result_v1(uuid,uuid)
    from public,anon,authenticated;

commit;
