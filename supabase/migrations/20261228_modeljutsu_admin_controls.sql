-- Model Jutsu: settings managed by the authorized administrator from the site.
-- - the reserved budget no longer blocks a run: spending is tracked, with a monthly alert threshold;
-- - the number of runs can be unlimited; end date, licence, account and on/off switch still apply;
-- - 30 minutes per run instead of 15: a 10 s clip is made in at least two pieces.
-- H3 and MOSS admission are unchanged.
alter table public.comfy_runtime_gates
  add column if not exists unlimited_runs boolean not null default false,
  add column if not exists monthly_alert_usd numeric check (monthly_alert_usd > 0),
  add column if not exists alert_sent_month text;

update public.comfy_runtime_gates set monthly_alert_usd=50
  where runtime='modeljutsu-video@1' and monthly_alert_usd is null;

create or replace function public.admit_comfy_modeljutsu_run(
  p_user uuid, p_key uuid, p_prompt text, p_params jsonb, p_graph jsonb, p_hash text
) returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare existing uuid; new_job uuid; new_run uuid; user_plan text; daily_limit integer; g comfy_runtime_gates;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_user::text, 0));
  select id into existing from comfy_runs where user_id=p_user and idempotency_key=p_key;
  if existing is not null then return existing; end if;
  select * into g from comfy_runtime_gates where runtime='modeljutsu-video@1' for update;
  if not found or not g.enabled or g.licence_confirmed_at is null or g.allowed_user_id is distinct from p_user
     or g.expires_at is null or g.expires_at<=now() or (not g.unlimited_runs and g.remaining_runs<=0) then
    raise exception 'RUNTIME_NOT_AUTHORIZED';
  end if;
  if exists(select 1 from jobs where user_id=p_user and status in ('pending','in_progress')) then raise exception 'ACTIVE_JOB'; end if;
  select coalesce(plan, 'free') into user_plan from profiles where id=p_user;
  user_plan := coalesce(user_plan, 'free');
  daily_limit := case user_plan when 'premium' then -1 when 'pro' then 50 else 1 end;
  if daily_limit<>-1 and (select count(*) from jobs where user_id=p_user and created_at>now()-interval '24 hours')>=daily_limit then raise exception 'DAILY_QUOTA'; end if;
  insert into jobs(user_id,prompt,status,plan,current_stage,engine_used,target_duration_seconds,metadata)
    values(p_user,p_prompt,'pending',user_plan,'queued','comfy:modeljutsu',
      (p_params->>'seconds')::integer,jsonb_build_object('output_kind','video','template_slug','modeljutsu')) returning id into new_job;
  insert into comfy_runs(job_id,user_id,idempotency_key,runtime,template_version,params_effective,resolved_graph_sha256,reference_path,reserved_cost_usd,execution_deadline)
    values(new_job,p_user,p_key,'modeljutsu-video@1','modeljutsu@1',p_params,p_hash,null,g.reserve_usd,now()+interval '30 minutes') returning id into new_run;
  insert into comfy_run_graphs values(new_run,p_graph);
  insert into comfy_dispatch_outbox(run_id) values(new_run);
  update jobs set metadata=metadata||jsonb_build_object('comfy_run_id',new_run) where id=new_job;
  update comfy_runtime_gates set committed_usd=committed_usd+g.reserve_usd,
    remaining_runs=case when g.unlimited_runs then remaining_runs else remaining_runs-1 end
    where runtime='modeljutsu-video@1';
  return new_run;
end $$;
revoke all on function public.admit_comfy_modeljutsu_run(uuid,uuid,text,jsonb,jsonb,text) from public,anon,authenticated;
grant execute on function public.admit_comfy_modeljutsu_run(uuid,uuid,text,jsonb,jsonb,text) to service_role;

-- GPU seconds used, for the spending estimate. A run that never reached the GPU counts for nothing; a failed or
-- running one counts from its creation, up to the engine's own 20-minute limit. Days and months: Paris time.
create or replace function public.modeljutsu_usage(p_user uuid)
returns jsonb language sql stable security definer set search_path=public,pg_temp as $$
  with r as (
    select (created_at at time zone 'Europe/Paris') as at, status,
      case when modal_call_id is null then 0
        else coalesce(generation_seconds, least(1200, extract(epoch from coalesce(finished_at,now())-created_at))) end as s
    from comfy_runs where runtime='modeljutsu-video@1' and user_id=p_user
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
revoke all on function public.modeljutsu_usage(uuid) from public,anon,authenticated;
grant execute on function public.modeljutsu_usage(uuid) to service_role;
