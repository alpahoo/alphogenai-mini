"use client";

import { useEffect, useRef, useState } from "react";
import { Download } from "lucide-react";
import { Button } from "@/components/tool-frame/tool-frame";
import type { StudioAsset, StudioRun } from "./types";
import type { StudioState } from "./use-studio";

/** Shown through the signed-in route of this site: an <img> must not depend on a short-lived link to another site. */
export const inlineImage = (assetId: string) => `/api/admin/comfy/media/${encodeURIComponent(assetId)}?inline=1`;

/** Private image; a failed load is retried once through a fresh signed link. */
export function PrivateImage({ asset, s, alt = "Image créée" }: { asset: StudioAsset; s: StudioState; alt?: string }) {
  const [url, setUrl] = useState(inlineImage(asset.id));
  const [failed, setFailed] = useState(false);
  const retried = useRef(false);
  useEffect(() => { retried.current = false; setFailed(false); setUrl(inlineImage(asset.id)); }, [asset.id]);
  if (failed) return <p className="tf-muted">Cette image ne peut pas être affichée pour le moment.</p>;
  return (
    // eslint-disable-next-line @next/next/no-img-element -- private media, must not be proxied or cached
    <img key={url} src={url} alt={alt} decoding="async" onError={async () => {
      if (retried.current) { setFailed(true); return; }
      retried.current = true;
      try { setUrl(await s.signMedia(asset.id, { force: true })); } catch { setFailed(true); }
    }} />
  );
}

function caption(run: StudioRun) {
  const p = run.params_effective ?? {};
  return [p.seed !== undefined && `graine ${p.seed}`, p.steps && `${p.steps} étapes`, p.cfg && `CFG ${p.cfg}`].filter(Boolean).join(" · ");
}

/** Two finished images side by side. */
export function ImageCompare({ s, run }: { s: StudioState; run: StudioRun }) {
  const others = s.compareCandidates(run.id);
  const other = others.find((o) => o.id === s.compareWith) ?? others[0];
  return (<>
    {others.length > 1 && (
      <label className="tf-row"><span>Comparer avec</span>
        <select className="tf-input" value={other?.id} onChange={(e) => s.setCompareWith(e.target.value)}>
          {others.map((o) => <option key={o.id} value={o.id}>{String(o.params_effective?.prompt ?? o.id).slice(0, 60)} ({caption(o)})</option>)}
        </select></label>)}
    <div className="tf-gallery tf-gallery--pair">
      {([["Celle-ci", run], ["L'autre", other]] as const).map(([name, r]) => {
        const asset = r?.assets?.find((a) => a.role === "raw");
        return asset ? <figure key={name}><PrivateImage asset={asset} s={s} alt={name} /><figcaption className="tf-muted tf-small">{name} · {caption(r)}</figcaption></figure> : null;
      })}
    </div>
  </>);
}

/** The original in PNG, a converted copy in JPEG or WebP, and the settings as a file. */
export function ImageDownloads({ s, run, asset }: { s: StudioState; run: StudioRun; asset: StudioAsset }) {
  const save = (href: string, name?: string) => { const a = document.createElement("a"); a.href = href; a.rel = "noopener"; if (name) a.download = name; document.body.appendChild(a); a.click(); a.remove(); };
  const settings = () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify({ run_id: run.id, template: run.template_version, created_at: run.created_at, params: run.params_effective }, null, 2)], { type: "application/json" }));
    save(url, `alphogen-${run.id.slice(0, 8)}-reglages.json`);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return (<>
    <Button icon={<Download size={14} aria-hidden="true" />} onClick={() => void s.download(asset.id)}>Télécharger (PNG)</Button>
    <Button kind="quiet" onClick={() => save(`/api/admin/comfy/media/${encodeURIComponent(asset.id)}?format=jpeg`)}>JPEG</Button>
    <Button kind="quiet" onClick={() => save(`/api/admin/comfy/media/${encodeURIComponent(asset.id)}?format=webp`)}>WebP</Button>
    <Button kind="quiet" onClick={settings}>Fichier des réglages</Button>
  </>);
}
