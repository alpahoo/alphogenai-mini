-- « Corriger la voix » in Plan unique: a correction belongs either to a podcast block or to a single take.
-- Only voice_fixes changes; the corrections already made are untouched.
alter table public.voice_fixes alter column run_id drop not null;
alter table public.voice_fixes alter column block_id drop not null;
alter table public.voice_fixes add column if not exists take_id uuid references public.single_takes(id) on delete cascade;
alter table public.voice_fixes drop constraint if exists voice_fixes_one_video;
alter table public.voice_fixes add constraint voice_fixes_one_video check (
  (take_id is null and run_id is not null and block_id is not null)
  or (take_id is not null and run_id is null and block_id is null)
);
create index if not exists voice_fixes_take on public.voice_fixes(take_id, created_at) where take_id is not null;
-- One job at a time per take.
create unique index if not exists voice_fixes_one_open_take on public.voice_fixes(take_id)
  where take_id is not null and status in ('waiting','working','save_waiting','saving');
