"use client";

import { Maximize2, Upload, X } from "lucide-react";
import { Button, Field, Fold, Hint, Segmented, Step } from "@/components/tool-frame/tool-frame";
import {
  CAMERAS, MAX_IMAGES, MAX_NOTE, MAX_OFFSCREEN, MAX_SCENE, MAX_SCRIPT, MAX_VIDEOS, MAX_VOICES, TAKE_ASPECTS, TAKE_PROVIDERS, TAKE_RESOLUTIONS, TAKE_SECONDS,
  VOICE_MIN_SECONDS, type LanguageKey, type TakeInputs, type TakeMode, type TakeProvider, type TakeReference,
} from "@/lib/single-take";
import { VOICE_SAMPLE_SECONDS, voiceSampleFrom } from "@/lib/voice-sample";
import { send } from "./shared";

const MODES: Record<TakeMode, [string, string]> = {
  image: ["Une image", "C'est la première image exacte. Le modèle invente les voix."],
  references: ["Références", "Images, vidéos et voix enregistrées à suivre. La première image peut différer."],
  extend: ["Une vidéo", "Ajoute de 5 à 45 secondes à une vidéo, pour dépasser la limite de 45 secondes."],
};
const LANGUAGES: Record<LanguageKey, string> = { fr: "Français", en: "Anglais", es: "Espagnol", de: "Allemand", it: "Italien", pt: "Portugais" };
const IMAGE_TYPES = "image/png,image/jpeg,image/webp";
const VIDEO_TYPES = "video/mp4,video/quicktime";
export const SCRIPT_EXAMPLE = `0-4s: VINCENT looks up, calm: "Nom. Prénom." THEO, off camera: "Morel. Théo."
4-7s: Silence. Vincent holds his gaze.
7-12s: VINCENT, quietly: "Le badge, tu l'as eu où ?"`;

export type Edit = (patch: Partial<TakeInputs> | ((now: TakeInputs) => Partial<TakeInputs>)) => void;
type Act = (work: () => Promise<void>) => void;

function FileButton({ label, text = "Choisir", accept, disabled, onFile }: { label: string; text?: string; accept: string; disabled: boolean; onFile: (file: File) => void }) {
  return (
    <label className="sj-btn sj-btn--secondary tf-file" style={{ flex: "none" }}><Upload size={14} aria-hidden="true" /> {text}
      <input type="file" accept={accept} aria-label={label} disabled={disabled}
        onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ""; if (file) onFile(file); }} />
    </label>
  );
}

function References<T extends TakeReference>({ title, hint, items, blank, max, accept, disabled, onChange, onFile }: {
  title: string; hint: string; items: T[]; blank: T; max: number; accept: string; disabled: boolean; onChange: (items: T[]) => void; onFile: (file: File) => void;
}) {
  const set = (n: number, patch: Partial<TakeReference>) => onChange(items.map((x, k) => (k === n ? { ...x, ...patch } : x)));
  return (
    <div className="tf-field">
      <span className="tf-field__label">{title}</span>
      {items.map((r, n) => (
        <div key={n} className="tf-item">
          <div className="tf-row">
            <input className="tf-input" placeholder="https://…" aria-label={`${title} ${n + 1} : adresse`} value={r.url} onChange={(e) => set(n, { url: e.target.value })} />
            <Button kind="icon" ariaLabel={`Retirer : ${title} ${n + 1}`} icon={<X size={16} />} onClick={() => onChange(items.filter((_, k) => k !== n))} />
          </div>
          {accept === IMAGE_TYPES && r.url.startsWith("https://") && (
            // eslint-disable-next-line @next/next/no-img-element -- any public address, only previewed here
            <img src={r.url} alt="" className="tf-thumb" />)}
          <textarea className="tf-input" rows={3} maxLength={MAX_NOTE} placeholder={`Ce qu'il faut en prendre, en anglais : ${hint}`} aria-label={`${title} ${n + 1} : ce qu'il faut en prendre`} value={r.note} onChange={(e) => set(n, { note: e.target.value })} />
        </div>))}
      {items.length < max && (
        <div className="tf-row tf-row--wrap">
          <FileButton label={`Choisir un fichier : ${title}`} accept={accept} disabled={disabled} onFile={onFile} />
          <Button kind="quiet" disabled={disabled} onClick={() => onChange([...items, blank])}>Coller une adresse</Button>
        </div>)}
    </div>
  );
}

