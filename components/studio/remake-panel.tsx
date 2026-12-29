"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { ArrowLeft, Check, Shield, Sparkles } from "lucide-react";
import { AccessCard } from "@/components/studio/access-card";
import { prepareReferenceImage, uploadImage, uploadVideo } from "@/components/studio/swap-uploads";
import { FPS, MAX_KEYFRAMES, METASO_FREE_IMAGES, PROVIDERS, SCENE_LIMITS, buildVideoPrompt, sceneProblems, videoPromptProblems, type Provider, type Scene, type SceneText } from "@/lib/remake/config";
import type { ProjectView } from "@/lib/remake/store";

type Picture = ProjectView["images"][number];
type Listed = { id: string; status: string; created_at: string };
const EMPTY: Scene = { replaced: "", character: "", outfit: "", remove: "", setting: "", action: "", sound: "", keyframes: [] };
const card = "space-y-4 rounded-2xl border border-border/60 bg-card/30 p-5";
const field = "mt-1.5 w-full rounded-xl border border-border/60 bg-background px-3 py-2 text-sm outline-none focus:border-primary/60 disabled:opacity-50";
const primary = "rounded-xl bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground disabled:cursor-not-allowed disabled:opacity-50";
const secondary = "rounded-xl border border-border/60 px-3 py-2 text-sm font-medium hover:bg-muted/40 disabled:cursor-not-allowed disabled:opacity-50";
const TEXTS: [SceneText, string, string, number][] = [
  ["replaced", "Personne à remplacer", "the woman with straight light-brown hair and an olive green t-shirt", 2],
  ["character", "Nouveau personnage", "a woman in her late twenties with warm tan skin, freckles…", 3],
  ["outfit", "Sa tenue", "a plain white crew-neck t-shirt with a loose fit and blue jeans", 2],
  ["remove", "Ce qui doit disparaître", "straight hair, light-brown hair, olive green t-shirt", 2],
  ["setting", "Décor et lumière", "a paved terrace with a red brick wall, cloudy daylight, handheld selfie", 2],
  ["action", "Ce qui se passe, du début à la fin", "At 00:00.000 <Subject 1> faces the camera…", 6],
  ["sound", "Ambiance sonore (facultatif)", "light outdoor wind, no voice", 1],
];
const STATUS: Record<Picture["status"], string> = { submitting: "Envoi…", processing: "En cours, souvent 3 à 6 minutes…", ready: "Prête", failed: "Échec", uncertain: "Résultat incertain" };
const seconds = (frame: number) => `${(frame / FPS).toFixed(2).replace(".", ",")} s`;

function alignmentNote(picture: Picture): { text: string; warn: boolean } {
  const a = picture.alignment;
  if (!a) return { text: "", warn: false };
  if (a.state === "ok") return { text: "Décor bien aligné avec la vidéo.", warn: false };
  if (a.state === "adjusted") return { text: `Décor recalé (${Math.round(a.shift_px ?? 0)} pixels d'écart corrigés).`, warn: false };
  if (a.state === "off") return { text: "Cadrage trop différent de la vidéo : refais plutôt cette image.", warn: true };
  return { text: "Alignement du décor non vérifié : compare bien les deux images.", warn: true };
}

/** The clip, stopped on one frame. */
function FrameView({ url, frame, className }: { url: string; frame: number; className?: string }) {
  const video = useRef<HTMLVideoElement>(null);
  const seek = useCallback(() => { if (video.current) video.current.currentTime = (frame + 0.5) / FPS; }, [frame]);
  useEffect(seek, [seek]);
  return <video ref={video} src={url} muted playsInline preload="auto" onLoadedMetadata={seek} className={className} />;
}

