-- Corrective migration for 20261226_comfy_error_codes.sql, which required two outputs for every runtime.
-- Restores 20261109_comfy_moss_image.sql: expected output count per runtime (H3: raw + final; others: their gate).
-- Kept from 20261226: a run that failed for a known reason keeps that code even when it ends past its deadline.
create or replace function public.finish_comfy_admin_run(p_run uuid, p_success boolean, p_error text, p_seconds numeric)
returns boolean language plpgsql security definer set search_path=public,pg_temp as $$
declare r comfy_runs; expected integer;
begin
  select * into r from comfy_runs where id=p_run for update;
  if not found or r.status<>'running' then return false; end if;
  if r.execution_deadline<=now() then
    p_error:=case when p_success then 'TIMEOUT' else coalesce(nullif(p_error,''),'TIMEOUT') end;
    p_success:=false;
  end if;
  expected := case when r.runtime='h3-video@1' then 2
    else coalesce((select expected_outputs from comfy_runtime_gates where runtime=r.runtime), 1) end;
  if p_success and (select count(*) from comfy_assets where run_id=p_run and withdrawn_at is null)<>expected then
    raise exception 'MISSING_OUTPUTS';
  end if;
  update comfy_runs set status=case when p_success then 'done' else 'failed' end,
    error_code=p_error,generation_seconds=p_seconds,finished_at=now(),finance_status='awaiting_reconciliation'
    where id=p_run;
  update jobs set status=case when p_success then 'done' else 'failed' end,
    current_stage=case when p_success then 'completed' else 'failed' end,
    error_message=case when p_success then null when r.runtime='h3-video@1' then 'H3 generation failed' else 'Generation failed' end where id=r.job_id;
  return true;
end $$;

revoke all on function public.finish_comfy_admin_run(uuid,boolean,text,numeric) from public,anon,authenticated;
grant execute on function public.finish_comfy_admin_run(uuid,boolean,text,numeric) to service_role;
