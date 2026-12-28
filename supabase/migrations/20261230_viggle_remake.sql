-- Viggle Remake (character replacement in one take): admin only, closed until the owner opens it.
-- Additive: MiniMax H3, MOSS and Model Jutsu admission are unchanged.
alter table public.comfy_runs drop constraint if exists comfy_runs_runtime_check;
alter table public.comfy_runs add constraint comfy_runs_runtime_check
  check (runtime in ('h3-video@1','moss-image@1','modeljutsu-video@1','viggle-remake@1'));

insert into public.comfy_runtime_gates(runtime, reserve_usd, expected_outputs, monthly_alert_usd)
values ('viggle-remake@1', 0.50, 1, 50) on conflict (runtime) do nothing;

insert into public.engines(id,name,type,status,max_duration,gpu,priority)
values('comfy:viggle-remake','Viggle Remake (MiniMax H3)','comfy_workflow','coming_soon',10,'H100',0)
on conflict (id) do nothing;

-- One character replacement being prepared: source clip, photos, texts.
create table if not exists public.remake_projects (
  id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  status text not null default 'preparing' check (status in ('preparing','ready','failed')),
  source_path text not null,
  photo_paths jsonb not null,
  -- The administrator confirmed: AI characters, or people who agreed.
  consent_at timestamptz not null default now(),
  -- What the preparation returned: clip, full, sheet, photos, frames, width, height, cuts.
  media jsonb,
  scene jsonb,
  error_code text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (status <> 'ready' or media is not null)
);
create index if not exists remake_projects_recent on public.remake_projects(user_id, created_at desc);

-- One row per picture asked of a provider, written before sending: its id is the idempotency key.
create table if not exists public.remake_images (
  id uuid primary key,
  project_id uuid not null references public.remake_projects(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  frame integer not null check (frame between 0 and 242),
  provider text not null check (provider in ('metaso','muapi','modal')),
  -- 'uncertain': sent, but the provider never confirmed. May have been counted or billed.
  status text not null default 'submitting' check (status in ('submitting','processing','ready','failed','uncertain')),
  prompt text not null,
  source_path text not null,
  task_id text,
  path text,
  alignment jsonb,
  error_message text,
  -- Our own GPU only: this picture's share of the seconds of its launch.
  gpu_seconds numeric check (gpu_seconds >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (status <> 'ready' or path is not null),
  check (status <> 'processing' or task_id is not null)
);
create index if not exists remake_images_project on public.remake_images(project_id, created_at desc);
create index if not exists remake_images_user on public.remake_images(user_id, provider);

drop trigger if exists remake_projects_updated_at on public.remake_projects;
create trigger remake_projects_updated_at before update on public.remake_projects
  for each row execute function public.update_updated_at_column();
drop trigger if exists remake_images_updated_at on public.remake_images;
create trigger remake_images_updated_at before update on public.remake_images
  for each row execute function public.update_updated_at_column();

-- Server only: no policy means no access for signed-in users.
alter table public.remake_projects enable row level security;
alter table public.remake_images enable row level security;
revoke all on public.remake_projects, public.remake_images from public, anon, authenticated;
grant all on public.remake_projects, public.remake_images to service_role;

create or replace function public.admit_viggle_remake_run(
  p_user uuid, p_key uuid, p_prompt text, p_params jsonb, p_graph jsonb, p_hash text
) returns uuid language plpgsql security definer set search_path = public, pg_temp as $$
declare existing uuid; new_job uuid; new_run uuid; user_plan text; daily_limit integer; g comfy_runtime_gates;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_user::text, 0));
  select id into existing from comfy_runs where user_id=p_user and idempotency_key=p_key;
  if existing is not null then return existing; end if;
  select * into g from comfy_runtime_gates where runtime='viggle-remake@1' for update;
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
    values(p_user,p_prompt,'pending',user_plan,'queued','comfy:viggle-remake',
      round((p_params->>'frames')::numeric/24)::integer,jsonb_build_object('output_kind','video','template_slug','viggle-remake')) returning id into new_job;
  insert into comfy_runs(job_id,user_id,idempotency_key,runtime,template_version,params_effective,resolved_graph_sha256,reference_path,reserved_cost_usd,execution_deadline)
    values(new_job,p_user,p_key,'viggle-remake@1','viggle-remake@1',p_params,p_hash,null,g.reserve_usd,now()+interval '30 minutes') returning id into new_run;
  insert into comfy_run_graphs values(new_run,p_graph);
  insert into comfy_dispatch_outbox(run_id) values(new_run);
  update jobs set metadata=metadata||jsonb_build_object('comfy_run_id',new_run) where id=new_job;
  update comfy_runtime_gates set committed_usd=committed_usd+g.reserve_usd,
    remaining_runs=case when g.unlimited_runs then remaining_runs else remaining_runs-1 end
    where runtime='viggle-remake@1';
  return new_run;
end $$;
revoke all on function public.admit_viggle_remake_run(uuid,uuid,text,jsonb,jsonb,text) from public,anon,authenticated;
grant execute on function public.admit_viggle_remake_run(uuid,uuid,text,jsonb,jsonb,text) to service_role;

-- Same function as 20261229, with the 15-minute limit of this engine and the pictures painted on our own GPU.
-- An unfinished or unclear picture counts as the time elapsed, at most 10 minutes per launch.
create or replace function public.comfy_usage(p_user uuid, p_runtime text)
returns jsonb language sql stable security definer set search_path=public,pg_temp as $$
  with r as (
    select (created_at at time zone 'Europe/Paris') as at, status, true as is_run,
      case when modal_call_id is null or error_code='GPU_START_TIMEOUT' then 0
        else coalesce(generation_seconds, least(case p_runtime when 'modeljutsu-video@1' then 1200 when 'viggle-remake@1' then 900 when 'h3-video@1' then 540 else 300 end,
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
