"use client";

import { useState } from "react";
import { X } from "lucide-react";
import { Button, FileButton, Hint } from "@/components/tool-frame/tool-frame";
import type { ReferenceImage } from "./types";

/** The starting image: chosen, dropped here, or removed. */
export function ReferenceDrop({ label, accept, reference, uploading, supported, note, onFile, onClear }: {
  label: string; accept: readonly string[]; reference: ReferenceImage | null; uploading: boolean;
  supported: boolean; note?: string; onFile: (f: File) => void; onClear: () => void;
}) {
  const [over, setOver] = useState(false);
  if (reference) {
    return (
      <div className="tf-item">
        {/* eslint-disable-next-line @next/next/no-img-element -- local or short-lived private image */}
        {reference.previewUrl ? <img className="tf-thumb" src={reference.previewUrl} alt={`${label} choisie`} /> : null}
        <div className="tf-row"><span className="tf-small" style={{ flex: 1, overflowWrap: "anywhere" }}>{reference.name}</span>
          <Button kind="quiet" icon={<X size={14} aria-hidden="true" />} onClick={onClear}>Retirer</Button></div>
      </div>
    );
  }
  return (
    <div className={`tf-drop${over ? " is-over" : ""}`} onDragOver={(e) => { e.preventDefault(); setOver(supported); }} onDragLeave={() => setOver(false)}
      onDrop={(e) => { e.preventDefault(); setOver(false); const f = e.dataTransfer.files?.[0]; if (f && supported && !uploading) onFile(f); }}>
      <div className="tf-row"><FileButton label={`${label} : choisir un fichier`} text={uploading ? "Envoi…" : "Choisir une image"} accept={accept.join(",")} disabled={!supported || uploading} onFile={onFile} /></div>
      <Hint>{note ?? "Facultatif. La vidéo commencera par cette image. PNG, JPEG ou WebP, 10 Mo au plus."}</Hint>
    </div>
  );
}
