begin;
set local lock_timeout = '2s';
-- Validate after releasing the preceding metadata lock so normal saves can continue.
alter table private.student_progress_event_receipts
    validate constraint student_progress_event_receipts_response_format;
commit;