function Choice<T extends string | number>({ label, value, options, onChange }: { label: string; value: T; options: readonly (readonly [T, string])[]; onChange: (value: T) => void }) {
  return (
    <Field label={label}>
      <select className="tf-input" value={value} onChange={(e) => onChange(options.find(([key]) => String(key) === e.target.value)![0])}>
        {options.map(([key, text]) => <option key={key} value={key}>{text}</option>)}</select>
    </Field>
  );
}

/** Everything that defines a take. The text the model reads is in English; only the spoken words are not. */
export function TakeSettings({ form, edit, act, busy, onWrite }: { form: TakeInputs; edit: Edit; act: Act; busy: boolean; onWrite: () => void }) {
  const upload = (then: (url: string) => void) => (file: File) => act(async () => then(await send(file)));
  const addVoice = (file: File) => act(async () => {
    const sample = await voiceSampleFrom(file);
    if (sample.seconds < VOICE_MIN_SECONDS) throw new Error(`L'enregistrement doit durer au moins ${VOICE_MIN_SECONDS} secondes.`);
    const url = await send(sample.file);
    edit((now) => ({ voices: [...now.voices, { url, name: "", seconds: sample.seconds }], voices_agreed: false }));
  });
  return (<>
    <Step n={1} title="Point de départ">
      <Segmented ariaLabel="Point de départ" value={form.mode} options={(Object.keys(MODES) as TakeMode[]).map((id) => ({ id, label: MODES[id][0] }))}
        onChange={(mode) => edit(mode === "extend" ? { mode, provider: "muapi" } : { mode })} />
      <Hint>{MODES[form.mode][1]}</Hint>

      {form.mode === "image" && (
        <div className="tf-row">
          <input className="tf-input" aria-label="Adresse de l'image de départ" placeholder="https://…" value={form.image_url} onChange={(e) => edit({ image_url: e.target.value })} />
          <FileButton label="Choisir l'image de départ" accept={IMAGE_TYPES} disabled={busy} onFile={upload((image_url) => edit({ image_url }))} />
        </div>)}

      {form.mode === "extend" && (<>
        <div className="tf-row">
          <input className="tf-input" aria-label="Adresse de la vidéo à continuer" placeholder="https://…" value={form.video_url} onChange={(e) => edit({ video_url: e.target.value })} />
          <FileButton label="Choisir la vidéo à continuer" accept={VIDEO_TYPES} disabled={busy} onFile={upload((video_url) => edit({ video_url }))} />
        </div>
        <Hint>Ou appuyez sur « Continuer cette prise » sous une de vos prises. Les voix viennent de la vidéo : on ne peut pas ajouter d&apos;enregistrement ici.</Hint>
      </>)}

      {form.mode === "references" && (<>
        <References title="Images de référence" hint="VINCENT: his face, hair and navy suit" items={form.images} blank={{ url: "", note: "" }} max={MAX_IMAGES} accept={IMAGE_TYPES} disabled={busy}
          onChange={(images) => edit({ images })} onFile={upload((url) => edit((now) => ({ images: [...now.images, { url, note: "" }] })))} />
        <div className="tf-field"><span className="tf-field__label">Voix (facultatif)</span>
          <Hint>Une personne qui parle seule, sans musique, de 5 à {VOICE_SAMPLE_SECONDS} secondes. Le modèle imite cette voix : il ne joue pas l&apos;enregistrement.</Hint>
          {form.voices.map((v, n) => (
            <div key={v.url} className="tf-item">
              <div className="tf-row">
                <input className="tf-input" maxLength={40} aria-label={`Voix ${n + 1} : personnage`} placeholder="Personnage, comme dans le script : THEO" value={v.name}
                  onChange={(e) => edit({ voices: form.voices.map((x, k) => (k === n ? { ...x, name: e.target.value } : x)) })} />
                <Button kind="icon" ariaLabel={`Retirer la voix ${n + 1}`} icon={<X size={16} />} onClick={() => edit({ voices: form.voices.filter((_, k) => k !== n) })} />
              </div>
              <audio src={v.url} controls preload="none" style={{ width: "100%", height: 36 }} aria-label={`Voix ${n + 1}, ${v.seconds} secondes`} />
            </div>))}
          {form.voices.length > 0 && (
            <label className="tf-row" style={{ alignItems: "flex-start" }}><input type="checkbox" style={{ marginTop: 4 }} checked={form.voices_agreed} onChange={(e) => edit({ voices_agreed: e.target.checked })} />
              <span>Chaque voix est la mienne, ou son propriétaire est d&apos;accord pour cet usage.</span></label>)}
          {form.voices.length < MAX_VOICES && <div className="tf-row"><FileButton text="Ajouter une voix" label="Ajouter un enregistrement de voix" accept="audio/*,video/mp4,video/quicktime" disabled={busy} onFile={addVoice} /></div>}
        </div>
        <References title="Vidéos de référence (facultatif)" hint="the slow camera movement" items={form.videos} blank={{ url: "", note: "", seconds: 0 }} max={MAX_VIDEOS} accept={VIDEO_TYPES} disabled={busy}
          onChange={(videos) => edit({ videos })} onFile={upload((url) => edit((now) => ({ videos: [...now.videos, { url, note: "", seconds: 0 }] })))} />
      </>)}
    </Step>

    <Step n={2} title="Qui et où">
      <Field label="Scène, en anglais">
        <textarea className="tf-input" rows={5} maxLength={MAX_SCENE} value={form.scene} onChange={(e) => edit({ scene: e.target.value })}
          placeholder="VINCENT, an airport security manager in a dark navy suit with a deep, calm voice, sits behind his desk at night." /></Field>
      <Field label="Personne hors champ (facultatif)">
        <textarea className="tf-input" rows={2} maxLength={MAX_OFFSCREEN} value={form.offscreen} onChange={(e) => edit({ offscreen: e.target.value })}
          placeholder="THEO, his 19-year-old son, a light, higher, hesitant voice" /></Field>
    </Step>

    <Step n={3} title="Script" actions={<Button kind="quiet" icon={<Maximize2 size={14} aria-hidden="true" />} onClick={onWrite}>Écrire en grand</Button>}>
      <textarea className="tf-input tf-input--mono" rows={8} maxLength={MAX_SCRIPT} aria-label="Script" value={form.script} onChange={(e) => edit({ script: e.target.value })} placeholder={SCRIPT_EXAMPLE} />
      <Hint>Une ligne par moment, avec ses secondes. Les mots à dire sont entre guillemets.</Hint>
    </Step>
  </>);
}

