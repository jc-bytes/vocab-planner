// Explicit column projections for sparks.* PostgREST views (avoids SELECT * over-fetching).
export const VOCABULARY_VIEW_COLUMNS =
    'id,school_id,owner_id,teacher_subject_id,subject_slug,name,description,grades,topics,assigned_date,trimester,month,week,activity_settings,words,content_revision,archived_at,created_at,updated_at';

export const TEACHER_SUBJECT_VIEW_COLUMNS =
    'id,school_id,owner_id,slug,name,color,sort_order,archived,created_at,updated_at';

export const LIBRARY_TOPIC_VIEW_COLUMNS =
    'id,school_id,vocabulary_id,spark_id,topics,revision';

export const TEACHING_CLASS_VIEW_COLUMNS =
    'id,school_id,subject_id,owner_id,name,school_year,archived,created_at,updated_at';

export const CLASS_ASSIGNMENT_VIEW_COLUMNS =
    'id,school_id,class_id,owner_id,material_id,body_id,title,kind,release_at,due_at,close_at,withdrawn,grading_config,learning_config,publication_key,created_at,updated_at';

export const CLASS_ASSIGNMENT_RESPONSE_VIEW_COLUMNS =
    'id,assignment_id,student_id,revision,response,evaluation,submitted_at,updated_at';

export const WEEKLY_SPARK_VIEW_COLUMNS =
    'id,school_id,owner_id,teacher_subject_id,subject_slug,spark_type,title,spark_text,why_it_matters,question,grade_questions,check_mode,questions,target_grades,topics,source_title,source_url,scheduled_date,status,created_at,updated_at';

export const EXPORT_LOG_VIEW_COLUMNS =
    'id,school_id,teacher_id,data_types,student_count,format,filename,metadata,timestamp';

export const SCORE_VIEW_COLUMNS =
    'user_id,game_id,score,name,grade_level,metadata,timestamp,updated_at';
