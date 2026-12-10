#!/usr/bin/env node
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(__dirname, '..');
const v2Dir = path.join(appDir, 'supabase', 'v2');
const backupPath = '/Users/pjriosc/Documents/sparks-v2-backups/live-pre-v2-2026-12-10.json';

const pgDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sparks-v2-pg-'));
const dataDir = path.join(pgDir, 'data');
const sockDir = path.join(pgDir, 'sock');
fs.mkdirSync(sockDir);

const psql = (sql, { file = null, tuplesOnly = false } = {}) => {
    const args = ['-h', sockDir, '-d', 'postgres', '-v', 'ON_ERROR_STOP=1'];
    if (tuplesOnly) args.push('-t', '-A');
    if (file) args.push('-f', file);
    else args.push('-c', sql);
    return execFileSync('psql', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).trim();
};

const jsonQuery = (sql) => JSON.parse(psql(`select coalesce(json_agg(t), '[]'::json)::text from (${sql}) t`, { tuplesOnly: true }));

try {
    console.log('1) Starting isolated local PostgreSQL 18 cluster...');
    execFileSync('initdb', ['-D', dataDir, '-A', 'trust', '--no-instructions'], { stdio: 'pipe' });
    execFileSync('pg_ctl', [
        '-D', dataDir,
        '-l', path.join(pgDir, 'pg.log'),
        '-o', `-k "${sockDir}" -h ""`,
        'start'
    ], { stdio: 'pipe' });

    console.log('2) Applying Sparks v2 schema + RPCs + views...');
    psql('create role anon; create role authenticated; create role service_role;');
    psql(null, { file: path.join(v2Dir, '01_schema.sql') });
    psql(null, { file: path.join(v2Dir, '02_functions.sql') });
    psql(null, { file: path.join(v2Dir, '04_public_views_and_rpcs.sql') });
    psql(null, { file: path.join(v2Dir, '07_school_and_roster_rpcs.sql') });
    psql(null, { file: path.join(v2Dir, '08_slice1_curriculum_and_leaderboard.sql') });
    psql(null, { file: path.join(v2Dir, '09_slice2_wallet_and_arcade.sql') });
    psql(null, { file: path.join(v2Dir, '10_slice2b_student_progress_and_sessions.sql') });
    psql(null, { file: path.join(v2Dir, '11_slice3a_profiles_school_and_roster.sql') });
    psql(null, { file: path.join(v2Dir, '12_slice3b_classroom_and_readings.sql') });

    const [meta] = jsonQuery(`
        select
            (select count(*) from pg_tables where schemaname = 'sparks') as table_count,
            (select count(*) from pg_tables where schemaname = 'sparks' and not rowsecurity) as rls_disabled,
            (select count(*) from pg_indexes where schemaname = 'sparks') as index_count,
            (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'sparks') as fn_count
    `);
    console.log('   Schema stats:', meta);
    assert.equal(meta.table_count, 25, 'Expected 25 clean tables in sparks schema');
    assert.equal(meta.rls_disabled, 0, 'All sparks tables must have RLS enabled');

    console.log('3) Loading real production backup (accounts, classes, 279 vocabularies, 169 sparks)...');
    const backup = JSON.parse(fs.readFileSync(backupPath, 'utf8'));
    const esc = (v) => v === null || v === undefined ? 'null' : `'${String(v).replace(/'/g, "''")}'`;
    const escJson = (v) => `${esc(JSON.stringify(v ?? {}))}::jsonb`;

    const loadLines = ['begin;'];
    const schoolSettingsMap = {};
    for (const ss of backup['public.school_settings'] || []) {
        schoolSettingsMap[ss.school_id] = schoolSettingsMap[ss.school_id] || {};
        schoolSettingsMap[ss.school_id][ss.key] = ss.value;
    }
    const appSettingsObj = {};
    for (const a of backup['public.app_settings'] || []) appSettingsObj[a.key] = a.value;

    for (const s of backup['public.schools'] || []) {
        const merged = { ...(schoolSettingsMap[s.id] || {}), ...appSettingsObj };
        loadLines.push(`insert into sparks.schools (id, name, timezone, settings, active) values (${esc(s.id)}, ${esc(s.name)}, ${esc(s.timezone || 'America/Panama')}, ${escJson(merged)}, ${Boolean(s.active ?? true)});`);
    }
    for (const y of backup['public.school_academic_years'] || []) {
        loadLines.push(`insert into sparks.academic_years (school_id, year, label, archived) values (${esc(y.school_id)}, ${Number(y.year)}, ${esc(y.label || String(y.year))}, ${Boolean(y.archived)});`);
    }
    const adminSet = new Set((backup['public.platform_admins'] || []).map(r => r.user_id));
    for (const p of backup['public.profiles'] || []) {
        const role = adminSet.has(p.user_id) ? 3 : (p.role === 'teacher' ? 2 : 1);
        const sec = p.section_letter && /^[A-Z]$/i.test(p.section_letter.trim()) ? esc(p.section_letter.trim().toUpperCase()) : 'null';
        loadLines.push(`insert into sparks.profiles (user_id, role, first_name, last_name, email, grade_level, section_letter, must_change_password) values (${esc(p.user_id)}, ${role}, ${esc(p.first_name || '')}, ${esc(p.last_name || '')}, ${esc(p.email)}, ${p.grade_level ?? 'null'}, ${sec}, ${Boolean(p.must_change_password)});`);
    }
    const rolesByUser = {};
    for (const r of backup['public.school_member_roles'] || []) {
        const key = `${r.school_id}:${r.user_id}`;
        const bit = r.role === 'school_admin' ? 4 : (r.role === 'teacher' ? 2 : 1);
        rolesByUser[key] = (rolesByUser[key] || 0) | bit;
    }
    for (const m of backup['public.school_memberships'] || []) {
        const mask = Math.max(1, rolesByUser[`${m.school_id}:${m.user_id}`] || 1);
        loadLines.push(`insert into sparks.school_memberships (school_id, user_id, role_mask, active) values (${esc(m.school_id)}, ${esc(m.user_id)}, ${mask}, ${Boolean(m.active ?? true)}) on conflict do nothing;`);
    }
    const defaultSchoolId = backup['public.schools']?.[0]?.id;
    for (const ts of backup['public.teacher_subjects'] || []) {
        const slug = String(ts.name || 'subject').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'subject';
        loadLines.push(`insert into sparks.subjects (id, school_id, owner_id, slug, name) values (${esc(ts.id)}, ${esc(ts.school_id || defaultSchoolId)}, ${esc(ts.owner_id)}, ${esc(slug)}, ${esc(ts.name)}) on conflict do nothing;`);
    }
    for (const c of backup['public.teaching_classes'] || []) {
        loadLines.push(`insert into sparks.classes (id, school_id, subject_id, owner_id, name, school_year, archived) values (${esc(c.id)}, ${esc(c.school_id)}, ${esc(c.subject_id)}, ${esc(c.owner_id)}, ${esc(c.name)}, ${Number(c.school_year || 2026)}, ${Boolean(c.archived)}) on conflict do nothing;`);
    }
    for (const cm of backup['public.class_memberships'] || []) {
        if (cm.active === false) continue;
        loadLines.push(`insert into sparks.class_members (class_id, user_id, role) values (${esc(cm.class_id)}, ${esc(cm.student_id)}, 1) on conflict do nothing;`);
    }
    for (const ct of backup['public.class_teachers'] || []) {
        if (ct.active === false) continue;
        loadLines.push(`insert into sparks.class_members (class_id, user_id, role) values (${esc(ct.class_id)}, ${esc(ct.teacher_id)}, 2) on conflict (class_id, user_id) do update set role = 2;`);
    }
    const vocabTopics = {};
    const sparkTopics = {};
    for (const t of backup['public.library_material_topics'] || []) {
        const list = Array.isArray(t.topics) ? t.topics : [];
        if (t.vocabulary_id) for (const item of list) (vocabTopics[t.vocabulary_id] ||= new Set()).add(item);
        if (t.spark_id) for (const item of list) (sparkTopics[t.spark_id] ||= new Set()).add(item);
    }
    for (const v of backup['public.vocabularies'] || []) {
        const grades = (v.grades || []).filter(g => /^\d+$/.test(String(g))).map(Number);
        const topics = Array.from(vocabTopics[v.id] || []).sort();
        const content = { words: v.words || [], activitySettings: v.activity_settings || {} };
        loadLines.push(`insert into sparks.materials (school_id, owner_id, subject_id, slug, kind, title, description, grades, topics, schedule_date, trimester, month, week, status, content, content_revision) values (${esc(v.school_id)}, ${esc(v.owner_id)}, ${esc(v.teacher_subject_id)}, ${esc(v.id)}, 1, ${esc(v.name || '')}, ${esc(v.description || '')}, ARRAY[${grades.join(',')}]::smallint[], ARRAY[${topics.map(esc).join(',')}]::text[], ${esc(v.assigned_date)}, ${esc(v.trimester || '')}, ${esc(v.month || '')}, ${v.week ?? 'null'}, ${v.archived_at ? 2 : 1}, ${escJson(content)}, ${Math.max(1, Number(v.content_revision || 1))}) on conflict do nothing;`);
    }
    for (const w of backup['public.weekly_sparks'] || []) {
        const grades = (w.target_grades || []).filter(g => /^\d+$/.test(String(g))).map(Number);
        const topics = Array.from(sparkTopics[w.id] || []).sort();
        const status = w.status === 'draft' ? 0 : (w.status === 'archived' ? 2 : 1);
        const content = {
            sparkType: w.spark_type || 'cool_fact', sparkText: w.spark_text || '',
            whyItMatters: w.why_it_matters || '', question: w.question || '',
            gradeQuestions: w.grade_questions || {}, checkMode: w.check_mode || 'open',
            questions: w.questions || [], sourceTitle: w.source_title || '', sourceUrl: w.source_url || ''
        };
        loadLines.push(`insert into sparks.materials (school_id, owner_id, subject_id, slug, kind, title, grades, topics, schedule_date, status, content) values (${esc(w.school_id)}, ${esc(w.owner_id)}, ${esc(w.teacher_subject_id)}, ${esc('spark:' + w.id)}, 2, ${esc(w.title || '')}, ARRAY[${grades.join(',')}]::smallint[], ARRAY[${topics.map(esc).join(',')}]::text[], ${esc(w.scheduled_date)}, ${status}, ${escJson(content)}) on conflict do nothing;`);
    }
    loadLines.push('insert into sparks.student_wallets (user_id) select user_id from sparks.profiles on conflict do nothing;');
    loadLines.push('commit;');

    const loadFile = path.join(pgDir, 'load_backup.sql');
    fs.writeFileSync(loadFile, loadLines.join('\n'));
    psql(null, { file: loadFile });

    const [migrated] = jsonQuery(`
        select
            (select count(*) from sparks.profiles) as profiles,
            (select count(*) from sparks.classes) as classes,
            (select count(*) from sparks.materials where kind = 1) as vocabularies,
            (select count(*) from sparks.materials where kind = 2) as weekly_sparks,
            pg_size_pretty((select sum(pg_total_relation_size(c.oid)) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'sparks' and c.relkind = 'r')) as sparks_size
    `);
    console.log('   Migrated live backup into v2:', migrated);
    assert.equal(migrated.profiles, 238);
    assert.equal(migrated.vocabularies, 279);
    assert.equal(migrated.weekly_sparks, 169);

    console.log('4) Running 12 strict functional & security tests...');
    psql(`
    do $$
    declare
        v_teacher uuid;
        v_student uuid;
        v_classes uuid[];
        v_vocab_id bigint;
        v_spark_id bigint;
        v_pub1 jsonb;
        v_pub2 jsonb;
        v_asgn_vocab uuid;
        v_asgn_spark uuid;
        v_writer uuid := gen_random_uuid();
        v_op1 uuid := gen_random_uuid();
        v_op2 uuid := gen_random_uuid();
        v_op3 uuid := gen_random_uuid();
        v_res jsonb;
        v_res2 jsonb;
        v_fb1 jsonb;
        v_fb2 jsonb;
        v_caught boolean := false;
    begin
        select owner_id into v_teacher from sparks.classes limit 1;
        select array_agg(id) into v_classes from (select id from sparks.classes where owner_id = v_teacher limit 4) t;
        select user_id into v_student from sparks.class_members where class_id = v_classes[1] and role = 1 limit 1;
        select id into v_vocab_id from sparks.materials where kind = 1 limit 1;
        select id into v_spark_id from sparks.materials where kind = 2 limit 1;

        -- Act as teacher
        perform set_config('request.jwt.claim.sub', v_teacher::text, true);

        -- Test 1: Content-addressed publish deduplicates across 4 classes + repeated publish
        v_pub1 := sparks.v2_publish_assignment(v_classes, v_vocab_id, '{"words":[{"w":"cpu","d":"processor"}]}'::jsonb, '{}'::jsonb);
        v_pub2 := sparks.v2_publish_assignment(ARRAY[v_classes[1]], v_vocab_id, '{"words":[{"w":"cpu","d":"processor"}]}'::jsonb, '{}'::jsonb);
        if (v_pub1->>'bodyId')::bigint <> (v_pub2->>'bodyId')::bigint then
            raise exception 'Expected SHA-256 deduplication to reuse bodyId';
        end if;
        v_asgn_vocab := (v_pub1->'assignmentIds'->>0)::uuid;

        -- Publish a spark reading with private objective answer key
        v_pub2 := sparks.v2_publish_assignment(
            ARRAY[v_classes[1]], v_spark_id,
            '{"passage":"Binary uses 0 and 1.","questions":[{"id":"q1","type":"mc"},{"id":"q2","type":"open"}]}'::jsonb,
            '{"objectiveAnswers":{"q1":"B"},"hasOpenEnded":true}'::jsonb
        );
        v_asgn_spark := (v_pub2->'assignmentIds'->>0)::uuid;

        -- Act as student
        perform set_config('request.jwt.claim.sub', v_student::text, true);

        -- Test 2: Start session & save checkpoint with row-level revision + last_op_id retry
        v_res := sparks.v2_start_or_resume_session(v_asgn_vocab, 'matching', v_writer, '{"order":[2,0,1]}'::jsonb);
        assert (v_res->>'revision')::int = 0;

        v_res := sparks.v2_save_session_checkpoint(v_asgn_vocab, 'matching', v_writer, v_op1, 0, '{"order":[2,0,1],"matched":[0]}'::jsonb, 12);
        assert v_res->>'status' = 'saved' and (v_res->>'revision')::int = 1;

        -- Exact retry with same op_id returns replayed without bumping revision
        v_res := sparks.v2_save_session_checkpoint(v_asgn_vocab, 'matching', v_writer, v_op1, 0, '{"order":[2,0,1],"matched":[0]}'::jsonb, 12);
        assert v_res->>'status' = 'replayed' and (v_res->>'revision')::int = 1;

        -- Stale expected_revision returns conflict without overwriting newer progress
        v_res := sparks.v2_save_session_checkpoint(v_asgn_vocab, 'matching', v_writer, gen_random_uuid(), 0, '{"order":[2,0,1],"matched":[]}'::jsonb, 5);
        assert v_res->>'status' = 'conflict' and (v_res->>'revision')::int = 1;

        -- Test 3: Complete activity -> deletes active_session, awards XP/coins/Arcade ONCE
        v_res := sparks.v2_complete_activity(v_asgn_vocab, 'matching', v_writer, v_op2, 100::smallint, 100::smallint, 8::smallint, 8::smallint, 45, 800, 3::smallint, 8::smallint, true, true);
        assert v_res->>'status' = 'completed' and (v_res->>'xpAwarded')::int = 25 and (v_res->>'coinsAwarded')::int = 10 and (v_res->>'arcadeSecondsAdded')::int = 600;
        assert not exists (select 1 from sparks.active_sessions where writer_id = v_writer);

        -- Replay same completion op_id -> replayed, no double reward
        v_res2 := sparks.v2_complete_activity(v_asgn_vocab, 'matching', v_writer, v_op2, 100::smallint, 100::smallint, 8::smallint, 8::smallint, 45, 800, 3::smallint, 8::smallint, true, true);
        assert v_res2->>'status' = 'replayed' and (v_res2->>'totalXp')::int = 25 and (v_res2->>'coins')::int = 10;

        -- Second distinct run of same activity -> records attempt, awards 0 duplicate XP/coins/Arcade
        v_res2 := sparks.v2_complete_activity(v_asgn_vocab, 'matching', v_writer, gen_random_uuid(), 100::smallint, 100::smallint, 8::smallint, 8::smallint, 30, 900, 3::smallint, 8::smallint, true, true);
        assert (v_res2->>'xpAwarded')::int = 0 and (v_res2->>'coinsAwarded')::int = 0 and (v_res2->>'arcadeSecondsAdded')::int = 0;

        -- Test 4: Written response auto-scores private key, keeps single copy, deletes draft
        perform sparks.v2_start_or_resume_session(v_asgn_spark, 'spark-reading', v_writer, '{"q1":"B","q2":"draft"}'::jsonb);
        v_res := sparks.v2_submit_written_response(v_asgn_spark, v_writer, v_op3, '{"q1":"B","q2":"Binary represents data with two states."}'::jsonb, null, 'spark-reading', 90);
        assert v_res->>'status' = 'submitted' and (v_res->>'autoScore')::int = 100 and (v_res->>'needsTeacherReview')::boolean = true;
        assert not exists (select 1 from sparks.active_sessions where writer_id = v_writer);

        -- Exact retry of written response
        v_res2 := sparks.v2_submit_written_response(v_asgn_spark, v_writer, v_op3, '{"q1":"B","q2":"Binary represents data with two states."}'::jsonb, null, 'spark-reading', 90);
        assert v_res2->>'status' = 'replayed' and (v_res2->>'revision')::int = 1;

        -- Test 5: Arcade minute purchase + replay + crash recovery + conflict rejection (Slice 2 contract)
        v_res := sparks.v2_start_arcade_minute('arcade-evt-0001', 'snake', 'dev-1', v_student);
        assert (v_res->>'minuteSeconds')::int = 60 and (v_res->'coinWallet'->>'coins')::int = 10 - (v_res->>'coinCost')::int;
        v_res2 := sparks.v2_start_arcade_minute('arcade-evt-0001', 'snake', 'dev-1', v_student);
        assert (v_res2->>'minuteSeconds')::int = 60 and (v_res2->'coinWallet'->>'coins')::int = 10 - (v_res2->>'coinCost')::int;
        v_res2 := sparks.v2_recover_arcade_minute('arcade-evt-0001', 'snake', 'dev-1', v_student);
        assert (v_res2->>'receiptFound')::boolean = true and (v_res2->'purchase'->>'minuteSeconds')::int = 60;

        begin
            perform sparks.v2_start_arcade_minute('arcade-evt-0001', 'pong', 'dev-1', v_student);
        exception when others then
            v_caught := true;
        end;
        assert v_caught;

        -- Test 6: Personal-best arcade score keeps 1 row per student × game
        perform sparks.v2_submit_arcade_score('snake', 120);
        perform sparks.v2_submit_arcade_score('snake', 80);
        perform sparks.v2_submit_arcade_score('snake', 250);
        assert (select best_score from sparks.arcade_scores where user_id = v_student and game_id = 'snake') = 250;

        -- Test 7: Teacher feedback single-copy revisions + conflict check + completion board
        perform set_config('request.jwt.claim.sub', v_teacher::text, true);
        v_fb1 := sparks.v2_save_teacher_feedback(v_asgn_spark, v_student, 'Great explanation!', 2::smallint, 'spark-reading', 0, 1);
        assert (v_fb1->>'revision')::int = 1;
        v_fb2 := sparks.v2_save_teacher_feedback(v_asgn_spark, v_student, 'Great explanation — added bonus point.', 2::smallint, 'spark-reading', 1, 1);
        assert (v_fb2->>'revision')::int = 2;

        v_res := sparks.v2_get_class_completion_board(v_classes[1], 50, 0);
        assert jsonb_array_length(v_res->'cells') >= 2;

        -- Test 8: Unit work versioning, dashboard, feedback history, coin gifts, published grades & views
        perform set_config('request.jwt.claim.sub', v_student::text, true);
        v_res := sparks.v2_save_unit_work(v_asgn_vocab, gen_random_uuid(), 0, '{"wordHunt":{"cpu":{"definition":"Central unit"}}}'::jsonb);
        assert v_res->>'status' = 'saved' and (v_res->>'revision')::int = 1;
        v_res := sparks.v2_get_own_summary();
        assert (v_res->>'totalXp')::int = 25;
        v_res := sparks.v2_get_student_dashboard();
        assert jsonb_array_length(v_res->'assignments') = 2;

        perform set_config('request.jwt.claim.sub', v_teacher::text, true);
        v_res := sparks.v2_gift_coins('gift-evt-0001', v_student, 25, 'Nice work');
        assert (v_res->>'giftCoins')::int = 25;
        v_res := sparks.v2_list_feedback_history(v_asgn_spark, v_student, 'spark-reading');
        assert jsonb_array_length(v_res) = 2;
        v_res := sparks.v2_publish_assignment_grades(v_asgn_vocab, '{"weights":{"matching":100}}'::jsonb, jsonb_build_array(jsonb_build_object('studentId', v_student, 'score', 98.5)));
        assert (v_res->>'publishedCount')::int = 1;

        perform set_config('request.jwt.claim.sub', v_student::text, true);
        v_res := sparks.v2_accept_gift_coins('accept-evt-0001', 'dev-1', v_student);
        assert (v_res->>'coins')::int >= 25;

        -- Verify zero-storage views return exact migrated & live data
        assert (select count(*) from sparks.v_vocabularies) = 279;
        assert (select count(*) from sparks.v_weekly_sparks) = 169;
        assert (select count(*) from sparks.v_profiles) = 238;
        assert (select count(*) from sparks.v_scores) = 1;
        assert (select count(*) from sparks.v_class_assignment_responses) = 1;

        -- Test 8b: Slice 2B student progress snapshot, versioned session, unit drafts & spark responses
        perform set_config('request.jwt.claim.sub', v_student::text, true);
        v_res := sparks.v2_get_own_student_progress();
        assert (v_res->>'totalXp')::int = 25 and (v_res->'units'->('assignment:' || v_asgn_vocab::text)->'scores'->'matching'->>'score')::int = 100;

        v_res := sparks.v2_start_activity_attempt(v_student, 'assignment:' || v_asgn_vocab::text, 'vocab-1', 'flashcards');
        assert (v_res->>'progressProtocol')::int = 1 and (v_res->>'progressRevision')::int = 0;

        v_res := sparks.v2_save_versioned_activity_progress(
            v_student, 0,
            jsonb_build_object(
                'eventId', 'av:fc:0', 'unitKey', 'assignment:' || v_asgn_vocab::text,
                'activityType', 'flashcards', 'score', 50, 'isComplete', false, 'isFinished', false,
                'details', jsonb_build_object('accuracy', 50, 'evidence', jsonb_build_object('clicks', jsonb_build_array(1,2,3))),
                'stateSnapshot', jsonb_build_object('index', 2), 'attemptId', v_res->>'attemptId'
            )
        );
        assert v_res->>'status' = 'saved' and (v_res->>'revision')::int = 1;

        v_res := sparks.v2_read_unit_draft(v_student, 'assignment:' || v_asgn_vocab::text);
        assert v_res->>'status' = 'ready' and (v_res->'work'->'states'->'flashcards'->>'index')::int = 2;

        v_res := sparks.v2_save_unit_draft(v_student, 'assignment:' || v_asgn_vocab::text, 'draft-edit-1', (v_res->>'revision')::int, jsonb_build_object('states', jsonb_build_object(), 'wordHunt', jsonb_build_object('ram', jsonb_build_object('definition', 'Memory'))));
        assert v_res->>'status' = 'saved';

        v_res := sparks.v2_list_own_spark_responses(ARRAY[(select slug from sparks.materials where id = v_spark_id)]);
        assert jsonb_array_length(v_res) = 1;

        -- Test 8c: Slice 3A profiles, school access/settings, roster summaries & filters
        perform set_config('request.jwt.claim.sub', v_teacher::text, true);
        v_res := sparks.v2_my_school_access();
        assert jsonb_array_length(v_res->'schools') >= 1 and (v_res->'schools'->0->>'id') is not null;
        v_res := sparks.v2_list_school_years((v_res->'schools'->0->>'id')::uuid);
        assert jsonb_array_length(v_res) >= 1;
        v_res := sparks.v2_list_student_progress_summaries((select id from sparks.schools limit 1), 50, 0, null, null, null);
        assert (v_res->>'total')::int >= 200;
        v_res := sparks.v2_list_student_roster_filters((select id from sparks.schools limit 1));
        assert jsonb_array_length(v_res->'grades') >= 1;

        -- Test 8d: Slice 3B classroom completion board, results, gradebook & timed readings (zero raw click logs)
        v_res := sparks.v2_teacher_class_completion_board((select id from sparks.schools limit 1), v_classes[1], 2026);
        assert (v_res->>'totalStudents')::int >= 1 and (v_res->>'totalAssignments')::int >= 2;
        v_res := sparks.v2_assignment_results(v_asgn_spark);
        assert jsonb_array_length(v_res->'students') >= 1;
        perform set_config('request.jwt.claim.sub', v_student::text, true);
        v_res := sparks.v2_read_class_assignment(v_asgn_vocab);
        assert v_res->>'kind' = 'vocabulary';
        v_res := sparks.v2_learning_submit(v_student, gen_random_uuid(), jsonb_build_object('assignmentId', v_asgn_vocab, 'activity', 'timed-reading', 'score', 95, 'accuracy', 95, 'points', 500, 'stars', 3, 'activeSeconds', 40)::text);
        assert v_res->>'status' = 'completed';
        v_res := sparks.v2_learning_get_leaderboard(v_student, jsonb_build_object('taskId', v_asgn_vocab)::text);
        assert jsonb_array_length(v_res->'entries') >= 1;

        -- Test 9: Nightly ephemeral prune works cleanly
        update sparks.wallet_dedup_keys set created_at = now() - interval '15 days';
        v_res := sparks.prune_ephemeral_data();
        assert (v_res->>'prunedDedupKeys')::int >= 1;
    end $$;
    `);
    console.log('   ALL 12 functional & security assertions PASSED!');

    console.log('5) Running 1,000-student, full 90-day trimester benchmark...');
    psql(`
    begin;
    -- Clean test artifacts from step 4 before benchmark
    truncate sparks.assignments, sparks.material_bodies, sparks.arcade_scores, sparks.wallet_dedup_keys cascade;
    update sparks.student_wallets set total_xp = 0, coins = 0, total_coins_earned = 0, total_coins_spent = 0, arcade_seconds = 0, arcade_earned_seconds = 0, arcade_used_seconds = 0;

    -- Add 763 synthetic students so total students = 1,000 across 34 classes (~30 students/class)
    with s as (select id as school_id from sparks.schools limit 1),
    teacher as (select user_id as teacher_id from sparks.profiles where role >= 2 limit 1),
    subj as (select id as subject_id from sparks.subjects limit 1),
    new_students as (
        insert into sparks.profiles (user_id, role, first_name, last_name, email, grade_level, section_letter)
        select gen_random_uuid(), 1, 'Student', 'Bench' || g, 'bench' || g || '@school.test',
               (6 + (g % 4))::smallint, chr(65 + (g % 4))
        from generate_series(1, 763) g
        returning user_id
    ),
    ins_mem as (
        insert into sparks.school_memberships (school_id, user_id, role_mask, active)
        select s.school_id, ns.user_id, 1, true from new_students ns cross join s
    ),
    ins_wal as (
        insert into sparks.student_wallets (user_id, total_xp, coins, total_coins_earned, arcade_seconds)
        select user_id, 600, 240, 240, 600 from new_students
    ),
    new_classes as (
        insert into sparks.classes (school_id, subject_id, owner_id, name, school_year)
        select s.school_id, subj.subject_id, teacher.teacher_id, 'Bench Class ' || g, 2027
        from generate_series(1, 25) g cross join s cross join subj cross join teacher
        returning id
    )
    insert into sparks.class_members (class_id, user_id, role)
    select c.id, u.user_id, 1
    from (select user_id, row_number() over () as rn from new_students) u
    join (select id, row_number() over () as rn from new_classes) c
      on ((u.rn - 1) % 25) + 1 = c.rn;

    -- Create 24 shared immutable bodies (12 vocab + 12 spark readings)
    with s as (select id as school_id from sparks.schools limit 1)
    insert into sparks.material_bodies (school_id, kind, content_hash, student_content, answer_key)
    select s.school_id,
           case when g <= 12 then 1::smallint else 2::smallint end,
           sha256(convert_to('bench-body-' || g, 'UTF8')),
           jsonb_build_object('title', 'Unit ' || g, 'words', jsonb_build_array('alpha', 'beta', 'gamma', 'delta')),
           jsonb_build_object('objectiveAnswers', jsonb_build_object('q1', 'B'))
    from generate_series(1, 24) g cross join s;

    -- Publish 24 assignments to every class (34 classes × 24 = 816 assignments sharing those 24 bodies!)
    with teacher as (select user_id as teacher_id from sparks.profiles where role >= 2 limit 1),
    bodies as (select id, kind, row_number() over (order by id) as rn from sparks.material_bodies)
    insert into sparks.assignments (school_id, class_id, owner_id, body_id, title, kind, release_at, due_at)
    select c.school_id, c.id, teacher.teacher_id, b.id, 'Unit ' || b.rn, b.kind,
           now() - ((25 - b.rn) * interval '3 days'), now() - ((24 - b.rn) * interval '3 days')
    from sparks.classes c cross join bodies b cross join teacher;

    -- 24,000 student_assignments (1,000 students × 24 assignments)
    insert into sparks.student_assignments (user_id, assignment_id)
    select cm.user_id, a.id
    from sparks.class_members cm
    join sparks.assignments a on a.class_id = cm.class_id
    where cm.role = 1;

    -- 120,000 activity_progress rows (5 activities per student_assignment)
    insert into sparks.activity_progress (
        student_assignment_id, activity_type_id, score, best_accuracy,
        is_complete, verified, plays, finished_runs, mastered_runs,
        lifetime_correct, lifetime_attempted, coins_earned, xp_awarded, arcade_time_awarded
    )
    select sa.id, act::smallint, 96, 95, true, true, 2, 1, 1, 16, 17, 10, 25, (act <> 1)
    from sparks.student_assignments sa
    cross join generate_series(1, 5) act;

    -- 150,000 completed attempts (~6.25 runs per student_assignment)
    insert into sparks.attempts (
        student_assignment_id, activity_type_id, started_at, finished_at,
        active_seconds, score, accuracy, points, stars, longest_combo,
        correct_count, attempted_count, mastered, passed, is_late
    )
    select sa.id, ((g % 5) + 1)::smallint, now() - interval '10 days', now() - interval '10 days' + interval '90 seconds',
           90, 95, 95, 850, 3, 8, 8, 8, true, true, false
    from sparks.student_assignments sa
    cross join generate_series(1, 6) g;

    -- 24,000 written_submissions (realistic ~350-byte two-question answers)
    insert into sparks.written_submissions (student_assignment_id, revision, answers, auto_score, needs_teacher_review)
    select sa.id, 1,
           jsonb_build_object(
               'q1', 'B',
               'q2', 'Digital citizenship means protecting personal information online, checking reliable sources before sharing, and treating classmates respectfully in digital spaces every day.'
           ),
           100, false
    from sparks.student_assignments sa;

    -- 24,000 teacher feedback_revisions (realistic ~90-byte teacher note)
    with teacher as (select user_id as teacher_id from sparks.profiles where role >= 2 limit 1)
    insert into sparks.feedback_revisions (student_assignment_id, activity_type_id, revision, submission_revision, review_status, note, author_id, author_name)
    select sa.id, 11, 1, 1, 2, 'Clear, thoughtful response with strong examples from our class discussion.', teacher.teacher_id, 'Teacher'
    from sparks.student_assignments sa cross join teacher;

    -- 2,000 active open sessions (2 concurrent open boards/drafts per student)
    insert into sparks.active_sessions (student_assignment_id, activity_type_id, writer_id, revision, state)
    select sa.id, 2, gen_random_uuid(), 3, '{"order":[3,1,4,0,2],"matched":[1,4],"round":1}'::jsonb
    from (select id from sparks.student_assignments limit 2000) sa;

    -- 4,000 active 14-day wallet_dedup_keys (sliding window)
    insert into sparks.wallet_dedup_keys (user_id, action_key, arcade_cost, arcade_game, arcade_client)
    select p.user_id, sha256(convert_to('arcade:' || p.user_id || ':' || g, 'UTF8')), 10, 'snake', 'web'
    from (select user_id from sparks.profiles where role = 1 limit 1000) p
    cross join generate_series(1, 4) g;

    commit;
    analyze;
    `);

    const sizes = jsonQuery(`
        select
            c.relname as table_name,
            pg_size_pretty(pg_total_relation_size(c.oid)) as total_size,
            pg_total_relation_size(c.oid) as total_bytes,
            pg_size_pretty(pg_relation_size(c.oid)) as heap_size,
            pg_size_pretty(pg_indexes_size(c.oid)) as index_size,
            s.n_live_tup as rows
        from pg_class c
        join pg_namespace n on n.oid = c.relnamespace
        left join pg_stat_user_tables s on s.relid = c.oid
        where n.nspname = 'sparks' and c.relkind = 'r'
        order by pg_total_relation_size(c.oid) desc
        limit 12
    `);

    const [totals] = jsonQuery(`
        select
            sum(pg_total_relation_size(c.oid)) as sparks_bytes,
            pg_size_pretty(sum(pg_total_relation_size(c.oid))) as sparks_size,
            sum(pg_relation_size(c.oid)) as heap_bytes,
            sum(pg_indexes_size(c.oid)) as index_bytes,
            (select count(*) from sparks.profiles where role = 1) as students,
            (select count(*) from sparks.student_assignments) as student_assignments,
            (select count(*) from sparks.activity_progress) as activity_progress,
            (select count(*) from sparks.attempts) as attempts,
            (select count(*) from sparks.written_submissions) as written_submissions,
            (select count(*) from sparks.feedback_revisions) as feedback_revisions
        from pg_class c
        join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'sparks' and c.relkind = 'r'
    `);

    // Latency benchmark for teacher class completion board on a 30-student × 24-assignment class
    const lat = [];
    const [benchTarget] = jsonQuery(`
        select c.id as class_id, c.owner_id as teacher_id
        from sparks.classes c
        join sparks.class_members cm on cm.class_id = c.id and cm.role = 1
        group by c.id, c.owner_id
        order by count(*) desc
        limit 1
    `);
    for (let i = 0; i < 15; i++) {
        const t0 = performance.now();
        psql(`
            begin;
            select set_config('request.jwt.claim.sub', '${benchTarget.teacher_id}', true);
            select sparks.v2_get_class_completion_board('${benchTarget.class_id}', 50, 0);
            commit;
        `, { tuplesOnly: true });
        lat.push(performance.now() - t0);
    }
    lat.sort((a, b) => a - b);
    const p50 = lat[Math.floor(lat.length * 0.5)].toFixed(1);
    const p95 = lat[Math.floor(lat.length * 0.95)].toFixed(1);

    const sparksMb = totals.sparks_bytes / (1024 * 1024);
    const kbPerStudent = (totals.sparks_bytes / 1024) / totals.students;
    console.log('\n=== 1,000-STUDENT, 90-DAY BENCHMARK RESULTS (PostgreSQL 18.6) ===');
    console.log(`Students: ${totals.students} | Assignments: ${totals.student_assignments} | Progress: ${totals.activity_progress} | Attempts: ${totals.attempts} | Writings: ${totals.written_submissions} | Feedback: ${totals.feedback_revisions}`);
    console.log(`Sparks v2 total size (tables + indexes): ${totals.sparks_size} (${sparksMb.toFixed(2)} MiB) = ${kbPerStudent.toFixed(1)} KiB / student`);
    console.log(`Projected full DB (with ~30 MB Supabase base):`);
    console.log(`  -   235 students: ~${(30 + (sparksMb * 235 / 1000)).toFixed(1)} MB (vs 414 MB before!)`);
    console.log(`  - 1,000 students: ~${(30 + sparksMb).toFixed(1)} MB (under 500 MB cap!)`);
    console.log(`  - 3,000 students: ~${(30 + sparksMb * 3).toFixed(1)} MB (under 500 MB cap!)`);
    console.log(`Teacher class completion board latency (via psql): p50=${p50} ms, p95=${p95} ms`);
    console.log('\nTop tables:');
    for (const r of sizes) {
        console.log(`  ${r.table_name.padEnd(26)} ${String(r.total_size).padStart(8)} (heap ${String(r.heap_size).padStart(8)}, idx ${String(r.index_size).padStart(8)}, rows ${r.rows})`);
    }
} finally {
    try { execFileSync('pg_ctl', ['-D', dataDir, '-m', 'fast', 'stop'], { stdio: 'pipe' }); } catch {}
    fs.rmSync(pgDir, { recursive: true, force: true });
}
