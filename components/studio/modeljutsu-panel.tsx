"use client";

import { useMemo, useState } from "react";
import { ArrowLeft, ImagePlus, Shield, Sparkles, Video } from "lucide-react";
import Link from "next/link";
import { createClient } from "@/lib/supabase/client";
import { AccessCard } from "@/components/studio/access-card";
import { MODELJUTSU_MAX_SECONDS, missingPromptSections, modelJutsuPromptToSend, type ModelJutsuCharacter } from "@/lib/modeljutsu/config";

const emptyCharacter = (id: number): ModelJutsuCharacter => ({ id, images: [], bigFace: false, clothing: "video", accessories: "video" });

const prepareReferenceImage = async (file: File) => {
  if (file.size <= 3 * 1024 * 1024) return file;
  const bitmap = await createImageBitmap(file);
  const maxDimension = 2048;
  const scale = Math.min(1, maxDimension / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Could not prepare reference image");
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(value => value ? resolve(value) : reject(new Error("Could not prepare reference image")), "image/jpeg", 0.88));
  return new File([blob], `${file.name.replace(/\.[^.]+$/, "")}.jpg`, { type: "image/jpeg" });
};

const prepareFaceCrop = async (file: File) => {
  const bitmap = await createImageBitmap(file);
  const cropSize = Math.min(bitmap.width, bitmap.height) * 0.68;
  const centerX = bitmap.width / 2;
  const centerY = bitmap.height * 0.42;
  const left = Math.max(0, Math.min(bitmap.width - cropSize, centerX - cropSize / 2));
  const top = Math.max(0, Math.min(bitmap.height - cropSize, centerY - cropSize / 2));
  const outputSize = 1024;
  const canvas = document.createElement("canvas");
  canvas.width = outputSize; canvas.height = outputSize;
  const context = canvas.getContext("2d");
  if (!context) { bitmap.close(); throw new Error("Could not prepare face crop"); }
  context.drawImage(bitmap, left, top, cropSize, cropSize, 0, 0, outputSize, outputSize);
  bitmap.close();
  const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(value => value ? resolve(value) : reject(new Error("Could not prepare face crop")), "image/jpeg", 0.9));
  return new File([blob], `${file.name.replace(/\.[^.]+$/, "")}-face-crop.jpg`, { type: "image/jpeg" });
};

