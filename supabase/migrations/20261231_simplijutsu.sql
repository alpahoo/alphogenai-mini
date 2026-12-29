-- Studio Remplacer (SimpliJutsu: person, thing, style, motion; clips up to 30 s): admin only, closed until the owner opens it.
-- Additive: the other engines keep their admission. To apply before the site is switched on (COMFY_SIMPLIJUTSU_ENABLED).
alter table public.comfy_runs drop constraint if exists comfy_runs_runtime_check;
alter table public.comfy_runs add constraint comfy_runs_runtime_check
  check (runtime in ('h3-video@1','moss-image@1','modeljutsu-video@1','viggle-remake@1','simplijutsu-video@1'));

-- Where a long render is: {part, parts, percent}. Written by the engine, shown on the page.
alter table public.comfy_runs add column if not exists progress jsonb;

insert into public.comfy_runtime_gates(runtime, reserve_usd, expected_outputs, monthly_alert_usd)
values ('simplijutsu-video@1', 0.50, 1, 50) on conflict (runtime) do nothing;

insert into public.engines(id,name,type,status,max_duration,gpu,priority)
values('comfy:simplijutsu','SimpliJutsu (MiniMax H3, LTX 2.3)','comfy_workflow','coming_soon',30,'H100',0)
on conflict (id) do nothing;

-- Same admission as the other engines. The deadline follows the clip: up to 30 s at 1088p needs more than an hour.
create or replace function public.admit_simplijutsu_run(
  p_user uuid, p_key uuid, p_prompt text, p_params jsonb, p_graph jsonb, p_hash text, p_deadline_seconds integer
) returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare existing uuid; new_job uuid; new_run uuid; user_plan text; daily_limit integer; g comfy_runtime_gates;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_user::text, 0));
  select id into existing from comfy_runs where user_id=p_user and idempotency_key=p_key;
  if existing is not null then return existing; end if;
  select * into g from comfy_runtime_gates where runtime='simplijutsu-video@1' for update;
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
    values(p_user,p_prompt,'pending',user_plan,'queued','comfy:simplijutsu',
      round((p_params->>'seconds')::numeric)::integer,jsonb_build_object('output_kind','video','template_slug','simplijutsu')) returning id into new_job;
  insert into comfy_runs(job_id,user_id,idempotency_key,runtime,template_version,params_effective,resolved_graph_sha256,reference_path,reserved_cost_usd,execution_deadline)
    values(new_job,p_user,p_key,'simplijutsu-video@1','simplijutsu@1',p_params,p_hash,null,g.reserve_usd,now()+make_interval(secs=>least(greatest(p_deadline_seconds,600),5400))) returning id into new_run;
  insert into comfy_run_graphs values(new_run,p_graph);
  insert into comfy_dispatch_outbox(run_id) values(new_run);
  update jobs set metadata=metadata||jsonb_build_object('comfy_run_id',new_run) where id=new_job;
  update comfy_runtime_gates set committed_usd=committed_usd+g.reserve_usd,
    remaining_runs=case when g.unlimited_runs then remaining_runs else remaining_runs-1 end
    where runtime='simplijutsu-video@1';
  return new_run;
end $$;
revoke all on function public.admit_simplijutsu_run(uuid,uuid,text,jsonb,jsonb,text,integer) from public,anon,authenticated;
grant execute on function public.admit_simplijutsu_run(uuid,uuid,text,jsonb,jsonb,text,integer) to service_role;

-- Stops one of the caller's own renders. The engine looks at the status every few seconds and then frees the GPU.
-- Only this engine: the others would not notice. The reservation stays, as after a failure.
create or replace function public.cancel_simplijutsu_run(p_run uuid, p_user uuid)
returns boolean language plpgsql security definer set search_path=public,pg_temp as $$
declare cancelled_job uuid;
begin
  update comfy_runs set status='cancelled',finished_at=now(),finance_status='awaiting_reconciliation'
    where id=p_run and user_id=p_user and runtime='simplijutsu-video@1' and status in ('queued','running')
    returning job_id into cancelled_job;
  if cancelled_job is null then return false; end if;
  update jobs set status='failed',current_stage='failed',error_message='Cancelled' where id=cancelled_job;
  return true;
end $$;
revoke all on function public.cancel_simplijutsu_run(uuid,uuid) from public,anon,authenticated;
grant execute on function public.cancel_simplijutsu_run(uuid,uuid) to service_role;

-- Same function as 20261230, with the time limit of this engine.
create or replace function public.comfy_usage(p_user uuid, p_runtime text)
returns jsonb language sql stable security definer set search_path=public,pg_temp as $$
  with r as (
    select (created_at at time zone 'Europe/Paris') as at, status, true as is_run,
      case when modal_call_id is null or error_code='GPU_START_TIMEOUT' then 0
        else coalesce(generation_seconds, least(case p_runtime when 'modeljutsu-video@1' then 1200 when 'viggle-remake@1' then 900 when 'simplijutsu-video@1' then 4260 when 'h3-video@1' then 540 else 300 end,
          extract(epoch from coalesce(finished_at,now())-created_at))) end as s
    from comfy_runs where runtime=p_runtime and user_id=p_user
    union all
    select (created_at at time zone 'Europe/Paris'), 'picture', false,
      coalesce(gpu_seconds, case when status in ('processing','uncertain') then
        least(600, extract(epoch from case when status='processing' then now() else updated_at end-created_at))
          / count(*) over (partition by coalesce(task_id,id::text)) else 0 end)
    from remake_images where p_runtime='viggle-remake@1' and provider='modal' and user_id=p_user
  ), n as (select now() at time zone 'Europe/Paris' as t)
  select jsonb_build_object(
    'month', to_char(max(n.t),'YYYY-MM'),
    'today_seconds', coalesce(sum(s) filter (where at>=date_trunc('day',t)),0),
    'month_seconds', coalesce(sum(s) filter (where at>=date_trunc('month',t)),0),
    'previous_month_seconds', coalesce(sum(s) filter (where at>=date_trunc('month',t)-interval '1 month' and at<date_trunc('month',t)),0),
    'month_runs', count(*) filter (where is_run and s>0 and at>=date_trunc('month',t)),
    'running', count(*) filter (where status in ('queued','running')))
  from n left join r on true
$$;
revoke all on function public.comfy_usage(uuid,text) from public,anon,authenticated;
grant execute on function public.comfy_usage(uuid,text) to service_role;
