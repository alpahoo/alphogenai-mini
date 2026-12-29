// Free local PostgreSQL test of the SimpliJutsu migration, replayed twice. No remote database, no Modal.
// npm install --prefix tmp/h3-db @electric-sql/pglite@0.5.15 --no-save
import { PGlite } from '../tmp/h3-db/node_modules/@electric-sql/pglite/dist/index.js';
import { readFileSync } from 'node:fs';
const db = new PGlite();
await db.exec(`
create role anon; create role authenticated; create role service_role;
create schema auth; create table auth.users(id uuid primary key);
create schema storage; create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
create table storage.objects(id uuid, bucket_id text); alter table storage.objects enable row level security;
create table profiles(id uuid primary key, plan text);
create table jobs(id uuid primary key default gen_random_uuid(), user_id uuid, prompt text not null, status text not null default 'pending' check(status in('pending','in_progress','done','failed','cancelled')), plan text, current_stage text, engine_used text, target_duration_seconds int, metadata jsonb, error_message text, created_at timestamptz default now());
create table engines(id text primary key,name text,type text constraint engines_type_check check(type in('api','modal_local')),status text,max_duration int,gpu text,priority int);
insert into storage.buckets(id,name,public) values('references','references',false);
create function update_updated_at_column() returns trigger language plpgsql as $$begin new.updated_at=now(); return new; end$$;`);
const files = ['20261108_comfy_admin_h3','20261109_comfy_moss_image','20261110_comfy_modeljutsu','20261111_modeljutsu_private_input_bucket','20261226_comfy_error_codes','20261227_comfy_finish_outputs_per_runtime','20261228_modeljutsu_admin_controls','20261229_studio_access_settings','20261230_viggle_remake','20261231_simplijutsu','20261231_simplijutsu'];
for (const f of files) { try { await db.exec(readFileSync(new URL(`../supabase/migrations/${f}.sql`, import.meta.url), 'utf8')); console.log('ok', f); } catch (e) { console.log('FAIL', f, e.message); process.exit(1); } }
const q = async (s, p) => (await db.query(s, p)).rows;
const u = '11111111-1111-4111-8111-111111111111', o = '22222222-2222-4222-8222-222222222222';
await q(`insert into auth.users values('${u}'),('${o}')`); await q(`insert into profiles values('${u}','premium'),('${o}','premium')`);
const admit = async (user, key, secs = 1000) => { try { return (await q(`select admit_simplijutsu_run($1,$2,'the man','{"seconds":9.6}','{}','h',$3) id`, [user, key, secs]))[0].id; } catch (e) { return e.message; } };
const k = n => `3333333${n}-3333-4333-8333-333333333333`;
let bad = 0; const is = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) bad++; console.log(ok ? 'PASS' : 'FAIL', name, ok ? '' : JSON.stringify(got)); };
is('closed by default', await admit(u, k(1)), 'RUNTIME_NOT_AUTHORIZED');
await q(`update comfy_runtime_gates set enabled=true,licence_confirmed_at=now(),allowed_user_id='${u}',expires_at=now()+interval '1 day',remaining_runs=3 where runtime='simplijutsu-video@1'`);
is('other account', await admit(o, k(1)), 'RUNTIME_NOT_AUTHORIZED');
const r = await admit(u, k(1), 4820);
is('same key, same run', await admit(u, k(1)), r);
is('one at a time', await admit(u, k(2)), 'ACTIVE_JOB');
is('one run taken', (await q(`select remaining_runs r from comfy_runtime_gates where runtime='simplijutsu-video@1'`))[0].r, 2);
is('deadline', (await q(`select round(extract(epoch from execution_deadline-created_at))::int s from comfy_runs where id='${r}'`))[0].s, 4820);
is('job seconds', (await q(`select target_duration_seconds s from jobs`))[0].s, 10);
is('claim', (await q(`select claim_comfy_admin_run('${r}') v`))[0].v, true);
await q(`update comfy_runs set modal_call_id='fc', progress='{"part":1}', created_at=now()-interval '100 seconds' where id='${r}'`);
is('cancel by another', (await q(`select cancel_simplijutsu_run('${r}','${o}') v`))[0].v, false);
is('cancel', (await q(`select cancel_simplijutsu_run('${r}','${u}') v`))[0].v, true);
is('cancel twice', (await q(`select cancel_simplijutsu_run('${r}','${u}') v`))[0].v, false);
is('late finish ignored', (await q(`select finish_comfy_admin_run('${r}',true,null,90) v`))[0].v, false);
is('states', (await q(`select r.status a,j.status b from comfy_runs r join jobs j on j.id=r.job_id`))[0], { a: 'cancelled', b: 'failed' });
// The run is dated 100 s back: just after midnight UTC it belongs to yesterday.
if (Date.now() % 86_400_000 > 200_000) is('cancelled GPU time counted', Math.round((await q(`select comfy_usage('${u}','simplijutsu-video@1') v`))[0].v.today_seconds) , 100);
const r2 = await admit(u, k(2)); is('next run opens', /^[0-9a-f-]{36}$/.test(r2), true);
await q(`select claim_comfy_admin_run('${r2}')`);
await q(`insert into comfy_assets(run_id,owner_id,role,storage_key) values('${r2}','${u}','final','k')`);
is('finish with one output', (await q(`select finish_comfy_admin_run('${r2}',true,null,160) v`))[0].v, true);
is('done cannot be cancelled', (await q(`select cancel_simplijutsu_run('${r2}','${u}') v`))[0].v, false);
is('queued cancel never claimed', await (async () => { const r3 = await admit(u, k(3)); await q(`select cancel_simplijutsu_run('${r3}','${u}')`); return (await q(`select claim_comfy_admin_run('${r3}') v`))[0].v; })(), false);
is('no runs left', await admit(u, k(4)), 'RUNTIME_NOT_AUTHORIZED');
is('no browser access', (await q(`select has_function_privilege('authenticated','cancel_simplijutsu_run(uuid,uuid)','execute') a, has_function_privilege('anon','admit_simplijutsu_run(uuid,uuid,text,jsonb,jsonb,text,integer)','execute') b`))[0], { a: false, b: false });
is('other engines kept', (await q(`select comfy_usage('${u}','viggle-remake@1') v`))[0].v.running, 0);
process.exit(bad ? 1 : 0);
