-- Multi-shot podcast (admin only): one run per attempt, one row per paid video block.
-- Applied to prod (qbrpzmuedfugbhoeytdj) on 2026-12-12 via MCP apply_migration. Dedicated tables rather than podcasts.metadata: other routes rewrite that
-- JSON, and losing a block's request id would mean paying for it twice.

CREATE TABLE IF NOT EXISTS public.podcast_multishot_runs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  podcast_id UUID NOT NULL REFERENCES public.podcasts(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'assembling', 'done', 'failed', 'cancelled')),
  aspect_ratio TEXT NOT NULL CHECK (aspect_ratio IN ('16:9', '9:16')),
  inputs JSONB NOT NULL,
  cents_per_second INT NOT NULL CHECK (cents_per_second > 0),
  max_cents INT NOT NULL CHECK (max_cents > 0),
  -- Money engaged so far, including attempts whose outcome is unknown.
  reserved_cents INT NOT NULL DEFAULT 0 CHECK (reserved_cents >= 0 AND reserved_cents <= max_cents),
  final_url TEXT,
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- A double click must not start two paid runs.
CREATE UNIQUE INDEX IF NOT EXISTS podcast_multishot_one_open_run
  ON public.podcast_multishot_runs(podcast_id)
  WHERE status IN ('active', 'assembling', 'failed');

CREATE TABLE IF NOT EXISTS public.podcast_multishot_blocks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id UUID NOT NULL REFERENCES public.podcast_multishot_runs(id) ON DELETE CASCADE,
  block_index INT NOT NULL CHECK (block_index >= 0),
  seconds INT NOT NULL CHECK (seconds BETWEEN 2 AND 45),
  prompt TEXT NOT NULL,
  -- 'uncertain': sent, but the provider never confirmed. May have been billed.
  status TEXT NOT NULL DEFAULT 'planned'
    CHECK (status IN ('planned', 'submitting', 'processing', 'ready', 'failed', 'uncertain')),
  attempt INT NOT NULL DEFAULT 0 CHECK (attempt >= 0),
  request_id TEXT,
  status_url TEXT,
  response_url TEXT,
  video_url TEXT,
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (run_id, block_index),
  CHECK (status <> 'ready' OR video_url IS NOT NULL)
);

DROP TRIGGER IF EXISTS podcast_multishot_runs_updated_at ON public.podcast_multishot_runs;
CREATE TRIGGER podcast_multishot_runs_updated_at BEFORE UPDATE ON public.podcast_multishot_runs
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();
DROP TRIGGER IF EXISTS podcast_multishot_blocks_updated_at ON public.podcast_multishot_blocks;
CREATE TRIGGER podcast_multishot_blocks_updated_at BEFORE UPDATE ON public.podcast_multishot_blocks
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- Server only: no policy means no access for signed-in users.
ALTER TABLE public.podcast_multishot_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.podcast_multishot_blocks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.podcast_multishot_runs, public.podcast_multishot_blocks FROM anon, authenticated;
GRANT ALL ON public.podcast_multishot_runs, public.podcast_multishot_blocks TO service_role;
