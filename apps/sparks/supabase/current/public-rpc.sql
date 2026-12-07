-- Generated with scripts/check-database-function-contracts.mjs --write.
-- Reference for the effective functions. Apply changes through migrations.

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.accept_class_invitation_v1(p_invitation_id uuid)
 RETURNS uuid
 LANGUAGE sql
 SET search_path TO ''
AS $function$ select private.accept_class_invitation_v1(p_invitation_id); $function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.accept_school_invitation_v1(p_invitation_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$ select private.accept_school_invitation_v1(p_invitation_id); $function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.accept_student_gift_coins_v2(p_event_id text, p_client_id text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$
    select private.accept_student_gift_coins_v2(p_event_id, p_client_id);
$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.apply_vocabulary_change_v1(p_school_id uuid, p_material_id text, p_request jsonb, p_preview_token text, p_request_key uuid)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$select private.apply_vocabulary_change_v1(p_school_id,p_material_id,p_request,p_preview_token,p_request_key);$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.assignment_results_v1(p_assignment_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$select private.assignment_results_v1(p_assignment_id);$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.assignment_student_feedback_v1(p_school_id uuid, p_assignment_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$select private.assignment_student_feedback_v1(p_school_id,p_assignment_id);$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.audit_vocabulary_publications_v1(p_school_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$select private.audit_vocabulary_publications_v1(p_school_id);$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.check_class_spark_owned_v1(p_expected_user_id uuid, p_assignment_id uuid, p_answers jsonb, p_expected_revision integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
    if auth.uid() is null or auth.uid() is distinct from p_expected_user_id then
        raise exception 'The authenticated student does not own these answers.' using errcode = '42501';
    end if;
    return private.check_class_spark_v1(p_assignment_id, p_answers, p_expected_revision);
end;
$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.check_class_spark_v1(p_assignment_id uuid, p_answers jsonb, p_expected_revision integer)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$ select private.check_class_spark_v1(p_assignment_id,p_answers,p_expected_revision); $function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.claim_student_learning_attempt_owned_v1(p_expected_user_id uuid, p_operation_id uuid, p_payload text)
 RETURNS jsonb
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO ''
 SET statement_timeout TO '30s'
AS $function$ select private.learning_claim_v1(p_expected_user_id,p_operation_id,p_payload); $function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.claim_student_welcome_bonus_v2(p_event_id text, p_client_id text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$
    select private.claim_student_welcome_bonus_v2(p_event_id, p_client_id);
$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.class_roster_v1(p_class_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$ select private.class_roster_v1(p_class_id); $function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.create_school_v1(p_name text, p_timezone text, p_admin_user_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$ select private.create_school_v1(p_name,p_timezone,p_admin_user_id); $function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.create_school_with_admin_invitation_v1(p_name text, p_timezone text, p_admin_email text, p_request_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$select private.create_school_with_admin_invitation_v1(p_name,p_timezone,p_admin_email,p_request_id);$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.create_teaching_class_v1(p_school_id uuid, p_subject_id uuid, p_name text, p_school_year integer)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$select private.create_teaching_class_v1(p_school_id,p_subject_id,p_name,p_school_year);$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.ensure_allowlisted_teacher_profile()
 RETURNS profiles
 LANGUAGE sql
 SET search_path TO 'public', 'private', 'extensions'
AS $function$
    select private.ensure_allowlisted_teacher_profile();
$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.finish_student_learning_reading_owned_v1(p_expected_user_id uuid, p_operation_id uuid, p_payload text)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
 SET statement_timeout TO '30s'
AS $function$select private.finish_learning_reading_v1(p_expected_user_id,p_operation_id,p_payload);$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.get_class_teachers_v1(p_class_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$select private.get_class_teachers_v1(p_class_id);$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.get_learning_leaderboard_owned_v1(p_expected_user_id uuid, p_payload text)
 RETURNS jsonb
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$ select private.learning_board_owned_v1(p_expected_user_id,p_payload); $function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.get_own_arcade_time_v1()
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$ select private.get_own_arcade_time_v1(); $function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.get_own_student_progress_summary_v2()
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
    select jsonb_build_object(
        'userId', summary.user_id,
        'totalXp', summary.total_xp,
        'coins', summary.coins,
        'coinData', private.student_wallet_coin_data_v1(summary),
        'version', summary.version,
        'updatedAt', summary.updated_at
    )
    from public.student_progress_summary summary
    where summary.user_id = (select auth.uid());
$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.get_own_student_progress_v2()
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$
    select private.get_own_student_progress_v2();
$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.get_school_settings_v1(p_school_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$ select private.get_school_settings_v1(p_school_id); $function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.get_student_learning_result_owned_v1(p_expected_user_id uuid, p_payload text)
 RETURNS jsonb
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$ select private.learning_student_read_v1(p_expected_user_id,p_payload); $function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.get_student_progress_school_v3(p_school_id uuid, p_user_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$select private.get_student_progress_school_v3(p_school_id,p_user_id);$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.get_student_progress_v3(p_user_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$ select private.get_student_progress_v3(p_user_id); $function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.get_students_progress_by_ids_school_v1(p_school_id uuid, p_user_ids uuid[])
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$select private.get_students_progress_by_ids_school_v1(p_school_id,p_user_ids);$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.get_teacher_dashboard_analytics_school_v1(p_school_id uuid, p_grade integer DEFAULT NULL::integer)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$select private.get_teacher_dashboard_analytics_school_v1(p_school_id,p_grade);$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.get_teacher_learning_results_owned_v1(p_expected_user_id uuid, p_payload text)
 RETURNS jsonb
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$ select private.learning_teacher_read_v1(p_expected_user_id,p_payload); $function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.invite_class_student_v1(p_class_id uuid, p_email text)
 RETURNS void
 LANGUAGE sql
 SET search_path TO ''
AS $function$ select private.invite_class_student_v1(p_class_id, p_email); $function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.invite_class_students_v1(p_class_id uuid, p_emails text[])
 RETURNS integer
 LANGUAGE sql
 SET search_path TO ''
AS $function$select private.invite_class_students_v1(p_class_id,p_emails);$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.invite_school_member_v1(p_school_id uuid, p_email text, p_roles text[])
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$ select private.invite_school_member_v1(p_school_id,p_email,p_roles); $function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.list_class_invitations_v1(p_class_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$select private.list_class_invitations_v1(p_class_id);$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.list_platform_admins_v1()
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$ select private.list_platform_admins_v1(); $function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.list_school_audit_v1(p_school_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$ select private.list_school_audit_v1(p_school_id); $function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.list_school_invitations_v1(p_school_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$ select private.list_school_invitations_v1(p_school_id); $function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.list_school_members_page_v1(p_school_id uuid, p_search text DEFAULT ''::text, p_limit integer DEFAULT 25, p_offset integer DEFAULT 0)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$ select private.list_school_members_page_v1(p_school_id,p_search,p_limit,p_offset); $function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.list_school_members_v1(p_school_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$ select private.list_school_members_v1(p_school_id); $function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.list_school_years_v1(p_school_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$select private.list_school_years_v1(p_school_id);$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.list_student_identity_roster_by_ids_school_owned_v1(p_expected_user_id uuid, p_school_id uuid, p_user_ids uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
begin
    if auth.uid() is null or auth.uid() is distinct from p_expected_user_id then
        raise exception 'The authenticated teacher does not own this profile export.' using errcode='42501';
    end if;
    return private.list_student_identity_roster_by_ids_school_v1(p_school_id,p_user_ids);
end;
$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.list_student_identity_roster_school_v1(p_school_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$select private.list_student_identity_roster_school_v1(p_school_id);$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.list_student_progress_summaries_school_v1(p_school_id uuid, p_limit integer DEFAULT 100, p_offset integer DEFAULT 0, p_grade integer DEFAULT NULL::integer, p_section text DEFAULT NULL::text, p_search text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$select private.list_student_progress_summaries_school_v1(p_school_id,p_limit,p_offset,p_grade,p_section,p_search);$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.list_student_roster_filters_school_v1(p_school_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$select private.list_student_roster_filters_school_v1(p_school_id);$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.list_teaching_classes_v1(p_school_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$select private.list_teaching_classes_v1(p_school_id);$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.list_vocabulary_metadata_school_v1(p_school_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$select private.list_vocabulary_metadata_school_v1(p_school_id);$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.list_word_hunt_reviews_school_v1(p_school_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$select private.list_word_hunt_reviews_school_v1(p_school_id);$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.my_class_invitations_v1()
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$ select private.my_class_invitations_v1(); $function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.my_class_vocabulary_grades_v1(p_school_id uuid, p_class_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$select private.my_class_vocabulary_grades_v1(p_school_id,p_class_id);$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.my_school_access_v1()
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$ select private.my_school_access_v1(); $function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.my_school_invitations_v1()
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$ select private.my_school_invitations_v1(); $function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.my_teaching_classes_v1()
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$ select private.my_teaching_classes_v1(); $function$;

-- Owner: postgres | ACL: anon=X/postgres, authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.ornament_catalog()
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$ select ornament_gallery.catalog() $function$;

-- Owner: postgres | ACL: anon=X/postgres, authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.ornament_claim(model_id text, class_key uuid, student_name text, model_title text, public_credit text)
 RETURNS void
 LANGUAGE sql
 SET search_path TO ''
AS $function$ select ornament_gallery.claim_model($1,$2,$3,$4,$5) $function$;

-- Owner: postgres | ACL: anon=X/postgres, authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.ornament_my_ratings(voter_id uuid, teacher_key uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$ select ornament_gallery.my_ratings($1,$2) $function$;

-- Owner: postgres | ACL: anon=X/postgres, authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.ornament_rate(model_id text, asset_key text, voter_id uuid, rating integer, teacher_key uuid DEFAULT NULL::uuid)
 RETURNS void
 LANGUAGE sql
 SET search_path TO ''
AS $function$ select ornament_gallery.rate($1,$2,$3,$4,$5) $function$;

-- Owner: postgres | ACL: anon=X/postgres, authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.ornament_results()
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$ select ornament_gallery.results() $function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.prepare_student_learning_task_owned_v1(p_expected_user_id uuid, p_operation_id uuid, p_payload text)
 RETURNS jsonb
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$ select private.learning_prepare_v1(p_expected_user_id,p_operation_id,p_payload); $function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.preview_vocabulary_change_v1(p_school_id uuid, p_material_id text, p_request jsonb)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$select private.preview_vocabulary_change_v1(p_school_id,p_material_id,p_request);$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.publish_class_material_v1(p_class_ids uuid[], p_kind text, p_material_id text, p_release_at timestamp with time zone, p_publication_key uuid, p_due_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_close_at timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$ select private.publish_class_material_v1(p_class_ids,p_kind,p_material_id,p_release_at,p_publication_key,p_due_at,p_close_at); $function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.publish_class_material_v2(p_class_ids uuid[], p_kind text, p_material_id text, p_release_at timestamp with time zone, p_publication_key uuid, p_expected_revision integer, p_due_at timestamp with time zone DEFAULT NULL::timestamp with time zone, p_close_at timestamp with time zone DEFAULT NULL::timestamp with time zone)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$ select private.publish_class_material_v2(p_class_ids,p_kind,p_material_id,p_release_at,p_publication_key,p_expected_revision,p_due_at,p_close_at); $function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.read_class_assignment_v1(p_assignment_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$ select private.read_class_assignment_v1(p_assignment_id); $function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.read_class_writing_drafts_owned_v1(p_expected_user_id uuid, p_assignment_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$
    select private.read_class_writing_drafts_owned_v1(p_expected_user_id,p_assignment_id);
$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.read_student_learning_reading_draft_owned_v1(p_expected_user_id uuid, p_attempt_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$select private.read_learning_reading_draft_v1(p_expected_user_id,p_attempt_id);$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.read_student_unit_draft_owned_v1(p_expected_user_id uuid, p_unit_key text)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$
    select private.read_unit_draft_v1(p_expected_user_id,p_unit_key);
$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.read_versioned_activity_progress_owned_v1(p_expected_user_id uuid, p_attempt_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$
 select private.read_versioned_activity_progress_owned_v1(p_expected_user_id,p_attempt_id);
$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.recover_student_arcade_minute_owned_v1(p_expected_user_id uuid, p_event_id text, p_game_id text, p_client_id text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
    if auth.uid() is null or auth.uid() is distinct from p_expected_user_id then
        raise exception 'The authenticated student does not own this Arcade receipt.' using errcode='42501';
    end if;
    return private.recover_student_arcade_minute_v1(p_event_id,p_game_id,p_client_id);
end;
$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.remove_class_student_v1(p_class_id uuid, p_student_id uuid)
 RETURNS void
 LANGUAGE sql
 SET search_path TO ''
AS $function$ select private.remove_class_student_v1(p_class_id, p_student_id); $function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.replace_initial_school_admin_invitation_v1(p_school_id uuid, p_email text)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$select private.replace_initial_school_admin_invitation_v1(p_school_id,p_email);$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.report_student_activity_time_v1(p_attempt_id uuid, p_active_seconds integer)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$
    select private.report_student_activity_time_v1(p_attempt_id, p_active_seconds);
$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.resolve_student_unit_draft_owned_v1(p_expected_user_id uuid, p_unit_key text, p_edit_id uuid, p_expected_revision bigint, p_choice text)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$
    select private.resolve_unit_draft_v1(p_expected_user_id,p_unit_key,p_edit_id,p_expected_revision,p_choice);
$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.revoke_class_invitation_v1(p_invitation_id uuid)
 RETURNS void
 LANGUAGE sql
 SET search_path TO ''
AS $function$select private.revoke_class_invitation_v1(p_invitation_id);$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.revoke_school_invitation_v1(p_invitation_id uuid)
 RETURNS void
 LANGUAGE sql
 SET search_path TO ''
AS $function$ select private.revoke_school_invitation_v1(p_invitation_id); $function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.save_class_response_owned_v1(p_expected_user_id uuid, p_assignment_id uuid, p_response text, p_expected_revision integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
    if auth.uid() is null or auth.uid() is distinct from p_expected_user_id then
        raise exception 'The authenticated student does not own this response.' using errcode = '42501';
    end if;
    return private.save_class_response_v1(p_assignment_id, p_response, p_expected_revision);
end;
$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.save_class_response_v1(p_assignment_id uuid, p_response text, p_expected_revision integer)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$ select private.save_class_response_v1(p_assignment_id,p_response,p_expected_revision); $function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.save_class_writing_draft_owned_v1(p_expected_user_id uuid, p_assignment_id uuid, p_writer_id uuid, p_version bigint, p_edit_id uuid, p_answers jsonb, p_seen jsonb, p_response_revision integer, p_resolve boolean)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$
    select private.save_class_writing_draft_owned_v1(p_expected_user_id,p_assignment_id,p_writer_id,p_version,p_edit_id,p_answers,p_seen,p_response_revision,p_resolve);
$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.save_library_topics_v1(p_school_id uuid, p_kind text, p_material_id text, p_topics text[], p_expected_revision integer)
 RETURNS library_material_topics
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
    result public.library_material_topics;
    material_school uuid;
    topic text;
begin
    if private.can_edit_school_library(p_school_id) is not true then
        raise exception 'School library unavailable.' using errcode='42501';
    end if;
    if p_kind = 'vocabulary' then
        select school_id into material_school from public.vocabularies where id=p_material_id for share;
    elsif p_kind = 'spark' then
        select school_id into material_school from public.weekly_sparks where id=p_material_id for share;
    else
        raise exception 'Unsupported material type.' using errcode='22023';
    end if;
    if material_school is null or material_school is distinct from p_school_id then
        raise exception 'Material unavailable.' using errcode='42501';
    end if;
    if p_topics is null or cardinality(p_topics)>12 or p_expected_revision is null or p_expected_revision<0 then
        raise exception 'Choose up to 12 topics.' using errcode='22023';
    end if;
    foreach topic in array p_topics loop
        if topic is null or topic <> btrim(topic) or length(topic) not between 1 and 60 then
            raise exception 'Topics must contain 1 to 60 characters.' using errcode='22023';
        end if;
    end loop;
    if (select count(distinct lower(value)) from unnest(p_topics) value) <> cardinality(p_topics) then
        raise exception 'Remove duplicate topics.' using errcode='22023';
    end if;
    perform pg_advisory_xact_lock(hashtextextended(p_school_id::text||':'||p_kind||':'||p_material_id,0));
    select * into result from public.library_material_topics
        where school_id=p_school_id and case when p_kind='vocabulary' then vocabulary_id=p_material_id else spark_id=p_material_id end
        for update;
    if coalesce(result.revision,0) <> p_expected_revision then
        raise exception 'Topics changed elsewhere. Reopen Topics and try again.' using errcode='40001';
    end if;
    if result.id is null then
        insert into public.library_material_topics(school_id,vocabulary_id,spark_id,topics)
        values(p_school_id,case when p_kind='vocabulary' then p_material_id end,
            case when p_kind='spark' then p_material_id end,p_topics) returning * into result;
    else
        update public.library_material_topics set topics=p_topics,revision=revision+1 where id=result.id returning * into result;
    end if;
    return result;
end;
$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.save_student_assignment_feedback_v1(p_school_id uuid, p_assignment_id uuid, p_student_id uuid, p_activity_type text, p_note text, p_review_status text, p_response_revision integer, p_expected_revision integer)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$
 select private.save_student_assignment_feedback_v1(p_school_id,p_assignment_id,p_student_id,p_activity_type,p_note,p_review_status,p_response_revision,p_expected_revision);
$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.save_student_learning_checkpoint_owned_v1(p_expected_user_id uuid, p_operation_id uuid, p_payload text)
 RETURNS jsonb
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO ''
 SET statement_timeout TO '30s'
AS $function$ select private.learning_checkpoint_v1(p_expected_user_id,p_operation_id,p_payload); $function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.save_student_learning_reading_draft_owned_v1(p_expected_user_id uuid, p_operation_id uuid, p_payload text)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
 SET statement_timeout TO '30s'
AS $function$select private.save_learning_reading_draft_v1(p_expected_user_id,p_operation_id,p_payload);$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.save_student_learning_writing_owned_v1(p_expected_user_id uuid, p_operation_id uuid, p_payload text)
 RETURNS jsonb
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO ''
 SET statement_timeout TO '30s'
AS $function$select private.legacy_reading_writing_v1(p_expected_user_id,p_operation_id,p_payload);$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.save_student_unit_draft_owned_v1(p_expected_user_id uuid, p_unit_key text, p_expected_revision bigint, p_edit_id uuid, p_work jsonb)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$
    select private.save_unit_draft_v1(p_expected_user_id,p_unit_key,p_expected_revision,p_edit_id,p_work);
$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.save_teacher_learning_settings_owned_v1(p_expected_user_id uuid, p_operation_id uuid, p_payload text)
 RETURNS jsonb
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$ select private.learning_publish_v1(p_expected_user_id,p_operation_id,p_payload); $function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.save_teacher_learning_target_owned_v1(p_expected_user_id uuid, p_operation_id uuid, p_payload text)
 RETURNS jsonb
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$ select private.learning_target_v1(p_expected_user_id,p_operation_id,p_payload); $function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.save_teacher_quiz_draft_v1(p_school_id uuid, p_quiz_id text, p_draft jsonb, p_expected_revision integer)
 RETURNS teacher_quiz_drafts
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.save_versioned_activity_progress_owned_v1(p_expected_user_id uuid, p_base_revision integer, p_payload jsonb, p_predecessor jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$
 select private.save_versioned_activity_progress_owned_v1(p_expected_user_id,p_base_revision,p_payload,p_predecessor);
$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.save_vocabulary_revision_v1(p_school_id uuid, p_id text, p_payload jsonb, p_expected_revision integer, p_request_key uuid)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$select private.save_vocabulary_revision_v1(p_school_id,p_id,p_payload,p_expected_revision,p_request_key);$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.set_class_teacher_v1(p_class_id uuid, p_teacher_id uuid, p_active boolean)
 RETURNS void
 LANGUAGE sql
 SET search_path TO ''
AS $function$select private.set_class_teacher_v1(p_class_id,p_teacher_id,p_active);$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.set_platform_admin_v1(p_user_id uuid, p_active boolean)
 RETURNS void
 LANGUAGE sql
 SET search_path TO ''
AS $function$ select private.set_platform_admin_v1(p_user_id,p_active); $function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.set_school_active_v1(p_school_id uuid, p_active boolean)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$ select private.set_school_active_v1(p_school_id,p_active); $function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.set_school_member_v1(p_school_id uuid, p_user_id uuid, p_roles text[], p_active boolean DEFAULT true, p_grade text DEFAULT NULL::text, p_section text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$ select private.set_school_member_v1(p_school_id,p_user_id,p_roles,p_active,p_grade,p_section); $function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.set_school_setting_owned_v1(p_expected_user_id uuid, p_school_id uuid, p_key text, p_value jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
    if auth.uid() is null or auth.uid() is distinct from p_expected_user_id then
        raise exception 'The authenticated account does not own this settings request.' using errcode = '42501';
    end if;
    return private.set_school_setting_v1(p_school_id, p_key, p_value);
end;
$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.set_school_setting_v1(p_school_id uuid, p_key text, p_value jsonb)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$ select private.set_school_setting_v1(p_school_id,p_key,p_value); $function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.set_school_settings_v1(p_school_id uuid, p_settings jsonb)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$ select private.set_school_settings_v1(p_school_id,p_settings); $function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.set_school_year_owned_v1(p_expected_user_id uuid, p_school_id uuid, p_year integer, p_label text, p_archived boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
    if auth.uid() is null or auth.uid() is distinct from p_expected_user_id then
        raise exception 'The authenticated account does not own this settings request.' using errcode = '42501';
    end if;
    return private.set_school_year_v1(p_school_id, p_year, p_label, p_archived);
end;
$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.set_school_year_v1(p_school_id uuid, p_year integer, p_label text, p_archived boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$select private.set_school_year_v1(p_school_id,p_year,p_label,p_archived);$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.set_student_activity_late_override_v1(p_attempt_id uuid, p_excused boolean, p_reason text DEFAULT ''::text)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$
    select private.set_student_activity_late_override_v1(p_attempt_id, p_excused, p_reason);
$function$;

-- Owner: postgres | ACL: =X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.set_updated_at()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public', 'pg_temp'
AS $function$
begin
    new.updated_at = now();
    return new;
end;
$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.spend_student_coins_v2(p_event_id text, p_amount integer, p_source text DEFAULT 'game'::text, p_description text DEFAULT 'Spent on game'::text, p_client_id text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$
    select private.spend_student_coins_v2(p_event_id, p_amount, p_source, p_description, p_client_id);
$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.start_student_activity_attempt(p_unit_key text, p_vocabulary_id text, p_activity_type text)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO 'public', 'private', 'extensions'
AS $function$
    select private.start_student_activity_attempt(p_unit_key, p_vocabulary_id, p_activity_type);
$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.start_student_activity_attempt_owned_v1(p_expected_user_id uuid, p_unit_key text, p_vocabulary_id text, p_activity_type text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
    if auth.uid() is null or auth.uid() is distinct from p_expected_user_id then
        raise exception 'The authenticated student does not own this activity attempt.' using errcode = '42501';
    end if;
    return private.start_student_activity_attempt(p_unit_key, p_vocabulary_id, p_activity_type);
end;
$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.start_student_arcade_minute_owned_v1(p_expected_user_id uuid, p_event_id text, p_game_id text, p_client_id text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
    if auth.uid() is null or auth.uid() is distinct from p_expected_user_id then
        raise exception 'The authenticated student does not own this Arcade purchase.' using errcode = '42501';
    end if;
    return private.start_student_arcade_minute_v1(p_event_id, p_game_id, p_client_id);
end;
$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.start_student_arcade_minute_v1(p_event_id text, p_game_id text, p_client_id text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$ select private.start_student_arcade_minute_v1(p_event_id, p_game_id, p_client_id); $function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.start_versioned_activity_progress_owned_v1(p_expected_user_id uuid, p_unit_key text, p_vocabulary_id text, p_activity_type text)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$
 select private.start_versioned_activity_progress_owned_v1(p_expected_user_id,p_unit_key,p_vocabulary_id,p_activity_type);
$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.student_feedback_history_v1(p_school_id uuid, p_assignment_id uuid, p_student_id uuid, p_activity_type text, p_offset integer DEFAULT 0)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$select private.student_feedback_history_v1(p_school_id,p_assignment_id,p_student_id,p_activity_type,p_offset);$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.submit_student_activity_progress_owned_v1(p_expected_user_id uuid, p_event_id text, p_unit_key text, p_unit_context jsonb, p_activity_type text, p_score numeric, p_is_complete boolean DEFAULT false, p_is_finished boolean DEFAULT false, p_details jsonb DEFAULT '{}'::jsonb, p_metrics jsonb DEFAULT '{}'::jsonb, p_state_snapshot jsonb DEFAULT NULL::jsonb, p_activity_settings jsonb DEFAULT '{}'::jsonb, p_client_id text DEFAULT NULL::text, p_is_required boolean DEFAULT false, p_attempt_id text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
    if auth.uid() is null or p_expected_user_id is null
       or auth.uid() <> p_expected_user_id then
        raise exception 'Offline activity owner does not match the authenticated student.'
            using errcode = '42501';
    end if;

    return private.submit_student_activity_progress_v3(
        p_event_id, p_unit_key, p_unit_context, p_activity_type, p_score,
        p_is_complete, p_is_finished, p_details, p_metrics, p_state_snapshot,
        p_activity_settings, p_client_id, p_is_required, p_attempt_id
    );
end;
$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.submit_student_activity_progress_v3(p_event_id text, p_unit_key text, p_unit_context jsonb, p_activity_type text, p_score numeric, p_is_complete boolean DEFAULT false, p_is_finished boolean DEFAULT false, p_details jsonb DEFAULT '{}'::jsonb, p_metrics jsonb DEFAULT '{}'::jsonb, p_state_snapshot jsonb DEFAULT NULL::jsonb, p_activity_settings jsonb DEFAULT '{}'::jsonb, p_client_id text DEFAULT NULL::text, p_is_required boolean DEFAULT false, p_attempt_id text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$
    select private.submit_student_activity_progress_v3(
        p_event_id, p_unit_key, p_unit_context, p_activity_type, p_score,
        p_is_complete, p_is_finished, p_details, p_metrics, p_state_snapshot,
        p_activity_settings, p_client_id, p_is_required, p_attempt_id
    );
$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.submit_student_game_score(p_game_id text, p_score numeric, p_metadata jsonb DEFAULT '{}'::jsonb)
 RETURNS scores
 LANGUAGE sql
 SET search_path TO 'public', 'private', 'extensions'
AS $function$
    select private.submit_student_game_score(p_game_id, p_score, p_metadata);
$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.submit_student_game_score_owned_v1(p_expected_user_id uuid, p_game_id text, p_score numeric, p_metadata jsonb DEFAULT '{}'::jsonb)
 RETURNS scores
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
    if auth.uid() is null or auth.uid() is distinct from p_expected_user_id then
        raise exception 'The authenticated student does not own this game score.' using errcode = '42501';
    end if;
    return private.submit_student_game_score(p_game_id, p_score, p_metadata);
end;
$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.submit_student_learning_result_owned_v1(p_expected_user_id uuid, p_operation_id uuid, p_payload text)
 RETURNS jsonb
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$ select private.learning_submit_v1(p_expected_user_id,p_operation_id,p_payload); $function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.sync_student_unit_work_owned_v1(p_expected_user_id uuid, p_event_id text, p_unit_key text, p_unit_context jsonb, p_work_patch jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
begin
    if auth.uid() is null or p_expected_user_id is null
       or auth.uid() <> p_expected_user_id then
        raise exception 'Offline work owner does not match the authenticated student.'
            using errcode = '42501';
    end if;

    return private.sync_student_unit_work_v2(
        p_event_id, p_unit_key, p_unit_context, p_work_patch
    );
end;
$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.sync_student_unit_work_v2(p_event_id text, p_unit_key text, p_unit_context jsonb, p_work_patch jsonb)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$
    select private.sync_student_unit_work_v2(
        p_event_id, p_unit_key, p_unit_context, p_work_patch
    );
$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.teacher_class_completion_board_v1(p_school_id uuid, p_class_id uuid, p_school_year integer, p_kind text DEFAULT 'all'::text, p_search text DEFAULT ''::text, p_release_from timestamp with time zone DEFAULT NULL::timestamp with time zone, p_release_to timestamp with time zone DEFAULT NULL::timestamp with time zone, p_student_offset integer DEFAULT 0, p_student_limit integer DEFAULT 50, p_assignment_offset integer DEFAULT 0, p_assignment_limit integer DEFAULT 10)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
 select private.teacher_class_completion_board_v1(p_school_id,p_class_id,p_school_year,p_kind,p_search,p_release_from,p_release_to,
  p_student_offset,p_student_limit,p_assignment_offset,p_assignment_limit);
$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.teacher_class_gradebook_v1(p_school_id uuid, p_class_id uuid, p_from date, p_to date)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$select private.teacher_class_gradebook_v1(p_school_id,p_class_id,p_from,p_to);$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.teacher_class_progress_v1(p_school_id uuid, p_class_id uuid, p_from date, p_to date)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
    select private.teacher_class_progress_v1(p_school_id,p_class_id,p_from,p_to);
$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.teacher_class_progress_v2(p_school_id uuid, p_class_id uuid, p_from date, p_to date, p_activity_type text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
    select private.teacher_class_progress_v2(p_school_id,p_class_id,p_from,p_to,p_activity_type);
$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.teacher_publish_vocabulary_grades_v1(p_school_id uuid, p_assignment_id uuid, p_expected_revision integer, p_expected_user_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$select private.teacher_publish_vocabulary_grades_v1(p_school_id,p_assignment_id,p_expected_revision,p_expected_user_id);$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.teacher_set_assignment_grading_v1(p_school_id uuid, p_assignment_id uuid, p_config jsonb, p_expected_revision integer, p_expected_user_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$select private.teacher_set_assignment_grading_v1(p_school_id,p_assignment_id,p_config,p_expected_revision,p_expected_user_id);$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.teacher_student_attempts_v1(p_school_id uuid, p_student_id uuid, p_assignment_id uuid, p_activity_type text, p_offset integer DEFAULT 0, p_limit integer DEFAULT 20)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
    select private.teacher_student_attempts_v1(p_school_id,p_student_id,p_assignment_id,p_activity_type,p_offset,p_limit);
$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.teacher_student_insight_v1(p_school_id uuid, p_student_id uuid, p_school_year integer)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$select private.teacher_student_insight_feedback_v1(p_school_id,p_student_id,p_school_year);$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.update_vocabulary_placements_school_v1(p_school_id uuid, p_updates jsonb)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$select private.update_vocabulary_placements_school_v1(p_school_id,p_updates);$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.vocabulary_publication_state_v1(p_school_id uuid, p_material_id text)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$select private.vocabulary_publication_state_v1(p_school_id,p_material_id);$function$;

-- Owner: postgres | ACL: authenticated=X/postgres, postgres=X/postgres
CREATE OR REPLACE FUNCTION public.withdraw_class_assignment_v1(p_assignment_id uuid)
 RETURNS void
 LANGUAGE sql
 SET search_path TO ''
AS $function$ select private.withdraw_class_assignment_v1(p_assignment_id); $function$;
