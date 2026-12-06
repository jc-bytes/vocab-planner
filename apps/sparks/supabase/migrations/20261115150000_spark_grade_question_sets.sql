begin;

alter table public.weekly_sparks add column if not exists grade_questions_version integer not null default 1 check (grade_questions_version=1);

create or replace function private.spark_has_grade_sets_v1(p_grades jsonb)
returns boolean language sql immutable set search_path='' as $$
    select exists(select 1 from unnest(array['6','7','8','9']) grade where jsonb_typeof(p_grades->grade)='array');
$$;

create or replace function private.spark_questions_for_grade_v1(p_content jsonb,p_grade text)
returns jsonb language sql immutable set search_path='' as $$
    select case when private.spark_has_grade_sets_v1(p_content->'gradeQuestions')
        then case when jsonb_typeof(p_content->'gradeQuestions'->p_grade)='array' then p_content->'gradeQuestions'->p_grade else '[]'::jsonb end
        else coalesce(p_content->'questions','[]'::jsonb) end;
$$;

create or replace function private.spark_student_grade_questions_v1(p_grades jsonb)
returns jsonb language sql immutable set search_path='' as $$
    select coalesce(jsonb_object_agg(grade,case when jsonb_typeof(value)='array'
        then coalesce((select jsonb_agg(question - 'correctOption' order by position) from jsonb_array_elements(value) with ordinality entry(question,position)),'[]'::jsonb)
        else value end),'{}'::jsonb)
    from jsonb_each(coalesce(p_grades,'{}'::jsonb)) entry(grade,value);
$$;

create or replace function private.spark_grade_content_v1(p_content jsonb,p_grade text)
returns jsonb language sql immutable set search_path='' as $$
    select case when private.spark_has_grade_sets_v1(p_content->'gradeQuestions') then
        (p_content - 'gradeQuestions') || jsonb_build_object('questions',private.spark_questions_for_grade_v1(p_content,p_grade),'question','',
            'checkMode',case when p_content->>'checkMode'='reading_only' or jsonb_array_length(private.spark_questions_for_grade_v1(p_content,p_grade))=0 then 'reading_only' else p_content->>'checkMode' end)
        else p_content end;
$$;

revoke all on function private.spark_has_grade_sets_v1(jsonb),private.spark_questions_for_grade_v1(jsonb,text),private.spark_student_grade_questions_v1(jsonb),private.spark_grade_content_v1(jsonb,text) from public,anon,authenticated;