async function call(body: Record<string, unknown>) {
  const response = await fetch("/api/admin/remake", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const data = await response.json().catch(() => ({})) as { project?: ProjectView; run_id?: string; dispatched?: boolean; error?: string };
  if (!response.ok) throw new Error(data.error ?? "Le site n'a pas répondu. Réessaie.");
  return data;
}

export function RemakePanel() {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [listed, setListed] = useState<Listed[]>([]);
  const [metasoUsed, setMetasoUsed] = useState(0);
  const [modalOpen, setModalOpen] = useState(false);
  const [project, setProject] = useState<ProjectView | null>(null);
  const [scene, setScene] = useState<Scene>(EMPTY);
  const [chosen, setChosen] = useState<Record<number, string>>({});
  const [provider, setProvider] = useState<Provider>("metaso");
  const [editedPrompt, setEditedPrompt] = useState<string | null>(null);
  const [seed, setSeed] = useState(0);
  const [source, setSource] = useState<{ path: string; name: string } | null>(null);
  const [photos, setPhotos] = useState<{ path: string; name: string }[]>([]);
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const saved = useRef(JSON.stringify(EMPTY));
  const [run, setRun] = useState<{ id: string; dispatched: boolean } | null>(null);

  const refreshList = useCallback(async () => {
    try {
      const response = await fetch("/api/admin/remake", { cache: "no-store" });
      const data = await response.json() as { enabled?: boolean; projects?: Listed[]; metaso_images?: number; modal_images?: boolean; error?: string };
      if (!response.ok) throw new Error(data.error);
      setModalOpen(!!data.modal_images);
      setEnabled(!!data.enabled); setListed(data.projects ?? []); setMetasoUsed(data.metaso_images ?? 0);
    } catch (error) { setMessage(error instanceof Error && error.message ? error.message : "Page indisponible pour le moment."); }
  }, []);
  useEffect(() => { void refreshList(); }, [refreshList]);

  /** `texts`: also replace what is written on the page; never done while pictures are only being followed. */
  const show = useCallback((next: ProjectView, texts: boolean) => {
    setProject(next);
    if (texts) { setScene(next.scene ?? EMPTY); saved.current = JSON.stringify(next.scene ?? EMPTY); setEditedPrompt(null); }
  }, []);
  const act = async (label: string, work: () => Promise<void>) => {
    setBusy(label); setMessage("");
    try { await work(); } catch (error) { setMessage(error instanceof Error ? error.message : "Une erreur est survenue. Réessaie."); }
    finally { setBusy(""); }
  };

  const waiting = project?.images.some(i => i.status === "processing" || i.status === "submitting") ?? false;
  const projectId = project?.id;
  useEffect(() => {
    if (!waiting || !projectId) return;
    let stopped = false, timer: ReturnType<typeof setTimeout>;
    const next = async () => {
      try { const { project: fresh } = await call({ action: "poll", id: projectId }); if (!stopped && fresh) setProject(current => current?.id === fresh.id ? fresh : current); } catch { /* asked again below */ }
      if (!stopped) timer = setTimeout(next, 8_000);
    };
    timer = setTimeout(next, 5_000);
    return () => { stopped = true; clearTimeout(timer); };
  }, [waiting, projectId]);

  // The descriptions are kept as they are written, so that a project can be resumed later.
  const ready = project?.status === "ready";
  useEffect(() => {
    const text = JSON.stringify(scene);
    if (!ready || !projectId || busy || text === saved.current) return;
    const timer = setTimeout(() => {
      saved.current = text;
      call({ action: "save", id: projectId, scene }).catch(() => { saved.current = ""; setMessage("Les descriptions n'ont pas pu être enregistrées. Elles restent sur cette page."); });
    }, 1_500);
    return () => clearTimeout(timer);
  }, [scene, ready, projectId, busy]);

  const media = project?.media ?? null;
  const problems = useMemo(() => sceneProblems(scene), [scene]);
  const autoPrompt = useMemo(() => (media && !problems.length ? buildVideoPrompt(scene, media) : ""), [media, problems, scene]);
  const prompt = editedPrompt ?? autoPrompt;
  const approved = scene.keyframes.map(k => project?.images.find(i => i.id === chosen[k.frame] && i.frame === k.frame && i.status === "ready"));
  const allApproved = approved.length > 0 && approved.every(Boolean);
  const promptIssues = prompt ? videoPromptProblems(prompt, scene.keyframes.length) : [];
  const setText = (key: SceneText, value: string) => { setScene(s => ({ ...s, [key]: value })); };
  const setKeyframes = (keyframes: Scene["keyframes"]) => setScene(s => ({ ...s, keyframes: [...keyframes].sort((a, b) => a.frame - b.frame) }));

  const open = (id: string) => act("open", async () => {
    const response = await fetch(`/api/admin/remake?id=${id}`, { cache: "no-store" });
    const data = await response.json() as { project?: ProjectView; error?: string };
    if (!response.ok || !data.project) throw new Error(data.error ?? "Projet indisponible.");
    setChosen({}); setRun(null); setSeed(0); show(data.project, true);
  });
  const create = () => act("create", async () => {
    if (!source || !photos.length) throw new Error("Ajoute la vidéo et au moins une photo.");
    const id = crypto.randomUUID();
    const { project: made } = await call({ action: "create", id, source: source.path, photos: photos.map(p => p.path), consent });
    if (!made) return;
    setChosen({}); setRun(null); setSeed(0); show(made, true); void refreshList();
    if (made.status === "ready") {
      setBusy("describe");
      const { project: described } = await call({ action: "describe", id });
      if (described) show(described, true);
    }
  });
  const describe = () => act("describe", async () => { const { project: next } = await call({ action: "describe", id: project!.id }); if (next) show(next, true); });
  const retry = () => act("create", async () => { const { project: next } = await call({ action: "prepare", id: project!.id }); if (next) show(next, true); });
  const paint = (...frames: number[]) => act(`paint-${frames.join()}`, async () => {
    const { project: next } = await call({ action: "paint", id: project!.id, pictures: frames.map(frame => ({ image_id: crypto.randomUUID(), frame })), provider, scene });
    if (next) show(next, false);
    void refreshList();
  });
  const render = () => act("render", async () => {
    const data = await call({ action: "render", id: project!.id, key: crypto.randomUUID(), image_ids: approved.map(i => i!.id), prompt, seed });
    if (data.run_id) setRun({ id: data.run_id, dispatched: !!data.dispatched });
    if (data.dispatched === false) setMessage("Rendu réservé, mais pas encore envoyé : ouvre-le dans le Studio pour le relancer.");
  });

  const portrait = !media || media.height > media.width;
  const frameClass = `w-full rounded-xl border border-border/60 bg-black object-contain ${portrait ? "aspect-[480/832]" : "aspect-[832/480]"}`;

  return (
    <main className="min-h-screen w-full bg-background p-6 text-foreground lg:p-10"><div className="mx-auto max-w-5xl space-y-6">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <Link href="/admin/studio" className="mb-3 inline-flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground"><ArrowLeft className="h-4 w-4" />Studio</Link>
          <h1 className="flex items-center gap-2 text-2xl font-semibold"><Sparkles className="h-6 w-6 text-primary" />Viggle Remake · MiniMax H3</h1>
          <p className="mt-1 text-sm text-muted-foreground">Remplace une personne dans une vidéo de 4 à 10 secondes, en une seule prise.</p>
        </div>
        <span className="inline-flex items-center gap-2 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-3 py-1.5 text-xs text-emerald-700 dark:text-emerald-300"><Shield className="h-3.5 w-3.5" />Réservé à l&apos;admin</span>
      </header>

      {enabled === false && <p role="alert" className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 text-sm">Viggle Remake est désactivé sur le serveur (COMFY_REMAKE_ENABLED).</p>}
      {message && <p role="alert" className="sticky top-3 z-10 rounded-xl border border-amber-500/40 bg-background p-4 text-sm shadow-lg">{message}</p>}

      <section className={card}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="font-medium">1. Vidéo et personnage</h2>
          {listed.length > 0 && <label className="text-sm text-muted-foreground">Reprendre un projet
            <select value={project?.id ?? ""} disabled={!!busy} onChange={event => { if (event.target.value) void open(event.target.value); }} className="ml-2 rounded-lg border border-border/60 bg-background px-2 py-1.5 text-sm text-foreground">
              <option value="">Choisir</option>
              {listed.map(p => <option key={p.id} value={p.id}>{new Date(p.created_at).toLocaleString("fr-FR", { dateStyle: "short", timeStyle: "short" })}</option>)}
            </select></label>}
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="text-sm">Vidéo de départ, en un seul plan
            <input type="file" accept="video/mp4,video/webm,video/quicktime" disabled={!!busy} className={field} onChange={event => { const file = event.target.files?.[0]; if (file) void act("upload", async () => setSource({ path: await uploadVideo(file), name: file.name })); }} />
            <span className="mt-1 block text-xs text-muted-foreground">{source ? `Envoyée : ${source.name}` : "Seules les 10 premières secondes sont utilisées."}</span></label>
          <label className="text-sm">Une ou deux photos du nouveau personnage
            <input type="file" multiple accept="image/png,image/jpeg,image/webp" disabled={!!busy} className={field} onChange={event => { const files = [...(event.target.files ?? [])].slice(0, 2); if (files.length) void act("upload", async () => setPhotos(await Promise.all(files.map(async file => ({ path: await uploadImage(await prepareReferenceImage(file)), name: file.name }))))); }} />
            <span className="mt-1 block text-xs text-muted-foreground">{photos.length ? `Envoyées : ${photos.map(p => p.name).join(", ")}` : "Idéalement une de face et une autre sous un angle différent."}</span></label>
        </div>
        <label className="flex items-start gap-2 text-sm text-muted-foreground"><input type="checkbox" className="mt-1" checked={consent} onChange={event => setConsent(event.target.checked)} />Les personnes de la vidéo et des photos sont des personnages IA, ou elles ont donné leur accord.</label>
        <button type="button" className={primary} disabled={!!busy || !source || !photos.length || !consent} onClick={() => void create()}>{busy === "upload" ? "Envoi des fichiers…" : busy === "create" ? "Préparation de la vidéo…" : busy === "describe" ? "Description de la scène…" : "Préparer (gratuit)"}</button>
        {project?.status === "failed" && <div className="space-y-2 text-sm"><p role="alert">{project.error}</p><button type="button" className={secondary} disabled={!!busy} onClick={() => void retry()}>Relancer la préparation</button></div>}
      </section>

      {project && media && <>
        <section className={card}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="font-medium">2. Description de la scène</h2>
            <button type="button" className={secondary} disabled={!!busy} onClick={() => void describe()}>{busy === "describe" ? "Description en cours…" : scene.action ? "Refaire la description" : "Décrire automatiquement"}</button>
          </div>
          <p className="text-sm text-muted-foreground">Écrite par une IA, en anglais : relis-la avant de continuer. Vidéo utilisée : {seconds(media.frames)}.</p>
          {media.cuts.length > 0 && <p role="alert" className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-sm">Changement de plan repéré vers {media.cuts.slice(0, 3).map(seconds).join(", ")}. Le moteur est réglé pour un seul plan : le résultat sera moins sûr.</p>}
          <div className="grid gap-5 lg:grid-cols-[220px_1fr]">
            <video src={media.clip_url} controls playsInline className={`${frameClass} h-fit`} />
            <div className="grid gap-3 sm:grid-cols-2">
              {TEXTS.map(([key, label, example, rows]) => <label key={key} className={`text-sm ${key === "action" ? "sm:col-span-2" : ""}`}>{label}
                <textarea rows={rows} maxLength={SCENE_LIMITS[key]} value={scene[key]} placeholder={example} onChange={event => setText(key, event.target.value)} className={field} /></label>)}
            </div>
          </div>
        </section>

        <section className={card}>
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div><h2 className="font-medium">3. Images clés</h2><p className="mt-1 text-sm text-muted-foreground">Une image de face, et une de profil si la tête tourne. Évite une main devant le visage. Avant de valider, vérifie que les cheveux tombent du même côté sur toutes les images, sinon ils changent d&apos;épaule dans la vidéo.</p></div>
            <label className="text-sm">Outil de retouche<select value={provider} onChange={event => setProvider(event.target.value as Provider)} className={field}>{(Object.keys(PROVIDERS) as Provider[]).map(p => <option key={p} value={p} disabled={p === "modal" && !modalOpen}>{PROVIDERS[p].label}{p === "modal" && !modalOpen ? " (pas encore ouvert)" : ""}</option>)}</select></label>
          </div>
          <p className="text-xs text-muted-foreground">{PROVIDERS[provider].price}.{provider === "metaso" ? ` ${metasoUsed} faite${metasoUsed > 1 ? "s" : ""} depuis cette page, sur ${METASO_FREE_IMAGES} ; celles faites ailleurs comptent aussi.` : provider === "muapi" ? " Le prix exact figure sur ton compte MuAPI." : ""} {provider === "modal" ? "Repeindre toutes les images d'un coup ne démarre le GPU qu'une fois." : "Chaque clic demande une seule image."}</p>
          {provider === "modal" && scene.keyframes.length > 1 && <button type="button" className={primary} disabled={!!busy || problems.length > 0 || waiting} onClick={() => void paint(...scene.keyframes.map(k => k.frame))}>{busy.startsWith("paint-") ? "Envoi…" : `Repeindre les ${scene.keyframes.length} images d'un coup`}</button>}
          {scene.keyframes.map((keyframe, index) => {
            const pictures = project.images.filter(i => i.frame === keyframe.frame);
            return <div key={index} className="space-y-3 rounded-xl border border-border/60 p-4">
              <div className="grid gap-4 sm:grid-cols-[180px_1fr]">
                <FrameView url={media.clip_url} frame={keyframe.frame} className={frameClass} />
                <div className="space-y-3">
                  <label className="block text-sm">Moment : {seconds(keyframe.frame)} (image {keyframe.frame})
                    <input type="range" min={0} max={media.frames - 1} value={keyframe.frame} onChange={event => { const frame = Number(event.target.value); if (!scene.keyframes.some((k, i) => i !== index && k.frame === frame)) setScene(s => ({ ...s, keyframes: s.keyframes.map((k, i) => i === index ? { ...k, frame } : k) })); }} onPointerUp={() => setKeyframes(scene.keyframes)} onKeyUp={() => setKeyframes(scene.keyframes)} className="mt-2 w-full" /></label>
                  <label className="block text-sm">Pose à cet instant<textarea rows={2} maxLength={250} value={keyframe.pose} onChange={event => setKeyframes(scene.keyframes.map((k, i) => i === index ? { ...k, pose: event.target.value } : k))} className={field} /></label>
                  <div className="flex flex-wrap gap-2">
                    <button type="button" className={primary} disabled={!!busy || problems.length > 0 || pictures.some(p => p.status === "processing" || p.status === "submitting")} onClick={() => void paint(keyframe.frame)}>{busy === `paint-${keyframe.frame}` ? "Envoi…" : pictures.length ? "Demander une autre image" : "Repeindre cette image"}</button>
                    {scene.keyframes.length > 1 && <button type="button" className={secondary} disabled={!!busy} onClick={() => setKeyframes(scene.keyframes.filter((_, i) => i !== index))}>Retirer</button>}
                  </div>
                </div>
              </div>
              {pictures.length > 0 && <ul className="grid gap-3 sm:grid-cols-3">{pictures.map(picture => {
                const note = alignmentNote(picture), selected = chosen[keyframe.frame] === picture.id;
                return <li key={picture.id} className={`space-y-2 rounded-xl border p-2 text-xs ${selected ? "border-primary" : "border-border/60"}`}>
                  {/* eslint-disable-next-line @next/next/no-img-element -- private signed address */}
                  {picture.url && <a href={picture.url} target="_blank" rel="noreferrer"><img src={picture.url} alt="Image repeinte" className={frameClass} /></a>}
                  <p className="text-muted-foreground">{PROVIDERS[picture.provider].label} · {STATUS[picture.status]}</p>
                  {picture.error && <p role="alert">{picture.error}</p>}
                  {note.text && <p className={note.warn ? "text-amber-700 dark:text-amber-300" : "text-muted-foreground"}>{note.text}</p>}
                  {picture.status === "ready" && <button type="button" aria-pressed={selected} className={`${secondary} w-full`} onClick={() => setChosen(c => { const next = { ...c }; if (selected) delete next[keyframe.frame]; else next[keyframe.frame] = picture.id; return next; })}>{selected ? <span className="inline-flex items-center gap-1"><Check className="h-3.5 w-3.5" />Validée</span> : "Valider cette image"}</button>}
                </li>;
              })}</ul>}
            </div>;
          })}
          {scene.keyframes.length < MAX_KEYFRAMES && <button type="button" className={secondary} onClick={() => { const free = [Math.round(media.frames / 2), 0, media.frames - 1, Math.round(media.frames / 4), Math.round(media.frames * 0.75)].find(f => !scene.keyframes.some(k => k.frame === f))!; setKeyframes([...scene.keyframes, { frame: free, pose: "" }]); }}>Ajouter une image clé</button>}
          {problems.length > 0 && <p className="text-sm text-muted-foreground">Avant de repeindre, complète : {problems.join(", ")}.</p>}
        </section>

        <section className={card}>
          <h2 className="font-medium">4. Vidéo</h2>
          <label className="block text-sm">Texte complet envoyé au moteur
            <textarea rows={14} value={prompt} onChange={event => setEditedPrompt(event.target.value)} className={`${field} font-mono text-xs leading-relaxed`} /></label>
          {editedPrompt !== null && <div className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground"><span>Texte modifié à la main : il ne suit plus les descriptions ni les images clés.</span><button type="button" className={secondary} onClick={() => setEditedPrompt(null)}>Revenir au texte automatique</button></div>}
          {promptIssues.map(issue => <p key={issue} role="alert" className="text-sm text-amber-700 dark:text-amber-300">{issue}</p>)}
          <label className="block w-48 text-sm">Numéro de tirage<input type="number" min={0} value={seed} onChange={event => setSeed(Math.max(0, Math.floor(Number(event.target.value) || 0)))} className={field} /></label>
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" className={primary} disabled={!!busy || !allApproved || !prompt || promptIssues.length > 0} onClick={() => void render()}>{busy === "render" ? "Lancement…" : "Lancer la vidéo (environ 0,42 $)"}</button>
            <span className="text-sm text-muted-foreground">{allApproved ? "Environ 4 minutes. 2,40 $ au maximum si le rendu se bloque." : "Valide d'abord une image repeinte pour chaque image clé."}</span>
          </div>
          {run && <Link href={`/admin/studio?run=${encodeURIComponent(run.id)}`} className={`${secondary} inline-block`}>Suivre ce rendu dans le Studio</Link>}
        </section>
      </>}

      <AccessCard engine="viggle-remake" refresh={`${run?.id ?? ""}-${project?.images.filter(i => i.status !== "processing" && i.status !== "submitting").length ?? 0}`} />
      <p className="text-xs text-muted-foreground">Powered by <a className="underline" href="https://huggingface.co/Viggle/Viggle-Remake" target="_blank" rel="noreferrer">Viggle Remake</a>, a model derivative of MiniMax H3. Key frames on Modal and Metaso: MiniMax-H3-Image.</p>
    </div></main>
  );
}
