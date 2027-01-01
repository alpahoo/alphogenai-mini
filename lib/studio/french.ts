/**
 * French wording of « Image et vidéo ». The manifests, the form checks and the server answers stay in English:
 * they are shared with the assistant's model, the Cinema tool and the tests. Only what the page shows goes through here.
 */
import type { ManifestParam, StudioManifest } from "./manifest";

type Words = Pick<ManifestParam, "label" | "help" | "optionLabels">;

const SEED: Words = { label: "Graine", help: "Vide : tirée au hasard. Gardez la même pour refaire un résultat identique." };
const PARAMS: Record<string, Record<string, Words>> = {
  "minimax-h3": {
    prompt: { label: "Description", help: "Décrivez la scène, l'action, les paroles et les sons. L'anglais marche mieux." },
    seconds: { label: "Durée", help: "Pour des paroles, comptez environ 2,5 mots par seconde, plus 1,5 seconde." },
    aspect: { label: "Format", optionLabels: { "9:16": "Vertical", "16:9": "Horizontal", "1:1": "Carré" } },
    quality: { label: "Qualité", optionLabels: { turbo: "Turbo, rapide", full: "Complète, plus lente" }, help: "Avec une image de départ, seul Turbo est possible." },
    resolution: { label: "Taille", help: "704p : en Turbo seulement, 5 secondes au plus, pas de format carré. Plus lent." },
    audio_shift_s: { label: "Avance du son", help: "Recale le son sur l'image après la création. La vidéo d'origine est toujours gardée." },
    seed: SEED,
  },
  "moss-image": {
    prompt: { label: "Description", help: "Décrivez le sujet, le cadrage, la lumière, le style et le texte à écrire. L'anglais marche mieux." },
    aspect: { label: "Format", optionLabels: { "1:1": "Carré", "4:3": "Horizontal 4:3", "3:4": "Vertical 3:4", "16:9": "Large", "9:16": "Haut", "3:2": "Photo horizontale", "2:3": "Photo verticale" } },
    negative_prompt: { label: "À éviter", help: "Ce que l'image ne doit pas montrer. Le réglage officiel est déjà rempli." },
    steps: { label: "Étapes", help: "Réglage officiel : 25. Plus d'étapes, plus de temps de calcul." },
    cfg: { label: "Fidélité au texte (CFG)", help: "Réglage officiel : 2,5." },
    sampler_name: { label: "Méthode de calcul", help: "Réglage officiel : er_sde. Les autres n'ont pas été essayées avec MOSS." },
    scheduler: { label: "Rythme de calcul", help: "Réglage officiel : simple." },
    seed: SEED,
  },
};

/** The same manifest, with French labels. Keys, values, bounds and workflows are untouched. */
export function frenchManifest(manifest: StudioManifest): StudioManifest {
  const words = PARAMS[manifest.slug] ?? {};
  const reference = manifest.studio?.reference;
  return {
    ...manifest,
    params: manifest.params.map((p) => (words[p.key] ? { ...p, help: undefined, ...words[p.key] } : p)),
    ...(manifest.studio && reference ? { studio: { ...manifest.studio, reference: { ...reference, label: "Image de départ" } } } : {}),
  };
}

