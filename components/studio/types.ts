export interface StudioAsset { id: string; role: "raw" | "final" | string; mime?: string }

export interface StudioRun {
  id: string;
  job_id?: string;
  status: string;
  error_code: string | null;
  generation_seconds: number | null;
  params_effective?: Record<string, unknown> | null;
  created_at?: string;
  finished_at?: string | null;
  template_version?: string | null;
  runtime?: string | null;
  /** Server-derived: outbox acknowledged, Modal call confirmed, billing state. No ids or secrets. */
  dispatched?: boolean;
  executor_started?: boolean;
  finance_status?: string | null;
  assets?: StudioAsset[];
  /** Short-lived private link to the finished video, for its thumbnail in the list. */
  preview_url?: string | null;
}

export interface Allowance { remaining_runs: number; unlimited_runs?: boolean; committed_usd: number; expires_at: string | null; reserve_usd?: number }

/** Admin cost panel from the server: real gate reservation, configured GPU and a labelled estimate. */
export interface CostInfo {
  reservation_usd: number | null;
  gpu: "L40S" | "H100" | null;
  gpu_source: "server_config" | "executor_code" | null;
  estimate: { low_usd: number; high_usd: number; measured: boolean; basis: string } | null;
}

export interface Readiness { ready: boolean; reason: string; blockers?: { code: string; message: string }[]; allowance: Allowance | null; loaded: boolean; licence_confirmed?: boolean; cost?: CostInfo | null }

export interface ReferenceImage { path: string; previewUrl: string; name: string }

export interface SignedMedia { url: string; expiresAt: number }