export function ModelJutsuPanel() {
  const [sentence, setSentence] = useState("The woman in the video is Character 1.");
  const [seconds, setSeconds] = useState(5);
  const [size, setSize] = useState<480 | 768>(768);
  const [seed, setSeed] = useState(22);
  const [promptMaker, setPromptMaker] = useState(true);
  const [redrawEveryShot, setRedrawEveryShot] = useState(false);
  const [singleTake, setSingleTake] = useState(false);
  const [characters, setCharacters] = useState<ModelJutsuCharacter[]>([emptyCharacter(1)]);
  const [videoName, setVideoName] = useState("");
  const [videoPath, setVideoPath] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [runId, setRunId] = useState("");
  const [dispatched, setDispatched] = useState(true);
  const promptToSend = useMemo(() => modelJutsuPromptToSend({ sentence, seconds, size, seed, promptMaker, redrawEveryShot, smallFaces: false, characters }), [sentence, seconds, size, seed, promptMaker, redrawEveryShot, characters]);
  const missingSections = promptMaker ? [] : missingPromptSections(promptToSend);

  const updateCharacter = (id: number, patch: Partial<ModelJutsuCharacter>) => setCharacters(current => current.map(c => c.id === id ? { ...c, ...patch } : c));
  const upload = async (file: File) => {
    const form = new FormData(); form.append("file", file);
    const response = await fetch("/api/admin/modeljutsu/upload", { method: "POST", body: form });
    const data = await response.json() as { storage_path?: string; error?: string };
    if (!response.ok || !data.storage_path) throw new Error(data.error ?? "Upload failed");
    return data.storage_path;
  };
  // The video goes straight to private storage: the site's own routes cannot receive files over about 4.5 MB.
  const uploadVideo = async (file: File) => {
    const response = await fetch("/api/admin/modeljutsu/upload/video", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mime: file.type, size: file.size }) });
    const data = await response.json() as { bucket?: string; storage_path?: string; token?: string; error?: string };
    if (!response.ok || !data.bucket || !data.storage_path || !data.token) throw new Error(data.error ?? "Upload failed");
    const { error } = await createClient().storage.from(data.bucket).uploadToSignedUrl(data.storage_path, data.token, file, { contentType: file.type });
    if (error) throw new Error(error.message || "Video upload failed");
    return data.storage_path;
  };
  const submit = async () => {
    if (missingSections.length) { setMessage(`Sans Prompt maker, il manque ces sections : ${missingSections.join(", ")}.`); return; }
    if (!videoPath || characters.some(character => character.images.length === 0)) { setMessage("Ajoute la vidéo et au moins une photo pour chaque personnage."); return; }
    setBusy(true); setMessage("");
    try {
      const response = await fetch("/api/admin/comfy/runs", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
        template: "modeljutsu", idempotency_key: crypto.randomUUID(), params: { prompt: promptToSend, seconds, size, seed, prompt_maker: promptMaker, redraw_every_shot: redrawEveryShot, single_take: singleTake, small_faces: false, source_video_path: videoPath, character_images_json: JSON.stringify(characters.map(character => ({ id: character.id, paths: character.images, bigFace: false, clothing: character.clothing, accessories: character.accessories }))) },
      }) });
      const data = await response.json() as { run_id?: string; error?: string; dispatched?: boolean };
      if (!response.ok) throw new Error(data.error ?? "Generation unavailable");
      setRunId(data.run_id ?? "");
      setDispatched(Boolean(data.dispatched));
      setMessage(`Run réservé : ${data.run_id}.`);
    } catch (error) { setMessage(error instanceof Error ? error.message : "Generation unavailable"); }
    finally { setBusy(false); }
  };
  const retryDispatch = async () => {
    if (!runId) return;
    setBusy(true); setMessage("");
    try {
      const response = await fetch(`/api/admin/comfy/runs/${runId}`, { method: "POST" });
      const data = await response.json() as { error?: string; dispatched?: boolean };
      if (!response.ok) throw new Error(data.error ?? "Dispatch unavailable");
      setDispatched(Boolean(data.dispatched));
      setMessage(data.dispatched ? `Run envoyé au worker : ${runId}.` : `Run toujours en attente : ${runId}.`);
    } catch (error) { setMessage(error instanceof Error ? error.message : "Dispatch unavailable"); }
    finally { setBusy(false); }
  };

  return (
    <main className="min-h-screen w-full bg-background p-6 text-foreground lg:p-10"><div className="mx-auto max-w-5xl space-y-6">
      <div className="flex items-center justify-between gap-4"><div><Link href="/admin/studio" className="mb-3 inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="h-4 w-4" />Studio</Link><h1 className="flex items-center gap-2 text-2xl font-semibold"><Sparkles className="h-6 w-6 text-primary" />Model Jutsu · Character Swap</h1><p className="mt-1 text-sm text-muted-foreground">Module privé administrateur · durée maximale {MODELJUTSU_MAX_SECONDS} secondes</p></div><span className="inline-flex items-center gap-2 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-1.5 text-xs text-emerald-300"><Shield className="h-3.5 w-3.5" />Admin only</span></div>
      <section className="grid gap-6 lg:grid-cols-[1.1fr_.9fr]"><div className="space-y-5 rounded-2xl border border-border/60 bg-card/30 p-5">
        <label className="block text-sm font-medium">Vidéo source<span className="mt-2 flex items-center gap-2 rounded-xl border border-dashed border-border/80 p-4 text-sm text-muted-foreground"><Video className="h-4 w-4" /><input type="file" accept="video/mp4,video/webm,video/quicktime" onChange={async event => { const file = event.target.files?.[0]; if (!file) return; try { setBusy(true); setVideoPath(await uploadVideo(file)); setVideoName(file.name); setMessage(""); } catch (error) { setMessage(error instanceof Error ? error.message : "Upload failed"); } finally { setBusy(false); } }} className="min-w-0 flex-1 text-xs" /></span>{videoName && <span className="mt-1 block text-xs text-muted-foreground">{videoName}</span>}</label>
        <label className="block text-sm font-medium">Instruction de remplacement<textarea value={sentence} onChange={event => setSentence(event.target.value)} rows={3} className="mt-2 w-full rounded-xl border border-border/60 bg-background px-3 py-2 text-sm outline-none focus:border-primary/60" /></label>
        <div className="grid gap-4 sm:grid-cols-3"><label className="text-sm">Durée<input type="number" min={1} max={MODELJUTSU_MAX_SECONDS} value={seconds} onChange={event => setSeconds(Math.min(MODELJUTSU_MAX_SECONDS, Math.max(1, Number(event.target.value))))} className="mt-2 w-full rounded-xl border border-border/60 bg-background px-3 py-2" /></label><label className="text-sm">Résolution<select value={size} onChange={event => setSize(Number(event.target.value) as 480 | 768)} className="mt-2 w-full rounded-xl border border-border/60 bg-background px-3 py-2"><option value={768}>768 · recommandé</option><option value={480}>480 · aperçu</option></select><span className="mt-1 block text-xs text-muted-foreground">{size === 768 ? "Une vidéo plus petite sera agrandie avant le rendu." : "Rendu plus rapide, visage moins précis."}</span></label><label className="text-sm">Seed<input type="number" value={seed} onChange={event => setSeed(Number(event.target.value))} className="mt-2 w-full rounded-xl border border-border/60 bg-background px-3 py-2" /></label></div>
        {characters.map(character => <div key={character.id} className="rounded-xl border border-border/60 p-4"><div className="mb-3"><span className="font-medium">Character {character.id}</span><p className="mt-1 text-xs text-muted-foreground">Une seconde image recadrée automatiquement sur le visage sera fournie au modèle.</p></div><label className="flex w-full items-center justify-center gap-2 rounded-lg border border-dashed border-border/80 px-3 py-3 text-sm text-muted-foreground hover:text-foreground"><ImagePlus className="h-4 w-4" /><input type="file" accept="image/png,image/jpeg,image/webp" onChange={async event => { const file = event.target.files?.[0]; if (!file) return; try { setBusy(true); const prepared = await Promise.all([prepareReferenceImage(file), prepareFaceCrop(file)]); const paths = await Promise.all(prepared.map(upload)); updateCharacter(character.id, { images: paths, bigFace: false }); setMessage(""); } catch (error) { setMessage(error instanceof Error ? error.message : "Upload failed"); } finally { setBusy(false); } }} className="min-w-0 flex-1 text-xs" /></label>{character.images.length > 0 && <p className="mt-2 truncate text-xs text-muted-foreground">{character.images.map(path => path.split("/").pop()).join(" · ")}</p>}<div className="mt-3 grid gap-3 sm:grid-cols-2"><label className="text-xs text-muted-foreground">Vêtements<select value={character.clothing} onChange={event => updateCharacter(character.id, { clothing: event.target.value as ModelJutsuCharacter["clothing"] })} className="mt-1 w-full rounded-lg border border-border/60 bg-background px-2 py-2 text-sm text-foreground"><option value="video">Conserver ceux de la vidéo</option><option value="reference">Photo de référence</option></select></label><label className="text-xs text-muted-foreground">Accessoires<select value={character.accessories} onChange={event => updateCharacter(character.id, { accessories: event.target.value as ModelJutsuCharacter["accessories"] })} className="mt-1 w-full rounded-lg border border-border/60 bg-background px-2 py-2 text-sm text-foreground"><option value="video">Conserver ceux de la vidéo</option><option value="reference">Photo de référence</option></select></label></div></div>)}
        <div className="grid gap-3 text-sm sm:grid-cols-2"><label className="flex items-center gap-2 text-muted-foreground"><input type="checkbox" checked={promptMaker} onChange={event => setPromptMaker(event.target.checked)} />Prompt maker</label><label className="flex items-center gap-2 text-muted-foreground" title="Sans changement de plan, jusqu'à 10 s d'une seule traite. Au premier essai, le personnage n’a pas été remplacé."><input type="checkbox" checked={singleTake} onChange={event => setSingleTake(event.target.checked)} />Une seule prise (expérimental)</label><label className="flex items-center gap-2 text-muted-foreground"><input type="checkbox" checked={redrawEveryShot} onChange={event => setRedrawEveryShot(event.target.checked)} />Redraw every shot</label></div>
      </div><aside className="space-y-4 rounded-2xl border border-border/60 bg-card/30 p-5"><div><p className="text-xs font-medium uppercase tracking-wider text-muted-foreground">Prompt envoyé au runtime</p><p className="mt-2 max-h-96 overflow-y-auto whitespace-pre-wrap rounded-xl bg-background/70 p-4 text-sm leading-relaxed">{promptToSend || "Écris une instruction de remplacement."}</p><p className="mt-2 text-xs text-muted-foreground">{promptMaker ? "Le rédacteur Model Jutsu développera ce prompt pendant le run." : (missingSections.length ? `Ce texte sera utilisé tel quel. Sections manquantes : ${missingSections.join(", ")}.` : "Ce texte sera utilisé tel quel. Les choix de vêtements et d’accessoires ne s’appliquent pas.")}</p></div>{message && <div className="rounded-xl border border-primary/25 bg-primary/10 p-4 text-sm">{message}</div>}{runId && <Link href={`/admin/studio?run=${encodeURIComponent(runId)}`} className="block w-full rounded-xl border border-border/60 px-4 py-3 text-center text-sm font-medium hover:bg-muted/50">Suivre ce rendu dans le Studio</Link>}{runId && !dispatched && <button type="button" onClick={() => void retryDispatch()} disabled={busy} className="w-full rounded-xl border border-amber-400/40 bg-amber-400/10 px-4 py-3 text-sm font-semibold text-amber-200 disabled:opacity-50">Relancer le dispatch du run réservé</button>}<button type="button" onClick={() => void submit()} disabled={busy} className="w-full rounded-xl bg-primary px-4 py-3 text-sm font-semibold text-primary-foreground disabled:cursor-not-allowed disabled:opacity-50">{busy ? "Préparation…" : "Réserver la génération"}</button><p className="text-xs text-muted-foreground">La réservation vérifie ton autorisation avant tout appel GPU.</p></aside></section>
      <AccessCard engine="modeljutsu" refresh={runId} />
    </div></main>
  );
}