create or replace function private.publish_class_material_v1(p_class_ids uuid[], p_kind text, p_material_id text, p_release_at timestamp with time zone, p_publication_key uuid, p_due_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_close_at timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
    school_key uuid; version_id uuid; content jsonb; answer_key jsonb := '{}'::jsonb;
    material_title text; owned_id text; result jsonb; existing_count integer;
begin

    if p_publication_key is null or p_release_at is null or coalesce(cardinality(p_class_ids),0) not between 1 and 50
       or exists(select 1 from unnest(p_class_ids) id where id is null)
       or cardinality(p_class_ids) <> (select count(distinct id) from unnest(p_class_ids) id) then
        raise exception 'Choose distinct classes, a release date and a publication key.';
    end if;
    if p_kind is null or p_kind not in ('vocabulary','spark') then raise exception 'Unsupported material type.'; end if;
    if p_material_id is null or length(trim(p_material_id)) = 0 then raise exception 'Choose a material.'; end if;

    perform pg_advisory_xact_lock(hashtextextended(auth.uid()::text || p_publication_key::text, 0));


    perform 1 from public.schools where id in (select school_id from public.teaching_classes where id=any(p_class_ids)) order by id for share;
    perform 1 from public.teaching_classes where id = any(p_class_ids) order by id for update;
    if (select count(*) from public.teaching_classes where id = any(p_class_ids)
        and private.can_teach_class(id) and not archived) <> cardinality(p_class_ids) then
        raise exception 'One or more classes are unavailable.' using errcode = '42501';
    end if;
    select school_id into school_key from public.teaching_classes where id=p_class_ids[1];
    if exists(select 1 from public.teaching_classes where id=any(p_class_ids) and school_id is distinct from school_key) then raise exception 'All classes must belong to one school.' using errcode='42501'; end if;
    select count(*) into existing_count from public.class_assignments
      where owner_id = auth.uid() and publication_key = p_publication_key;
    if existing_count > 0 then
        if existing_count <> cardinality(p_class_ids) or exists(
            select 1 from public.class_assignments a join private.class_material_versions v on v.id=a.version_id
            where a.owner_id=auth.uid() and a.publication_key=p_publication_key and
             (not(a.class_id=any(p_class_ids)) or a.kind<>p_kind or coalesce(v.vocabulary_id,v.spark_id)<>p_material_id
               or a.release_at<>p_release_at or a.due_at is distinct from p_due_at or a.close_at is distinct from p_close_at)
        ) then raise exception 'Publication key was already used for a different assignment.'; end if;
    else
        if p_kind = 'vocabulary' then
            select private.vocabulary_publication_errors_v1(private.vocabulary_content_v1(v)) into content
            from public.vocabularies v where v.id=p_material_id and v.school_id=school_key for share;
            if content is not null and jsonb_array_length(content)>0 then raise exception '%',content->>0 using errcode='22023'; end if;
            select v.id, v.name, jsonb_build_object('kind','vocabulary','name',v.name,
                'description',v.description,'words',v.words,'week',v.week,'activitySettings',coalesce(v.activity_settings,'{}'::jsonb) || jsonb_build_object('requiredActivities',private.required_vocabulary_activities(v)))
            into owned_id,material_title,content from public.vocabularies v
            where v.id=p_material_id and v.school_id=school_key for share;
        else
            select s.id,s.title,jsonb_build_object('kind','spark','title',s.title,'sparkText',s.spark_text,
                'whyItMatters',s.why_it_matters,'question',s.question,'gradeQuestions',private.spark_student_grade_questions_v1(s.grade_questions),
                'sourceTitle',s.source_title,'sourceUrl',s.source_url,'checkMode',s.check_mode,
                'questions',coalesce((select jsonb_agg(q - 'correctOption') from jsonb_array_elements(s.questions) q),'[]'::jsonb)),
                jsonb_build_object('questions',s.questions,'gradeQuestions',s.grade_questions)
            into owned_id,material_title,content,answer_key from public.weekly_sparks s
            where s.id=p_material_id and s.school_id=school_key for share;
        end if;
        if owned_id is null then raise exception 'Material unavailable. Only owned materials can be assigned.' using errcode='42501'; end if;
        insert into private.class_material_versions(school_id,owner_id,vocabulary_id,spark_id,student_content,assessment_key)
        values(school_key,auth.uid(),case when p_kind='vocabulary' then owned_id end,case when p_kind='spark' then owned_id end,content,answer_key)
        returning id into version_id;
        insert into public.class_assignments(school_id,owner_id,class_id,version_id,title,kind,release_at,due_at,close_at,publication_key)
        select school_key,auth.uid(),id,version_id,material_title,p_kind,p_release_at,p_due_at,p_close_at,p_publication_key from unnest(p_class_ids) id;
    end if;
    select jsonb_agg(to_jsonb(a) order by a.class_id) into result from public.class_assignments a
      where a.owner_id=auth.uid() and a.publication_key=p_publication_key;
    return result;
end;
$function$;

create or replace function private.read_class_assignment_v1(p_assignment_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare result jsonb;
begin
    if not private.can_read_class_assignment(p_assignment_id) then
        raise exception 'Assignment unavailable.' using errcode = '42501';
    end if;
    select to_jsonb(a) || jsonb_build_object(
        'content', case when a.kind='spark' and not private.can_teach_class(a.class_id) then private.spark_grade_content_v1(v.student_content, (select grade_level::text from public.profiles where user_id=auth.uid())) else v.student_content end,
        'replacementCredits', coalesce((
            select jsonb_agg(jsonb_build_object('activityType', credit.activity_type,
                'sourceTitle', credit.source_title, 'completedAt', credit.completed_at) order by credit.activity_type)
            from private.assignment_replacement_credits(array[a.id], auth.uid()) credit
        ), '[]'::jsonb),
        'materialId', coalesce(v.vocabulary_id, v.spark_id),
        'className', c.name, 'subjectName', s.name,
        'vocabularyPlacement', a.vocabulary_placement
    ) into result
    from public.class_assignments a
    join private.class_material_versions v on v.id = a.version_id
    join public.teaching_classes c on c.id = a.class_id
    join public.teacher_subjects s on s.id = c.subject_id
    where a.id = p_assignment_id;
    return result;
end;
$$;

create or replace function private.check_class_spark_v1(p_assignment_id uuid,p_answers jsonb,p_expected_revision integer)
returns jsonb language plpgsql security definer set search_path='' as $$
declare a public.class_assignments; v private.class_material_versions; q jsonb; value jsonb; selected integer;
 normalized jsonb:='{}'::jsonb; checks jsonb:='[]'::jsonb; question_id text; response_text text:=''; answer_text text;
 correct_count integer:=0; auto_count integer:=0; answered_count integer:=0; total integer:=0;
 answered boolean; correct boolean; r public.class_assignment_responses;
begin
 perform private.assert_assignment_work_access('assignment:'||p_assignment_id::text);
 select * into a from public.class_assignments where id=p_assignment_id;
 if a.kind<>'spark' then raise exception 'This assignment is not a Spark.'; end if;
 select * into v from private.class_material_versions where id=a.version_id;
 if v.student_content->>'checkMode'='reading_only' then raise exception 'This Spark is reading only.'; end if;
 if p_answers is null or jsonb_typeof(p_answers)<>'object' or octet_length(p_answers::text)>10000 then
 raise exception 'Enter valid Spark answers.'; end if;
 for q in select item from jsonb_array_elements(private.spark_questions_for_grade_v1(v.assessment_key, (select grade_level::text from public.profiles where user_id=auth.uid()))) as questions(item) loop
   total:=total+1; question_id:=q->>'id'; value:=p_answers->question_id;
   if question_id is null or question_id='' then raise exception 'The published question needs a valid ID.'; end if;
   correct:=false; answered:=false;
   if q->>'type'='multiple_choice' then
     auto_count:=auto_count+1;
     if value is null or jsonb_typeof(value)<>'number' or (value::text)!~'^[0-9]+$' then raise exception 'Choose an answer for each question.'; end if;
     selected:=(value::text)::integer;
     if selected<0 or selected>=jsonb_array_length(q->'options') then raise exception 'Choose an available answer.'; end if;
     answered:=true; correct:=selected=(q->>'correctOption')::integer;
     answer_text:=(selected+1)::text||'. '||(q->'options'->>selected);
   else
     if value is null or jsonb_typeof(value)<>'string' then raise exception 'Write an answer for each question.'; end if;
     answer_text:=trim(value #>> '{}');
     if length(answer_text) not between 12 and 3000 then raise exception 'Written answers must contain between 12 and 3000 characters.'; end if;
     value:=to_jsonb(answer_text); answered:=true;
   end if;
   normalized:=normalized||jsonb_build_object(question_id,value);
   checks:=checks||jsonb_build_array(jsonb_build_object('id',question_id,'answered',answered,
       'correct',case when q->>'type'='multiple_choice' then correct else null end));
   answered_count:=answered_count+case when answered then 1 else 0 end;
   correct_count:=correct_count+case when correct then 1 else 0 end;
   response_text:=response_text||case when total>1 then E'\n\n' else '' end||'['||question_id||'] '||(q->>'prompt')||E'\n'||answer_text;
 end loop;
 if total=0 then raise exception 'This Spark accepts a written response instead.'; end if;
 if (select count(*) from jsonb_object_keys(p_answers))<>total then raise exception 'Answers do not match the published questions.'; end if;
 perform private.save_class_response_v1(p_assignment_id,response_text,p_expected_revision);
 update public.class_assignment_responses set answers=normalized,
 evaluation=jsonb_build_object('answered',answered_count,'total',total,'correct',correct_count,'automaticTotal',auto_count,
 'needsTeacherReview',auto_count<total,'isComplete',answered_count=total and correct_count=auto_count,'results',checks)
 where assignment_id=p_assignment_id and student_id=auth.uid() returning * into r;
 return to_jsonb(r);
end; $$;

create or replace function private.submit_student_spark_response(
    p_spark_id text,
    p_answers jsonb default '{}'::jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
    current_user_id uuid := auth.uid();
    student_grade integer;
    spark_row public.weekly_sparks;
    source_question jsonb;
    question_row jsonb;
    question_snapshot jsonb := '[]'::jsonb;
    normalized_answers jsonb := '{}'::jsonb;
    result_rows jsonb := '[]'::jsonb;
    seen_ids text[] := '{}'::text[];
    question_id text;
    question_type text;
    question_prompt text;
    question_options jsonb;
    question_index integer := 0;
    selected_option integer;
    correct_option integer;
    short_answer text;
    answered boolean;
    correct boolean;
    total_count integer := 0;
    answered_count integer := 0;
    correct_count integer := 0;
    response_complete boolean := false;
    saved_row public.student_spark_responses;
begin
    if current_user_id is null then
        raise exception 'You must be signed in.';
    end if;
    if jsonb_typeof(coalesce(p_answers, '{}'::jsonb)) <> 'object' then
        raise exception 'Spark answers must be an object.';
    end if;
    if octet_length(coalesce(p_answers, '{}'::jsonb)::text) > 16384 then
        raise exception 'Spark answers are too large.';
    end if;

    select profile.grade_level
    into student_grade
    from public.profiles profile
    where profile.user_id = current_user_id
      and profile.role = 'student';

    if student_grade is null then
        raise exception 'Only students can submit Spark responses.';
    end if;

    select spark.*
    into spark_row
    from public.weekly_sparks spark
    where spark.id = trim(coalesce(p_spark_id, ''))
      and spark.status = 'scheduled'
      and spark.scheduled_date <= ((now() at time zone 'America/Panama')::date)
      and (
          coalesce(array_length(spark.target_grades, 1), 0) = 0
          or spark.target_grades @> array[student_grade::text]
      );

    if spark_row.id is null then
        raise exception 'This Spark is not available to this student.';
    end if;
    if spark_row.check_mode = 'reading_only' then
        raise exception 'This Spark does not accept responses.';
    end if;

    if private.spark_has_grade_sets_v1(spark_row.grade_questions) then
        spark_row.questions := private.spark_questions_for_grade_v1(jsonb_build_object('gradeQuestions',spark_row.grade_questions),student_grade::text);
        spark_row.grade_questions := '{}'::jsonb;
        spark_row.question := '';
    end if;
    if jsonb_array_length(spark_row.questions) > 0 then
        for source_question in
            select entry.value
            from jsonb_array_elements(spark_row.questions) with ordinality entry(value, position)
            order by entry.position
            limit 3
        loop
            question_index := question_index + 1;
            question_id := regexp_replace(trim(coalesce(source_question ->> 'id', '')), '[^a-zA-Z0-9_-]', '-', 'g');
            if question_id = '' or question_id = any(seen_ids) then
                question_id := 'q' || question_index::text;
            end if;
            seen_ids := array_append(seen_ids, question_id);
            question_type := case
                when source_question ->> 'type' = 'multiple_choice' then 'multiple_choice'
                else 'short_text'
            end;
            question_prompt := trim(coalesce(source_question ->> 'prompt', ''));
            if question_prompt = '' then
                continue;
            end if;

            if question_type = 'multiple_choice' then
                select coalesce(jsonb_agg(to_jsonb(option_text) order by position), '[]'::jsonb)
                into question_options
                from (
                    select left(trim(option.value #>> '{}'), 240) as option_text, option.position
                    from jsonb_array_elements(
                        case when jsonb_typeof(source_question -> 'options') = 'array'
                            then source_question -> 'options' else '[]'::jsonb end
                    ) with ordinality option(value, position)
                    where trim(option.value #>> '{}') <> ''
                    order by option.position
                    limit 4
                ) normalized_options;
                begin
                    correct_option := coalesce((source_question ->> 'correctOption')::integer, 0);
                exception when invalid_text_representation or numeric_value_out_of_range then
                    correct_option := 0;
                end;
                if correct_option < 0 or correct_option >= jsonb_array_length(question_options) then
                    correct_option := 0;
                end if;
            else
                question_options := '[]'::jsonb;
                correct_option := 0;
            end if;

            question_snapshot := question_snapshot || jsonb_build_array(jsonb_build_object(
                'id', question_id,
                'type', question_type,
                'prompt', left(question_prompt, 1000),
                'options', question_options,
                'correctOption', correct_option
            ));
        end loop;
    else
        question_prompt := trim(coalesce(
            spark_row.grade_questions ->> student_grade::text,
            spark_row.question,
            ''
        ));
        if question_prompt <> '' then
            question_snapshot := jsonb_build_array(jsonb_build_object(
                'id', 'legacy-question',
                'type', 'short_text',
                'prompt', left(question_prompt, 1000),
                'options', '[]'::jsonb,
                'correctOption', 0
            ));
        end if;
    end if;

    if jsonb_array_length(question_snapshot) = 0 then
        raise exception 'This Spark has no questions for this student.';
    end if;

    for question_row in
        select entry.value
        from jsonb_array_elements(question_snapshot) with ordinality entry(value, position)
        order by entry.position
    loop
        question_id := question_row ->> 'id';
        question_type := question_row ->> 'type';
        answered := false;
        correct := false;

        if question_type = 'multiple_choice' then
            selected_option := null;
            if p_answers ? question_id and (p_answers ->> question_id) ~ '^-?[0-9]+$' then
                begin
                    selected_option := (p_answers ->> question_id)::integer;
                exception when invalid_text_representation or numeric_value_out_of_range then
                    selected_option := null;
                end;
            end if;
            answered := selected_option is not null
                and selected_option >= 0
                and selected_option < jsonb_array_length(question_row -> 'options');
            correct_option := coalesce((question_row ->> 'correctOption')::integer, 0);
            correct := answered and selected_option = correct_option;
            if answered then
                normalized_answers := normalized_answers || jsonb_build_object(question_id, selected_option);
            end if;
        else
            short_answer := left(trim(coalesce(p_answers ->> question_id, '')), 240);
            answered := char_length(short_answer) >= 12;
            correct := answered;
            if p_answers ? question_id then
                normalized_answers := normalized_answers || jsonb_build_object(question_id, short_answer);
            end if;
        end if;

        total_count := total_count + 1;
        answered_count := answered_count + case when answered then 1 else 0 end;
        correct_count := correct_count + case when correct then 1 else 0 end;
        result_rows := result_rows || jsonb_build_array(jsonb_build_object(
            'id', question_id,
            'answered', answered,
            'correct', correct
        ));
    end loop;

    response_complete := total_count > 0 and correct_count = total_count;

    insert into public.student_spark_responses (
        user_id, spark_id, answers, question_snapshot, evaluation,
        is_complete, completed_at, updated_at
    ) values (
        current_user_id,
        spark_row.id,
        normalized_answers,
        question_snapshot,
        jsonb_build_object(
            'total', total_count,
            'answered', answered_count,
            'correct', correct_count,
            'isComplete', response_complete,
            'results', result_rows
        ),
        response_complete,
        case when response_complete then now() else null end,
        now()
    )
    on conflict (user_id, spark_id) do update set
        answers = excluded.answers,
        question_snapshot = excluded.question_snapshot,
        evaluation = excluded.evaluation,
        is_complete = excluded.is_complete,
        completed_at = case
            when excluded.is_complete then coalesce(public.student_spark_responses.completed_at, now())
            else null
        end,
        updated_at = now()
    returning * into saved_row;

    return jsonb_build_object(
        'version', 2,
        'sparkId', saved_row.spark_id,
        'answers', saved_row.answers,
        'questionSnapshot', saved_row.question_snapshot,
        'evaluation', saved_row.evaluation,
        'isComplete', saved_row.is_complete,
        'completedAt', saved_row.completed_at,
        'createdAt', saved_row.created_at,
        'updatedAt', saved_row.updated_at
    );
end;
$$;

notify pgrst,'reload schema';

commit;
