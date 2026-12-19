-- Single take (admin only): one row per paid video (from an image, from references, or the rest of a video).
-- Applied to production on 2026-12-19. Additive: no existing table is touched.

CREATE TABLE IF NOT EXISTS public.single_takes (
  -- Chosen by the page before paying: the same press sent twice hits the primary key.
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  -- 'uncertain': sent, but the provider never confirmed. May have been billed.
  status TEXT NOT NULL DEFAULT 'submitting'
    CHECK (status IN ('submitting', 'processing', 'ready', 'failed', 'uncertain')),
  inputs JSONB NOT NULL,
  prompt TEXT NOT NULL,
  seconds INT NOT NULL CHECK (seconds BETWEEN 2 AND 45),
  resolution TEXT NOT NULL CHECK (resolution IN ('480p', '720p')),
  -- Price confirmed by the administrator, then what the provider says it debited.
  cents INT NOT NULL CHECK (cents > 0),
  billed_cents INT CHECK (billed_cents >= 0),
  request_id TEXT,
  status_url TEXT,
  video_url TEXT,
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (status <> 'ready' OR video_url IS NOT NULL),
  CHECK (status <> 'processing' OR status_url IS NOT NULL)
);

-- One paid take at a time for each administrator.
CREATE UNIQUE INDEX IF NOT EXISTS single_takes_one_open
  ON public.single_takes(user_id) WHERE status IN ('submitting', 'processing');
CREATE INDEX IF NOT EXISTS single_takes_recent ON public.single_takes(user_id, created_at DESC);

DROP TRIGGER IF EXISTS single_takes_updated_at ON public.single_takes;
CREATE TRIGGER single_takes_updated_at BEFORE UPDATE ON public.single_takes
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- Server only: no policy means no access for signed-in users.
ALTER TABLE public.single_takes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.single_takes FROM anon, authenticated;
GRANT ALL ON public.single_takes TO service_role;
