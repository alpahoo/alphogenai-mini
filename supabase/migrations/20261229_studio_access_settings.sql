-- MiniMax H3 and MOSS: same administrator settings as Model Jutsu (20261228).
-- - the reserved budget no longer blocks a run: spending is tracked, with a monthly alert threshold;
-- - the number of runs can be unlimited; end date, licence, account and on/off switch still apply.
-- Dates, runs left and switches are not changed here. Safe to apply before the site is updated.
alter table public.comfy_admin_gate
  add column if not exists unlimited_runs boolean not null default false,
  add column if not exists monthly_alert_usd numeric check (monthly_alert_usd > 0),
  add column if not exists alert_sent_month text;

update public.comfy_admin_gate set monthly_alert_usd=20 where monthly_alert_usd is null;
update public.comfy_runtime_gates set monthly_alert_usd=20 where runtime='moss-image@1' and monthly_alert_usd is null;

create or replace function public.admit_comfy_admin_run(
  p_user uuid, p_key uuid, p_prompt text, p_params jsonb, p_graph jsonb, p_hash text, p_reference text
) returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare existing uuid; new_job uuid; new_run uuid; user_plan text; daily_limit integer;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_user::text,0));
  select id into existing from comfy_runs where user_id=p_user and idempotency_key=p_key;
  if existing is not null then return existing; end if;
  perform 1 from comfy_admin_gate where id for update;
  if not exists(select 1 from comfy_admin_gate where id and enabled and rights_confirmed_at is not null
      and allowed_user_id=p_user and expires_at>now() and (unlimited_runs or remaining_runs>0)) then
    raise exception 'H3_NOT_AUTHORIZED';
  end if;
  if exists(select 1 from jobs where user_id=p_user and status in ('pending','in_progress')) then raise exception 'ACTIVE_JOB'; end if;
  select coalesce(plan,'free') into user_plan from profiles where id=p_user;
  user_plan := coalesce(user_plan,'free');
  daily_limit := case user_plan when 'premium' then -1 when 'pro' then 50 else 1 end;
  if daily_limit<>-1 and (select count(*) from jobs where user_id=p_user and created_at>now()-interval '24 hours')>=daily_limit then raise exception 'DAILY_QUOTA'; end if;
  insert into jobs(user_id,prompt,status,plan,current_stage,engine_used,target_duration_seconds,metadata)
    values(p_user,p_prompt,'pending',user_plan,'queued','comfy:minimax-h3',(p_params->>'seconds')::integer,
      jsonb_build_object('output_kind','video','template_slug','minimax-h3')) returning id into new_job;
  insert into comfy_runs(job_id,user_id,idempotency_key,runtime,params_effective,resolved_graph_sha256,reference_path)
    values(new_job,p_user,p_key,'h3-video@1',p_params,p_hash,p_reference) returning id into new_run;
  insert into comfy_run_graphs values(new_run,p_graph);
  insert into comfy_dispatch_outbox(run_id) values(new_run);
  update jobs set metadata=metadata||jsonb_build_object('comfy_run_id',new_run) where id=new_job;
  update comfy_admin_gate set committed_usd=committed_usd+0.75,
    remaining_runs=case when unlimited_runs then remaining_runs else remaining_runs-1 end where id;
  return new_run;
end $$;

create or replace function public.admit_comfy_runtime_run(
  p_runtime text, p_template text, p_user uuid, p_key uuid, p_prompt text, p_params jsonb, p_graph jsonb, p_hash text
) returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare existing uuid; new_job uuid; new_run uuid; user_plan text; daily_limit integer; g comfy_runtime_gates;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_user::text, 0));
  select id into existing from comfy_runs where user_id=p_user and idempotency_key=p_key;
  if existing is not null then return existing; end if;
  select * into g from comfy_runtime_gates where runtime=p_runtime for update;
  if not found or not g.enabled or g.licence_confirmed_at is null or g.allowed_user_id is distinct from p_user
     or g.expires_at is null or g.expires_at<=now() or (not g.unlimited_runs and g.remaining_runs<=0) then
    raise exception 'RUNTIME_NOT_AUTHORIZED';
  end if;
  if p_template is null or split_part(p_template,'@',1) <> split_part(p_runtime,'@',1) then
    raise exception 'TEMPLATE_RUNTIME_MISMATCH';
  end if;
  if exists(select 1 from jobs where user_id=p_user and status in ('pending','in_progress')) then raise exception 'ACTIVE_JOB'; end if;
  select coalesce(plan, 'free') into user_plan from profiles where id=p_user;
  user_plan := coalesce(user_plan, 'free');
  daily_limit := case user_plan when 'premium' then -1 when 'pro' then 50 else 1 end;
  if daily_limit<>-1 and (select count(*) from jobs where user_id=p_user and created_at>now()-interval '24 hours')>=daily_limit then raise exception 'DAILY_QUOTA'; end if;
  insert into jobs(user_id,prompt,status,plan,current_stage,engine_used,metadata)
    values(p_user,p_prompt,'pending',user_plan,'queued','comfy:'||split_part(p_template,'@',1),
      jsonb_build_object('output_kind','image','template_slug',split_part(p_template,'@',1))) returning id into new_job;
  insert into comfy_runs(job_id,user_id,idempotency_key,runtime,template_version,params_effective,resolved_graph_sha256,reference_path,reserved_cost_usd)
    values(new_job,p_user,p_key,p_runtime,p_template,p_params,p_hash,null,g.reserve_usd) returning id into new_run;
  insert into comfy_run_graphs values(new_run,p_graph);
  insert into comfy_dispatch_outbox(run_id) values(new_run);
  update jobs set metadata=metadata||jsonb_build_object('comfy_run_id',new_run) where id=new_job;
  update comfy_runtime_gates set committed_usd=committed_usd+g.reserve_usd,
    remaining_runs=case when g.unlimited_runs then remaining_runs else remaining_runs-1 end where runtime=p_runtime;
  return new_run;
end $$;

-- GPU seconds used per runtime, for the spending estimate. A run that never reached the GPU counts for nothing;
-- a failed or running one counts from its creation, up to the engine's own time limit. Days and months: Paris time.
create or replace function public.comfy_usage(p_user uuid, p_runtime text)
returns jsonb language sql stable security definer set search_path=public,pg_temp as $$
  with r as (
    select (created_at at time zone 'Europe/Paris') as at, status,
      case when modal_call_id is null or error_code='GPU_START_TIMEOUT' then 0
        else coalesce(generation_seconds, least(case p_runtime when 'modeljutsu-video@1' then 1200 when 'h3-video@1' then 540 else 300 end,
          extract(epoch from coalesce(finished_at,now())-created_at))) end as s
    from comfy_runs where runtime=p_runtime and user_id=p_user
  ), n as (select now() at time zone 'Europe/Paris' as t)
  select jsonb_build_object(
    'month', to_char(max(n.t),'YYYY-MM'),
    'today_seconds', coalesce(sum(s) filter (where at>=date_trunc('day',t)),0),
    'month_seconds', coalesce(sum(s) filter (where at>=date_trunc('month',t)),0),
    'previous_month_seconds', coalesce(sum(s) filter (where at>=date_trunc('month',t)-interval '1 month' and at<date_trunc('month',t)),0),
    'month_runs', count(*) filter (where s>0 and at>=date_trunc('month',t)),
    'running', count(*) filter (where status in ('queued','running')))
  from n left join r on true
$$;
revoke all on function public.comfy_usage(uuid,text) from public,anon,authenticated;
grant execute on function public.comfy_usage(uuid,text) to service_role;