/** The settings kept under the panel, above the price. */
export function TakeOptions({ form, edit }: { form: TakeInputs; edit: Edit }) {
  return (
    <Fold label="Réglages" summary={`${form.mode === "extend" ? "+" : ""}${form.seconds} s, ${form.resolution}, ${TAKE_PROVIDERS[form.provider]}`}>
      <div className="tf-pair">
        <Choice label={form.mode === "extend" ? "Durée ajoutée" : "Durée"} value={form.seconds} options={TAKE_SECONDS.map((s) => [s as number, `${s} secondes`] as const)} onChange={(seconds) => edit({ seconds })} />
        <Choice label="Définition" value={form.resolution} options={TAKE_RESOLUTIONS.map((r) => [r, r] as const)} onChange={(resolution) => edit({ resolution })} />
        <Choice label="Caméra" value={form.camera} options={(Object.keys(CAMERAS) as TakeInputs["camera"][]).map((k) => [k, CAMERAS[k].label] as const)} onChange={(camera) => edit({ camera })} />
        <Choice label="Langue parlée" value={form.language} options={(Object.keys(LANGUAGES) as LanguageKey[]).map((k) => [k, LANGUAGES[k]] as const)} onChange={(language) => edit({ language })} />
        <Choice label="Fournisseur" value={form.provider} options={(Object.keys(TAKE_PROVIDERS) as TakeProvider[]).filter((k) => k !== "metaso" || form.mode !== "extend").map((k) => [k, TAKE_PROVIDERS[k]] as const)} onChange={(provider) => edit({ provider })} />
        {form.mode === "references" && <Choice label="Format" value={form.aspect} options={TAKE_ASPECTS.map((r) => [r, r] as const)} onChange={(aspect) => edit({ aspect })} />}
      </div>
      <Hint>{form.mode === "extend" ? "Seul MuAPI sait continuer une vidéo."
        : "Le même modèle HappyWan. Metaso coûte environ moitié moins, payé avec ses propres crédits ; vos fichiers partent sur ses serveurs en Chine."}</Hint>
    </Fold>
  );
}
