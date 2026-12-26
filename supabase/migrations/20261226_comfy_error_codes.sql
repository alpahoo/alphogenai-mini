-- Prepared migration: preserve the executor's concrete error code while still fencing late success.
-- Apply only with the owner-approved migration process.
create or replace function public.finish_comfy_admin_run(p_run uuid, p_success boolean, p_error text, p_seconds numeric)
returns boolean language plpgsql security definer set search_path = public, pg_temp as $$
declare r comfy_runs;
begin
  select * into r from comfy_runs where id=p_run for update;
  if not found or r.status<>'running' then return false; end if;
  -- A late success is always rejected, but the concrete failure code is retained for diagnosis.
  if r.execution_deadline<=now() then
    p_success:=false;
    p_error:=coalesce(nullif(p_error, ''), 'TIMEOUT');
  end if;
  if p_success and (select count(*) from comfy_assets where run_id=p_run and withdrawn_at is null)<>2 then
    raise exception 'MISSING_OUTPUTS';
  end if;
  update comfy_runs set status=case when p_success then 'done' else 'failed' end,
    error_code=coalesce(nullif(p_error, ''), case when p_success then null else 'GENERATION_FAILED' end),
    generation_seconds=p_seconds,finished_at=now(),finance_status='awaiting_reconciliation'
    where id=p_run;
  update jobs set status=case when p_success then 'done' else 'failed' end,
    current_stage=case when p_success then 'completed' else 'failed' end,
    error_message=case when p_success then null else coalesce(nullif(p_error, ''), 'GENERATION_FAILED') end where id=r.job_id;
  return true;
end $$;

revoke all on function public.finish_comfy_admin_run(uuid,boolean,text,numeric) from public,anon,authenticated;
grant execute on function public.finish_comfy_admin_run(uuid,boolean,text,numeric) to service_role;
