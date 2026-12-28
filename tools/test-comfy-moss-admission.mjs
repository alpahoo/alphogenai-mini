// Free local PostgreSQL integration test for the MOSS runtime migration. No remote DB or Modal access.
// npm install --prefix tmp/h3-db @electric-sql/pglite@0.5.15 --no-save
import {PGlite} from "../tmp/h3-db/node_modules/@electric-sql/pglite/dist/index.js";
import {readFileSync} from "node:fs";
import assert from "node:assert/strict";
const db=new PGlite();
await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
create schema auth; create table auth.users(id uuid primary key);
create table profiles(id uuid primary key,plan text);
create table jobs(id uuid primary key default gen_random_uuid(),user_id uuid,prompt text,status text,plan text,current_stage text,engine_used text,target_duration_seconds integer default 5,metadata jsonb,created_at timestamptz default now(),error_message text);
create table engines(id text primary key,name text,type text constraint engines_type_check check(type in ('api','modal_local')),status text,max_duration integer not null,gpu text,priority integer);
create schema storage; create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
create table storage.objects(id uuid default gen_random_uuid(),bucket_id text); alter table storage.objects enable row level security;
create function update_updated_at_column() returns trigger language plpgsql as $$ begin new.updated_at=now(); return new; end $$;
grant usage on schema public,storage to anon,authenticated; grant select,insert,update,delete on storage.objects to anon,authenticated;`);
await db.exec("insert into storage.buckets values('references','references',false,10485760,array['image/png'])");
for (const m of ["20261108_comfy_admin_h3.sql","20261109_comfy_moss_image.sql","20261110_comfy_modeljutsu.sql",
  "20261111_modeljutsu_private_input_bucket.sql","20261226_comfy_error_codes.sql","20261227_comfy_finish_outputs_per_runtime.sql","20261228_modeljutsu_admin_controls.sql","20261229_studio_access_settings.sql","20261230_viggle_remake.sql"])
  await db.exec(readFileSync(new URL(`../supabase/migrations/${m}`,import.meta.url),"utf8"));

const owner="11111111-1111-4111-8111-111111111111",other="22222222-2222-4222-8222-222222222222";
await db.query("insert into auth.users values($1),($2)",[owner,other]);
await db.query("insert into profiles values($1,'premium')",[owner]);
const graph={"1":{class_type:"Test",inputs:{}}};
const moss=(key,user=owner,template="moss-image@1")=>db.query("select admit_comfy_runtime_run('moss-image@1',$1,$2,$3,'A red bicycle',$4,$5,$6) id",[template,user,key,{aspect:"1:1"},graph,"e".repeat(64)]).then(r=>r.rows[0].id);
const h3=(key)=>db.query("select admit_comfy_admin_run($1,$2,'A cinematic scene',$3,$4,$5,null) id",[owner,key,{seconds:5},graph,"f".repeat(64)]).then(r=>r.rows[0].id);
const finishOk=id=>db.query("select finish_comfy_admin_run($1,true,null,12) ok",[id]).then(r=>r.rows[0].ok);

// Bucket and registry
assert.deepEqual((await db.query("select public,allowed_mime_types from storage.buckets where id='comfy-outputs'")).rows[0],{public:false,allowed_mime_types:["video/mp4","image/png"]});
assert.equal((await db.query("select status from engines where id='comfy:moss-image'")).rows[0].status,"coming_soon");
await assert.rejects(db.query("insert into comfy_runtime_gates(runtime,reserve_usd,expected_outputs) values('h3-video@1',1,2)"),/check/);

// Closed by default, then only for the allowed user with confirmed licence.
await assert.rejects(moss("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"),/RUNTIME_NOT_AUTHORIZED/);
await db.query("update comfy_runtime_gates set enabled=true,allowed_user_id=$1,expires_at=now()+interval '1 hour',remaining_runs=2,budget_usd=0.40 where runtime='moss-image@1'",[owner]);
await assert.rejects(moss("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"),/RUNTIME_NOT_AUTHORIZED/); // licence not confirmed
await db.query("update comfy_runtime_gates set licence_confirmed_at=now() where runtime='moss-image@1'");
await assert.rejects(moss("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",other),/RUNTIME_NOT_AUTHORIZED/);
await assert.rejects(moss("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",owner,"minimax-h3@1"),/TEMPLATE_RUNTIME_MISMATCH/);
// The H3 pilot gate is untouched by the MOSS gate.
await assert.rejects(h3("dddddddd-dddd-4ddd-8ddd-dddddddddddd"),/H3_NOT_AUTHORIZED/);

const id=await moss("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
assert.equal(await moss("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"),id, "idempotent");
await assert.rejects(moss("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"),/ACTIVE_JOB/);
const row=(await db.query("select runtime,template_version,reserved_cost_usd,reference_path from comfy_runs where id=$1",[id])).rows[0];
assert.deepEqual(row,{runtime:"moss-image@1",template_version:"moss-image@1",reserved_cost_usd:"0.20",reference_path:null});
const gate=(await db.query("select remaining_runs,committed_usd from comfy_runtime_gates where runtime='moss-image@1'")).rows[0];
assert.deepEqual(gate,{remaining_runs:1,committed_usd:"0.20"});
const job=(await db.query("select engine_used,metadata->>'output_kind' kind from jobs")).rows[0];
assert.deepEqual(job,{engine_used:"comfy:moss-image",kind:"image"});

// Claim/finish: one PNG output is complete for MOSS.
assert.equal((await db.query("select claim_comfy_admin_run($1) ok",[id])).rows[0].ok,true);
assert.equal((await db.query("select claim_comfy_admin_run($1) ok",[id])).rows[0].ok,false);
await assert.rejects(finishOk(id),/MISSING_OUTPUTS/);
await db.query("insert into comfy_assets(run_id,owner_id,role,storage_key,mime) values($1,$2,'raw','k1','image/png')",[id,owner]);
assert.equal(await finishOk(id),true);
assert.equal((await db.query("select status from jobs")).rows[0].status,"done");

// No run left after the second one.
const id2=await moss("cccccccc-cccc-4ccc-8ccc-cccccccccccc");
await assert.rejects(moss("eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee"),/RUNTIME_NOT_AUTHORIZED/); // no run left: the gate refuses before any job check
// Closing the gate fences a queued run at claim time.
await db.query("update comfy_runtime_gates set enabled=false where runtime='moss-image@1'");
assert.equal((await db.query("select claim_comfy_admin_run($1) ok",[id2])).rows[0].ok,false);
assert.deepEqual((await db.query("select status,error_code from comfy_runs where id=$1",[id2])).rows[0],{status:"failed",error_code:"AUTHORIZATION_EXPIRED"});
assert.equal((await db.query("select error_message from jobs where metadata->>'comfy_run_id'=$1",[id2])).rows[0].error_message,"Authorization expired");

// H3 behaviour after the replaced functions: still two outputs required, H3 texts unchanged.
await db.query("update comfy_admin_gate set enabled=true,rights_confirmed_at=now(),allowed_user_id=$1,expires_at=now()+interval '1 hour',remaining_runs=1,budget_usd=0.75",[owner]);
const h=await h3("ffffffff-ffff-4fff-8fff-ffffffffffff");
assert.equal((await db.query("select claim_comfy_admin_run($1) ok",[h])).rows[0].ok,true);
await db.query("insert into comfy_assets(run_id,owner_id,role,storage_key) values($1,$2,'raw','h-raw')",[h,owner]);
await assert.rejects(finishOk(h),/MISSING_OUTPUTS/);
await db.query("insert into comfy_assets(run_id,owner_id,role,storage_key) values($1,$2,'final','h-final')",[h,owner]);
assert.equal(await finishOk(h),true);

// Model Jutsu: raw + final, real failure code kept past the deadline, late success still refused.
const jutsu=async key=>{const run=(await db.query("select admit_comfy_modeljutsu_run($1,$2,'Swap',$3,$4,$5) id",[owner,key,{seconds:5},graph,"a".repeat(64)])).rows[0].id;
  assert.equal((await db.query("select claim_comfy_admin_run($1) ok",[run])).rows[0].ok,true); return run;};
const state=async run=>(await db.query("select r.status,r.error_code,j.error_message from comfy_runs r join jobs j on j.id=r.job_id where r.id=$1",[run])).rows[0];
await db.query("update comfy_runtime_gates set enabled=true,licence_confirmed_at=now(),allowed_user_id=$1,expires_at=now()+interval '1 hour',remaining_runs=3,budget_usd=3 where runtime='modeljutsu-video@1'",[owner]);
const j1=await jutsu("10000000-0000-4000-8000-000000000001");
await db.query("insert into comfy_assets(run_id,owner_id,role,storage_key) values($1,$2,'raw','j-raw')",[j1,owner]);
await assert.rejects(finishOk(j1),/MISSING_OUTPUTS/);
await db.query("insert into comfy_assets(run_id,owner_id,role,storage_key) values($1,$2,'final','j-final')",[j1,owner]);
assert.equal(await finishOk(j1),true);
const j2=await jutsu("10000000-0000-4000-8000-000000000002");
await db.query("update comfy_runs set execution_deadline=now()-interval '1 minute' where id=$1",[j2]);
await db.query("select finish_comfy_admin_run($1,false,'GPU_START_TIMEOUT',null)",[j2]);
assert.deepEqual(await state(j2),{status:"failed",error_code:"GPU_START_TIMEOUT",error_message:"Generation failed"});
const j3=await jutsu("10000000-0000-4000-8000-000000000003");
await db.query("update comfy_runs set execution_deadline=now()-interval '1 minute' where id=$1",[j3]);
assert.equal(await finishOk(j3),true);
assert.deepEqual(await state(j3),{status:"failed",error_code:"TIMEOUT",error_message:"Generation failed"});

// Model Jutsu settings: 30-minute deadline, no blocking budget, runs left or unlimited, on/off and end date still apply.
assert.equal((await db.query("select (execution_deadline-created_at)=interval '30 minutes' ok from comfy_runs where id=$1",[j1])).rows[0].ok,true);
const gateNow=async()=>(await db.query("select remaining_runs,monthly_alert_usd::text alert from comfy_runtime_gates where runtime='modeljutsu-video@1'")).rows[0];
assert.deepEqual(await gateNow(),{remaining_runs:0,alert:"50"});
await assert.rejects(jutsu("10000000-0000-4000-8000-000000000004"),/RUNTIME_NOT_AUTHORIZED/);
await db.query("update comfy_runtime_gates set unlimited_runs=true,budget_usd=0 where runtime='modeljutsu-video@1'");
const j5=await jutsu("10000000-0000-4000-8000-000000000005");
assert.equal((await gateNow()).remaining_runs,0);
await assert.rejects(jutsu("10000000-0000-4000-8000-000000000006"),/ACTIVE_JOB/);
// Usage: GPU seconds only; a stuck run is capped at 20 minutes; a run without a GPU call is free.
await db.query("update comfy_runs set generation_seconds=273,modal_call_id='a' where id=$1",[j1]);
await db.query("update comfy_runs set created_at=now()-interval '3 hours',modal_call_id='b' where id=$1",[j5]);
const usage=(await db.query("select modeljutsu_usage($1) u",[owner])).rows[0].u;
assert.equal(usage.running,1);
if(new Date().getUTCDate()>1 && new Date().getUTCDate()<28) assert.deepEqual([Number(usage.month_seconds),usage.month_runs],[1473,2]);
assert.equal(Number((await db.query("select modeljutsu_usage($1) u",[other])).rows[0].u.month_seconds),0);
await db.query("select finish_comfy_admin_run($1,false,'TIMEOUT',null)",[j5]);
await db.query("update comfy_runtime_gates set expires_at=now()-interval '1 second' where runtime='modeljutsu-video@1'");
await assert.rejects(jutsu("10000000-0000-4000-8000-000000000007"),/RUNTIME_NOT_AUTHORIZED/);

// MiniMax H3 and MOSS: same settings (no blocking budget, unlimited runs, end date and switch still apply), alert set to 20.
const failRun=async(run,code)=>{for(const q of ["select claim_comfy_admin_run($1) ok",`select finish_comfy_admin_run($1,false,'${code}',null) ok`]) assert.equal((await db.query(q,[run])).rows[0].ok,true);};
const h3Gate=async()=>(await db.query("select remaining_runs,committed_usd,monthly_alert_usd::text alert from comfy_admin_gate")).rows[0];
assert.deepEqual(await h3Gate(),{remaining_runs:0,committed_usd:"0.75",alert:"20"});
await assert.rejects(h3("20000000-0000-4000-8000-000000000001"),/H3_NOT_AUTHORIZED/); // no run left
await db.query("update comfy_admin_gate set remaining_runs=1,budget_usd=0");
const h2=await h3("20000000-0000-4000-8000-000000000001");
assert.deepEqual(await h3Gate(),{remaining_runs:0,committed_usd:"1.50",alert:"20"});
await failRun(h2,"GPU_START_TIMEOUT");
await db.query("update comfy_admin_gate set unlimited_runs=true");
const h4=await h3("20000000-0000-4000-8000-000000000002");
assert.equal((await h3Gate()).remaining_runs,0);
await failRun(h4,"TIMEOUT");
await db.query("update comfy_admin_gate set expires_at=now()-interval '1 second'");
await assert.rejects(h3("20000000-0000-4000-8000-000000000003"),/H3_NOT_AUTHORIZED/);
await db.query("update comfy_admin_gate set expires_at=now()+interval '1 hour',enabled=false");
await assert.rejects(h3("20000000-0000-4000-8000-000000000003"),/H3_NOT_AUTHORIZED/);
await db.query("update comfy_runtime_gates set enabled=true,unlimited_runs=true,remaining_runs=0,budget_usd=0 where runtime='moss-image@1'");
const m3=await moss("20000000-0000-4000-8000-000000000004");
assert.deepEqual((await db.query("select remaining_runs,monthly_alert_usd::text alert from comfy_runtime_gates where runtime='moss-image@1'")).rows[0],{remaining_runs:0,alert:"20"});
await assert.rejects(moss("20000000-0000-4000-8000-000000000005",other),/RUNTIME_NOT_AUTHORIZED/);
await failRun(m3,"TIMEOUT");
// Usage per runtime: a GPU that never started is free, a run without a duration is capped at the engine limit.
await db.query("update comfy_runs set modal_call_id='c',generation_seconds=null,created_at=now()-interval '1 hour',finished_at=now() where id=any($1)",[[h2,h4,m3]]);
await db.query("update comfy_runs set modal_call_id='c',generation_seconds=12 where id=any($1)",[[h,id]]);
const used=async(runtime,user=owner)=>{const u=(await db.query("select comfy_usage($1,$2) u",[user,runtime])).rows[0].u; return [Number(u.month_seconds),u.month_runs,u.running];};
if(new Date().getUTCDate()>1 && new Date().getUTCDate()<28){
  assert.deepEqual(await used("h3-video@1"),[552,2,0]);
  assert.deepEqual(await used("moss-image@1"),[312,2,0]);
}
assert.deepEqual(await used("h3-video@1",other),[0,0,0]);

// Viggle Remake: closed by default, one output, own settings, projects and pictures for the server only.
const remakeKey=n=>`30000000-0000-4000-8000-00000000000${n}`;
const remake=(n,user=owner)=>db.query("select admit_viggle_remake_run($1,$2,'Swap',$3,$4,$5) id",[user,remakeKey(n),{frames:243},graph,"b".repeat(64)]).then(r=>r.rows[0].id);
await assert.rejects(remake(1),/RUNTIME_NOT_AUTHORIZED/);
await db.query("update comfy_runtime_gates set enabled=true,allowed_user_id=$1,expires_at=now()+interval '1 hour',remaining_runs=1 where runtime='viggle-remake@1'",[owner]);
await assert.rejects(remake(1),/RUNTIME_NOT_AUTHORIZED/); // licence not confirmed
await db.query("update comfy_runtime_gates set licence_confirmed_at=now() where runtime='viggle-remake@1'");
await assert.rejects(remake(1,other),/RUNTIME_NOT_AUTHORIZED/);
const v1=await remake(1);
assert.equal(await remake(1),v1,"idempotent");
assert.deepEqual((await db.query("select r.runtime,r.reserved_cost_usd,j.target_duration_seconds s from comfy_runs r join jobs j on j.id=r.job_id where r.id=$1",[v1])).rows[0],{runtime:"viggle-remake@1",reserved_cost_usd:"0.50",s:10});
assert.equal((await db.query("select claim_comfy_admin_run($1) ok",[v1])).rows[0].ok,true);
await assert.rejects(finishOk(v1),/MISSING_OUTPUTS/);
await db.query("insert into comfy_assets(run_id,owner_id,role,storage_key) values($1,$2,'final','v-final')",[v1,owner]);
assert.equal(await finishOk(v1),true);
await assert.rejects(remake(2),/RUNTIME_NOT_AUTHORIZED/); // no run left
await db.query("insert into remake_projects(id,user_id,source_path,photo_paths) values($1,$2,'s','[]')",[remakeKey(1),owner]);
await assert.rejects(db.query("update remake_projects set status='ready'"),/check/);
const picture="insert into remake_images(id,project_id,user_id,frame,provider,prompt,source_path) values($1,$2,$3,$4,'metaso','p','s')";
await db.query(picture,[remakeKey(1),remakeKey(1),owner,74]);
await assert.rejects(db.query(picture,[remakeKey(1),remakeKey(1),owner,74]),/duplicate/);
await assert.rejects(db.query(picture,[remakeKey(2),remakeKey(1),owner,243]),/check/);
await assert.rejects(db.query("update remake_images set status='processing'"),/check/);
// Pictures painted on our own GPU are followed with the renders; the other providers are not GPU time.
await db.query("update comfy_runs set modal_call_id='c',generation_seconds=100 where id=$1",[v1]);
for(const [n,seconds,status,task] of [[4,30,'ready','fc-a'],[5,30,'ready','fc-a'],[6,null,'uncertain','fc-b'],[7,null,'uncertain','fc-b'],[8,null,'failed',null]])
  await db.query("insert into remake_images(id,project_id,user_id,frame,provider,prompt,source_path,status,task_id,path,gpu_seconds,created_at) values($1,$2,$3,1,'modal','p','s',$4,$5,'x',$6,now()-interval '1 hour')",[remakeKey(n),remakeKey(1),owner,status,task,seconds]);
if(new Date().getUTCDate()>1 && new Date().getUTCDate()<29) assert.deepEqual(await used("viggle-remake@1"),[760,1,0]);

// Grants: browsers cannot read gates nor call the admission function.
await db.exec("set role authenticated;");
await assert.rejects(db.query("select * from comfy_runtime_gates"),/permission denied/);
await assert.rejects(db.query("select admit_comfy_runtime_run('moss-image@1','moss-image@1',$1,$2,'x','{}','{}','x')",[owner,"99999999-9999-4999-8999-999999999999"]),/permission denied/);
await assert.rejects(db.query("select modeljutsu_usage($1)",[owner]),/permission denied/);
for(const t of ["remake_projects","remake_images"]) await assert.rejects(db.query(`select * from ${t}`),/permission denied/);
await assert.rejects(db.query("select admit_viggle_remake_run($1,$2,'x','{}','{}','x')",[owner,"99999999-9999-4999-8999-999999999999"]),/permission denied/);
await assert.rejects(db.query("select comfy_usage($1,'h3-video@1')",[owner]),/permission denied/);
await assert.rejects(db.query("select admit_comfy_admin_run($1,$2,'x','{}','{}','x',null)",[owner,"99999999-9999-4999-8999-999999999999"]),/permission denied/);
await db.exec("reset role");
await db.close();
console.log("PASS: MOSS runtime gate closed by default, licence gate, owner-only, template/runtime match, idempotency, active-job lock, 0.20 reserve, one-output finish, claim fencing, H3 behaviour preserved, Model Jutsu two outputs, failure codes, unlimited runs and usage for the three engines, Viggle Remake gate and private tables, service-only grants.");
