begin;
set local lock_timeout = '2s';

-- Protect new rows immediately. The following migration can then check existing
-- rows without blocking checkpoints for the duration of the scan.
alter table private.learning_result_evidence
    add constraint learning_evidence_bytes_match_payload
    check (canonical_bytes = convert_to(private.learning_json_canonical_v1(event::json), 'UTF8'))
    not valid;

commit;
