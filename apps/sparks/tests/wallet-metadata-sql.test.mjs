import test,{after,before} from 'node:test';import assert from 'node:assert/strict';import {readFile,readdir} from 'node:fs/promises';import {basename} from 'node:path';import {createLearningPostgres} from './helpers/learningPostgres.mjs';
const migrations=new URL('../supabase/migrations/',import.meta.url);
const candidate=new URL((await readdir(migrations)).find(n=>n.endsWith('_compact_wallet_metadata.sql')),migrations);
let db,prior,originalJobs;
const owner='64000000-0000-4000-8000-000000000001',other='64000000-0000-4000-8000-000000000002',buyer='64000000-0000-4000-8000-000000000003',teacher='64000000-0000-4000-8000-000000000004';
const run=(q,p=[])=>db.query(q,p),rows=async(q,p=[]) => (await run(q,p)).rows;
const shape=`select id::text, user_id, event_key, event_type, amount,balance_after,source,description,metadata::text,created_at::text from public.student_coin_ledger order by id`;
const values=[{clientId:'same-device'},{clientId:'same-device',activityType:'flashcards'},{clientId:'same-device',gameId:'snake',detail:{a:42}},{clientId:'same-device',activityType:'other'},{clientId:'x'.repeat(257)},{clientId:null},{clientId:3},{},{clientId:''}];
const nativeInsert='insert into public.student_coin_ledger(user_id,event_key,event_type,amount,balance_after,source,description,metadata) values($1,$2,\'adjustment\',$3,$4,\'activity\',\'flashcards\',$5) returning id::text,metadata';
async function as(id,role='authenticated'){await db.exec('reset role');await run("select set_config('request.jwt.claim.sub',$1,false)",[id]);await db.exec('set role '+role);}
before(async()=>{const name=basename(candidate instanceof URL?candidate.pathname:candidate);({db}=await createLearningPostgres({beforeMigration:name}));
 // Supabase grants this to authenticated in the real local stack. Only add it to the synthetic PGlite baseline.
 await db.exec(`grant usage on schema auth to authenticated;alter table auth.users disable trigger user; insert into auth.users(id,email) values('${owner}','walletowner@example.invalid'),('${other}','walletother@example.invalid'),('${buyer}','walletbuyer@example.invalid'),('${teacher}','walletteacher@example.invalid');alter table auth.users enable trigger user;`);
 await db.exec(`insert into public.teacher_allowlist(email,active) values('walletteacher@example.invalid',true) on conflict(email) do update set active=true;insert into public.profiles(user_id,email,role) values('${owner}','walletowner@example.invalid','student'),('${other}','walletother@example.invalid','student'),('${buyer}','walletbuyer@example.invalid','student'),('${teacher}','walletteacher@example.invalid','teacher') on conflict(user_id) do update set role=excluded.role,email=excluded.email;`);
 for(const u of [owner,other])for(const [i,m] of values.entries())await run(nativeInsert,[u,'pre-'+i,i+1,100+i,m]);
 await db.exec(`insert into public.student_coin_ledger(user_id,event_key,event_type,amount,source,description,metadata) values('${owner}','pre-precision','legacy',1,'activity','legacy','{"clientId":"same-device","legacyRate":1.0000}'::jsonb);`);
 await db.exec(`select setval(pg_get_serial_sequence('public.student_coin_ledger','id'),7000,true)`);prior=await rows(shape);originalJobs=await rows('select jobname,schedule,command from cron.job order by jobname');await db.exec(await readFile(candidate,'utf8'));
});after(async()=>db?.close());
test('backfill preserves every issued wallet field, owner mapping and the old identity high-water mark',async()=>{assert.deepEqual(await rows(shape),prior);
 assert.equal((await rows('select count(*)::int n from private.wallet_devices'))[0].n,4);
 const modes=await rows('select metadata_mode,metadata is null as empty from private.wallet_entries where user_id=$1 order by id',[owner]);assert.deepEqual(modes.map(r=>r.metadata_mode),[1,2,3,3,0,0,0,0,1,3]);assert(modes.slice(0,2).every(r=>r.empty));
 const [w]=await rows(nativeInsert,[owner,'native-credit-refund',13,213,{clientId:'refund-device',reason:'returned purchase'}]);assert(Number(w.id)>7000);assert.deepEqual(w.metadata,{clientId:'refund-device',reason:'returned purchase'});
});
test('the daily VACUUM keeps its schedule and other targets, and now targets both physical wallet tables',async()=>{
 const daily='sparks-daily-student-storage-cleanup',old=originalJobs.find(j=>j.jobname===daily);assert.match(old.command,/\bpublic\.student_coin_ledger\b/);
 const expected=originalJobs.map(j=>j.jobname===daily?{...j,command:j.command.replace(/\bpublic\.student_coin_ledger\b/g,'private.wallet_entries, private.wallet_devices')}:j);assert.deepEqual(await rows('select jobname,schedule,command from cron.job order by jobname'),expected);
 const physical=await rows("select relname,relkind from pg_class where oid in('private.wallet_entries'::regclass,'private.wallet_devices'::regclass) order by relname");assert.deepEqual(physical.map(r=>r.relkind),['r','r']);
});
test('native service reads, adjusts and removes its own fixture; metadata remains exact as descriptions change',async()=>{await as(owner,'service_role');
 const [old]=await rows("select metadata from public.student_coin_ledger where user_id=$1 and event_key='pre-1'",[owner]);assert.deepEqual(old.metadata,values[1]);
 const [fixed]=await rows("update public.student_coin_ledger set description='Corrected label' where user_id=$1 and event_key='pre-1' returning metadata,amount",[owner]);assert.deepEqual(fixed.metadata,values[1]);assert.equal(fixed.amount,2);
 const [again]=await rows("select metadata from public.student_coin_ledger where user_id=$1 and event_key='pre-1'",[owner]);assert.deepEqual(again.metadata,values[1]);
 const [gone]=await rows("delete from public.student_coin_ledger where user_id=$1 and event_key='native-credit-refund' returning event_key",[owner]);assert.equal(gone.event_key,'native-credit-refund');
 await assert.rejects(run(nativeInsert,[owner,'invalid-inline-json',1,1,{clientId:'x'.repeat(17000)}]),e=>e.code==='23514');
 await assert.rejects(run(nativeInsert,[owner,'pre-1',3,3,{clientId:'never-register-on-conflict'}]),e=>e.code==='23505');await db.exec('reset role');
 assert.deepEqual(await rows("select client_id from private.wallet_devices where client_id='never-register-on-conflict'"),[]);
});
test('student reads remain scoped; knowing another student ID cannot grant private device access',async()=>{await as(owner);const visible=await rows('select distinct user_id from public.student_coin_ledger');assert.deepEqual(visible,[{user_id:owner}]);
 await assert.rejects(run(nativeInsert,[other,'no-spoofed-award',20,100,{clientId:'intruder'}]),e=>e.code==='42501');await db.exec('reset role');
 const [d]=await rows("select slot from private.wallet_devices where user_id=$1 and client_id='same-device'",[other]);await assert.rejects(run("update private.wallet_entries set device_slot=$1 where user_id=$2 and event_key='pre-1'",[d.slot,owner]),e=>['23503','P0002'].includes(e.code));
});
test('native conflict-returning reward shape still yields a single award and duplicate cannot register a new device',async()=>{await db.exec('reset role');const q=`insert into private.wallet_entries(user_id,event_key,event_type,amount,balance_after,source,description,metadata) values($1,'learning:probe:progress:1','earn',8,108,'activity','quiz',$2) on conflict(user_id,event_key) do nothing returning amount`;
 assert.deepEqual(await rows(q,[owner,{clientId:'first-real-award'}]),[{amount:8}]);assert.deepEqual(await rows(q,[owner,{clientId:'late-duplicate-device'}]),[]);assert.deepEqual(await rows("select client_id from private.wallet_devices where client_id='late-duplicate-device'"),[]);
});
test('real wallet calls keep receipt, signed transaction and duplicate behavior for welcome, spending, and arcade time',async()=>{await as(buyer);const rpc=async(q,args)=>(await rows(q,args))[0].result;
 const welcome=`select public.claim_student_welcome_bonus_v2($1,$2) result`;const w=await rpc(welcome,['welcome-wallet-case','real-wallet-client']);assert.deepEqual(await rpc(welcome,['welcome-wallet-case','real-wallet-client']),w);
 const spend=`select public.spend_student_coins_v2($1,$2,$3,$4,$5) result`;const paid=await rpc(spend,['spend-wallet-case',7,'game','Try a game','real-wallet-client']);assert.deepEqual(await rpc(spend,['spend-wallet-case',7,'game','Try a game','real-wallet-client']),paid);
 // A verified formative completion earns arcade time via the real production trigger.
 await db.exec('reset role');await run("insert into public.student_unit_progress(user_id,unit_key) values($1,'wallet-regression:eligibility')",[buyer]);await run("insert into public.student_activity_progress(user_id,unit_key,activity_type,score,is_complete,verified,plays) values($1,'wallet-regression:eligibility','quiz',100,true,true,1)",[buyer]);assert.equal((await rows('select available_seconds from public.student_arcade_time where user_id=$1',[buyer]))[0].available_seconds,600);await as(buyer);
 const buy=`select public.start_student_arcade_minute_owned_v1($1,$2,$3,$4) result`;const game=await rpc(buy,[buyer,'arcade-wallet-case','snake','real-wallet-client']);assert.deepEqual(await rpc(buy,[buyer,'arcade-wallet-case','snake','real-wallet-client']),game);
 assert.deepEqual((await rows('select event_type,amount from public.student_coin_ledger where user_id=$1 order by id',[buyer])).map(r=>r.event_type),['welcome','spend','spend']);assert.equal((await rows("select amount from public.student_coin_ledger where user_id=$1 and event_key='spend:spend-wallet-case'",[buyer]))[0].amount,-7);await db.exec('reset role');const [snapshot]=await rows('select private.student_progress_snapshot_v2($1) payload',[buyer]);assert(snapshot.payload.coinHistory.some(e=>e.id==='spend:spend-wallet-case'&&e.amount===-7));
});
test('an authorized gift and student acceptance replay once; the retired public teacher gifting route stays denied',async()=>{
 await as(teacher);await assert.rejects(run('select public.gift_student_coins_v2($1,$2,$3,$4)',['wallet-gift-case',buyer,17,'Local gift']),e=>e.code==='42501');
 await db.exec('reset role');const privileged=`select private.gift_student_coins_v2($1,$2,$3,$4) result`;const args=['wallet-gift-case',buyer,17,'Local gift'];const g=await rows(privileged,args);assert.deepEqual(await rows(privileged,args),g);
 await as(buyer);const accept=`select public.accept_student_gift_coins_v2($1,$2) result`;const a=await rows(accept,['wallet-accept-case','real-wallet-client']);assert.deepEqual(await rows(accept,['wallet-accept-case','real-wallet-client']),a);
 assert.deepEqual((await rows("select event_type,amount from public.student_coin_ledger where user_id=$1 and event_type in ('gift','accept_gift') order by id",[buyer])).map(r=>[r.event_type,r.amount]),[['gift',17],['accept_gift',17]]);await db.exec('reset role');
});
test('removing an owner removes both its money entries and its device identifiers',async()=>{await db.exec('reset role');await run('delete from auth.users where id=$1',[other]);assert.equal((await rows('select count(*)::int n from private.wallet_entries where user_id=$1',[other]))[0].n,0);assert.equal((await rows('select count(*)::int n from private.wallet_devices where user_id=$1',[other]))[0].n,0);assert((await rows('select count(*)::int n from private.wallet_entries where user_id=$1',[owner]))[0].n>0);});
