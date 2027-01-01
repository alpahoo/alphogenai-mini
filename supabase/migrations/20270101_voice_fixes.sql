-- Voice corrections of a finished podcast block: one spoken line said again, with the voice heard in the video.
-- Additive. The work is done for free by the administrator's own computer, which comes to fetch it.
create table if not exists public.voice_fixes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  run_id uuid not null references public.podcast_multishot_runs(id) on delete cascade,
  block_id uuid not null references public.podcast_multishot_blocks(id) on delete cascade,
  -- The block's render this was made for: a block rendered again makes its corrections useless.
  block_attempt integer not null,
  line integer not null check (line >= 0),
  -- What is asked: text, from, to, voice sample (ref), number of takes, seed.
  request jsonb not null,
  status text not null default 'waiting'
    check (status in ('waiting','working','ready','save_waiting','saving','failed','cancelled')),
  -- One entry per take: path, from, to, doubts.
  takes jsonb not null default '[]'::jsonb,
  -- The take kept, and how it is laid: take, shift, from, to, gain_db, base (video it is laid on), expected (video it replaces).
  choice jsonb,
  result_url text,
  original_url text not null,
  progress integer not null default 0 check (progress between 0 and 100),
  claim_id uuid,
  claims integer not null default 0,
  error_message text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (status not in ('save_waiting','saving') or choice is not null)
);
create index if not exists voice_fixes_run on public.voice_fixes(run_id, created_at);
create index if not exists voice_fixes_queue on public.voice_fixes(created_at)
  where status in ('waiting','working','save_waiting','saving');
-- One job at a time per block.
create unique index if not exists voice_fixes_one_open on public.voice_fixes(block_id)
  where status in ('waiting','working','save_waiting','saving');

drop trigger if exists voice_fixes_updated_at on public.voice_fixes;
create trigger voice_fixes_updated_at before update on public.voice_fixes
  for each row execute function public.update_updated_at_column();

alter table public.voice_fixes enable row level security;
revoke all on public.voice_fixes from anon, authenticated;
grant all on public.voice_fixes to service_role;

-- Private: reached only with addresses signed by the server.
insert into storage.buckets(id, name, public, file_size_limit, allowed_mime_types)
values ('voice-fixes', 'voice-fixes', false, 209715200, array['audio/wav','video/mp4'])
on conflict (id) do nothing;