const EXACT: Record<string, string> = {
  // Form checks
  "Write a prompt to generate": "Écrivez une description.",
  "Write at least 3 characters": "Écrivez au moins 3 caractères.",
  "Choose an option": "Choisissez une option.",
  Required: "À remplir.",
  "Random (chosen by the server)": "Au hasard",
  "(empty)": "(vide)",
  "Fix the highlighted settings.": "Corrigez les réglages signalés.",
  "This combination has no validated workflow. Change the settings.": "Ces réglages ne vont pas ensemble : changez la qualité ou retirez l'image de départ.",
  "This combination has no validated workflow": "Ces réglages ne vont pas ensemble.",
  "These values are already set": "Ces réglages sont déjà en place.",
  // Access
  "Checking GPU authorization…": "Vérification de l'accès…",
  "GPU authorization status unavailable": "L'accès n'a pas pu être vérifié. Rechargez la page.",
  "GPU authorization pending": "L'accès n'est pas ouvert.",
  "A generation is already in progress.": "Une création est déjà en cours : attendez qu'elle se termine.",
  "This runtime is switched off on the server.": "Ce modèle est désactivé dans les réglages Vercel.",
  "The GPU executor is not configured on the server.": "La machine de calcul n'est pas réglée sur le serveur.",
  "GPU authorization is off.": "Les rendus sont en pause : réactivez-les dans « Dépenses et accès ».",
  "This account is not the authorized administrator for this runtime.": "Ce compte n'est pas celui autorisé pour ce modèle.",
  "Model rights are not confirmed.": "Les droits sur ce modèle ne sont pas confirmés.",
  "Licence validation is pending.": "La licence de ce modèle n'est pas confirmée.",
  "The GPU authorization has no valid expiry date.": "L'accès n'a pas de date de fin : choisissez-en une dans « Dépenses et accès ».",
  "No authorized runs left.": "Plus aucun rendu autorisé : ajoutez-en dans « Dépenses et accès ».",
  // Start and follow-up
  "H3 pilot is disabled": "MiniMax H3 est désactivé.",
  "This runtime is disabled": "Ce modèle est désactivé.",
  "Prompt does not meet the current content policy": "Cette description ne respecte pas les règles de contenu.",
  "Invalid reference: this image no longer exists. Remove it or choose another one.": "Cette image n'existe plus : choisissez-en une autre.",
  "Admission refused: authorization, quota or active job": "Lancement refusé : accès fermé, plus de rendu autorisé, ou un rendu déjà en cours.",
  "Invalid request": "Demande invalide.",
  "Request failed": "La demande a échoué.",
  "Run not found": "Cette création est introuvable.",
  "Run status unavailable": "L'état de cette création est indisponible pour le moment.",
  "History unavailable": "Les créations n'ont pas pu être chargées.",
  // States
  Loading: "Ouverture", Reserved: "En attente", "Sent to Modal": "En attente d'une machine", Queued: "En attente", Running: "En cours", Generating: "En cours",
  Completed: "Prête", Failed: "Pas faite", Expired: "Trop long", Cancelled: "Annulée",
  "The executor accepted the request and has not started the run yet.": "La demande est partie. Une machine se prépare.",
  "Budget reserved. The run has not been confirmed as sent to the executor yet.": "La demande n'est pas encore confirmée.",
  "The GPU call is confirmed. Generating and post-processing.": "La machine travaille.",
  "Claimed by the executor. Waiting for the GPU call to be confirmed.": "La machine démarre.",
  "The generation did not complete.": "La création n'est pas allée au bout.",
  "No result before the execution deadline.": "Aucun résultat avant la limite de temps.",
  "The run was cancelled.": "La création a été annulée.",
  "No GPU start was confirmed within 5 minutes. The pending call was cancelled. There is no automatic retry.": "Aucune machine n'a démarré en 5 minutes. La demande a été annulée, sans nouvel essai automatique.",
  "The GPU executor exceeded its result deadline. No result was delivered.": "La machine a dépassé la limite de temps. Aucun résultat.",
  "Stopping the GPU call could not be confirmed. Ask an administrator to check before another attempt.": "L'arrêt de la machine n'est pas confirmé : vérifiez sur Modal avant de relancer.",
  "GPU submission could not be confirmed. Ask an administrator to check before another attempt.": "L'envoi n'est pas confirmé : vérifiez sur Modal avant de relancer.",
  "The GPU adapter needs an administrator update. No GPU request was submitted.": "Le moteur doit être mis à jour. Rien n'a été envoyé.",
  "The run exceeded its execution deadline.": "La création a dépassé la limite de temps.",
  "The GPU authorization expired before the run started.": "L'accès a expiré avant le démarrage.",
  "The executor did not return both files.": "La machine n'a pas rendu tous les fichiers.",
  // Price
  "Measured on 1 run (1:1, default settings, EU, 10 Nov 2026). Varies with steps and format.": "Mesuré sur une image carrée, réglages de départ. Varie avec les étapes et le format.",
  "Estimate from Modal rates; never measured on L40S.": "Estimé d'après les tarifs de Modal, jamais mesuré.",
  "Estimate for a 5 s turbo clip (first pilot; invoice not yet reconciled).": "Estimé pour 5 s en Turbo. Une vidéo plus longue, plus grande ou en qualité complète coûte plus.",
  // Images
  "Reference library unavailable": "Mes images : indisponibles pour le moment.",
  "Library unavailable": "Mes images : indisponibles pour le moment.",
  "Give the reference a name (1 to 40 characters)": "Donnez un nom à l'image (40 caractères au plus).",
  "A reference with this name already exists": "Une image porte déjà ce nom.",
  "Image must be 10 MB or less": "L'image dépasse 10 Mo.",
  "Use a PNG, JPEG or WebP image": "Choisissez une image PNG, JPEG ou WebP.",
  "This image could not be read": "Cette image est illisible.",
  "A running generation is using this reference. Try again when it finishes.": "Une création en cours utilise cette image. Réessayez quand elle sera finie.",
  "Could not delete the reference": "L'image n'a pas pu être supprimée.",
  "Could not check running generations; nothing was deleted": "Rien n'a été supprimé : les créations en cours n'ont pas pu être vérifiées.",
  "Storage upload failed": "L'envoi du fichier a échoué.",
  "Upload failed": "L'envoi du fichier a échoué.",
  "Delete failed": "La suppression a échoué.",
  // Montages
  "This file is not a readable MP4.": "Une des vidéos est illisible.",
  "This file has no video.": "Un des fichiers n'a pas d'image.",
  "Montages unavailable": "Les montages n'ont pas pu être chargés.",
  "Montage unavailable": "Ce montage est indisponible pour le moment.",
  "Montage not found": "Ce montage est introuvable.",
  "Generations unavailable": "Les vidéos choisies n'ont pas pu être lues.",
  "Give the montage a name (1 to 40 characters)": "Donnez un nom au montage (40 caractères au plus).",
  "A clip could not be read": "Une des vidéos n'a pas pu être lue.",
  "These clips are too large to join here": "Ces vidéos sont trop lourdes pour être assemblées ici.",
  "The montage could not be built.": "Le montage n'a pas pu être fait.",
  "Could not delete the montage": "Le montage n'a pas pu être supprimé.",
  // Assistant
  "The assistant is turned off.": "L'assistant est désactivé.",
  "No language model is approved for the assistant yet.": "L'assistant n'a pas encore de modèle choisi.",
  "The language model has no verified pricing, so spending cannot be capped.": "Le prix du modèle de l'assistant n'est pas vérifié : sa dépense ne peut pas être limitée.",
  "The assistant did not answer.": "L'assistant n'a pas répondu.",
  "The assistant sent an unreadable answer.": "La réponse de l'assistant est illisible.",
  "The assistant is unavailable.": "L'assistant est indisponible.",
  "Too many assistant requests. Try again later.": "Trop de questions à la suite. Réessayez plus tard.",
  "The assistant's daily spending limit is reached.": "La limite de dépense du jour de l'assistant est atteinte.",
  "Proposal ready below. Nothing changes until you apply it.": "Proposition prête ci-dessous. Rien ne change avant votre accord.",
  "Your settings changed during this answer. The proposal was checked again against your current settings.": "Vos réglages ont changé entre-temps : la proposition a été revérifiée.",
  "The proposal no longer fits your current settings.": "La proposition ne va plus avec vos réglages actuels.",
  "The reference image changed during this answer, so its proposal was dropped. Ask again.": "L'image de départ a changé entre-temps : la proposition est abandonnée. Reposez la question.",
  "The settings changed since this proposal. Ask again.": "Les réglages ont changé depuis cette proposition. Reposez la question.",
  "This proposal is no longer valid.": "Cette proposition n'est plus valable.",
};

