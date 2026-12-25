-- PREPARED ONLY. Apply after the owner enables the private Model Jutsu runtime.
-- This runtime is admin-only and has no customer plan or public route.

alter table public.comfy_runs drop constraint if exists comfy_runs_runtime_check;
alter table public.comfy_runs add constraint comfy_runs_runtime_check
  check (runtime in ('h3-video@1','moss-image@1','modeljutsu-video@1'));

insert into public.comfy_runtime_gates(runtime, reserve_usd, expected_outputs)
values ('modeljutsu-video@1', 1.00, 2)
on conflict (runtime) do nothing;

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
     or g.expires_at is null or g.expires_at<=now() or g.remaining_runs<=0 or g.committed_usd+g.reserve_usd>g.budget_usd then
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
  insert into comfy_runs(job_id,user_id,idempotency_key,runtime,template_version,params_effective,resolved_graph_sha256,reference_path,reserved_cost_usd)
    values(new_job,p_user,p_key,'modeljutsu-video@1','modeljutsu@1',p_params,p_hash,null,g.reserve_usd) returning id into new_run;
  insert into comfy_run_graphs values(new_run,p_graph);
  insert into comfy_dispatch_outbox(run_id) values(new_run);
  update jobs set metadata=metadata||jsonb_build_object('comfy_run_id',new_run) where id=new_job;
  update comfy_runtime_gates set remaining_runs=remaining_runs-1, committed_usd=committed_usd+g.reserve_usd where runtime='modeljutsu-video@1';
  return new_run;
end $$;

revoke all on function public.admit_comfy_modeljutsu_run(uuid,uuid,text,jsonb,jsonb,text) from public,anon,authenticated;
grant execute on function public.admit_comfy_modeljutsu_run(uuid,uuid,text,jsonb,jsonb,text) to service_role;

insert into public.engines(id,name,type,status,max_duration,gpu,priority)
values('comfy:modeljutsu','Model Jutsu Character Swap','comfy_workflow','coming_soon',10,'H100',0)
on conflict (id) do nothing;