const PATTERNS: [RegExp, (m: RegExpExecArray) => string][] = [
  [/^Clip (\d+) has no audio track\.$/, (m) => `La vidéo ${m[1]} n'a pas de son.`],
  [/^Clip (\d+) cannot be joined with clip 1/, (m) => `La vidéo ${m[1]} n'a pas le même format que la première : choisissez des vidéos de même taille.`],
  [/^Generation (\d+) is not a /, (m) => `La vidéo ${m[1]} ne peut pas être assemblée.`],
  [/^Maximum (\d+) characters$/, (m) => `${m[1]} caractères au plus.`],
  [/^Between (\S+) and (\S+)$/, (m) => `Entre ${m[1]} et ${m[2]}.`],
  [/^Steps of (\S+)$/, (m) => `Par pas de ${m[1]}.`],
  [/^The GPU authorization expired on (\d{4})-(\d\d)-(\d\d)\.$/, (m) => `L'accès a expiré le ${m[3]}/${m[2]}/${m[1]} : choisissez une nouvelle date dans « Dépenses et accès ».`],
  [/^Error code: (.+)$/, (m) => `Code d'erreur : ${m[1]}`],
  [/^Choose (\d+) to (\d+) finished video generations$/, (m) => `Choisissez de ${m[1]} à ${m[2]} vidéos terminées.`],
  [/^You already have (\d+) montages\. Delete one first\.$/, (m) => `Vous avez déjà ${m[1]} montages : supprimez-en un d'abord.`],
  [/^The library is full \((\d+) images\)\. Delete one first\.$/, (m) => `${m[1]} images enregistrées, c'est le maximum : supprimez-en une d'abord.`],
];

/** A known English message in French; anything unknown is shown as it came rather than hidden. */
export function french(message: string): string {
  if (Object.hasOwn(EXACT, message)) return EXACT[message];
  for (const [pattern, say] of PATTERNS) { const m = pattern.exec(message); if (m) return say(m); }
  return message;
}
