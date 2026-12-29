import en from "@/vendor/simplijutsu/locales/en.json";
import fr from "@/vendor/simplijutsu/locales/fr.json";
import { createTranslator } from "@/vendor/simplijutsu/src/copy/translator.mjs";

/** Their French, with our name and where our renders run. */
const OURS: Record<string, string> = {
  "header.title": "Studio Remplacer",
  "run.local": "Lancer le rendu",
  "take.local": "AlphoGen",
  "modes.people.slotHint": "Un portrait net, de face, sur un fond uni. Sans deuxième vue, le visage recadré est ajouté.",
  "announce.installDone": "Le moteur est prêt.",
  "banner.cutsBody": "Le studio fonctionne mieux sur un plan continu.",
  "banner.lostBody": "Le studio a perdu la trace de ce rendu. S'il est toujours en cours, il apparaîtra dans l'historique. Vos entrées sont toujours là.",
  "consent.lead": "Ce studio change qui ou quoi est dans une vidéo.",
  "download.inGallery": "Cet essai est dans l'historique.",
  "drop.usePicker": "Utilisez le bouton pour choisir le fichier.",
  "estimate.one": "Réalisé en une partie, {{time}} sur {{gpu}}",
  "estimate.oneHere": "Réalisé en une partie, {{time}}",
  "estimate.many": "Réalisé en {{count}} parties d'environ {{seconds}} s de vidéo chacune, {{time}} par partie sur {{gpu}}",
  "estimate.manyHere": "Réalisé en {{count}} parties d'environ {{seconds}} s de vidéo chacune, {{time}} par partie",
  "estimate.install": "Le moteur de cette fonction n'est pas prêt.",
  "notice.busy": "Un autre rendu est en cours. Attendez qu'il se termine, puis réessayez.",
  "notice.notInstalled": "Les rendus ne sont pas ouverts en ce moment. Vérifiez « Dépenses et historique », en haut de la page.",
  "run.couldNotStart": "Le rendu n'a pas pu démarrer. Rien n'a été lancé.",
  "banner.failedBody": "Vos entrées sont toujours là. Le détail indique ce qui s'est passé.",
  "notice.hostTimeout": "Le studio n'a pas répondu à temps. Regardez l'historique avant de réessayer.",
  "notice.mediaFailed": "Ce fichier n'a pas pu être lu. Essayez une vidéo MP4 (H.264) ou une image JPG ou PNG.",
  "notice.needsClick": "Appuyez vous-même sur le bouton pour continuer.",
  "notice.noLocalPath": "Cette fonction n'est pas disponible.",
  "notice.pluginUpdated": "Le studio vient d'être mis à jour. Relancez le rendu.",
  "notice.storageFull": "L'espace de fichiers est plein. Supprimez d'anciens résultats, puis réessayez.",
  "page.couldNotOpen": "Le studio n'a pas pu s'ouvrir. Rechargez la page.",
  "progress.cloudKeeps": "Le rendu continue, vous pouvez quitter le studio.",
  "progress.keepsGoing": "Le rendu continue même si vous quittez le studio.",
  "progress.lost": "Le studio a perdu la trace de ce rendu",
  "compare.takeOnly": "Résultat seul",
  "takes.gallery": "Historique",
  "run.couldNotStop": "Le rendu n'a pas pu être arrêté. Il continue.",
};
const SIMULATED: Record<string, string> = {
  "run.local": "Simuler un rendu",
  "take.local": "Simulation",
  "progress.keepsGoing": "Simulation : gardez cette page ouverte.",
  "run.leaveNote": "Simulation : gardez cette page ouverte.",
};

export function createTexts(simulated: boolean) {
  const theirs = createTranslator({ bundles: { en, fr }, language: "fr" });
  const ours = createTranslator({ bundles: { en: { ...OURS, ...(simulated ? SIMULATED : {}) } }, language: "en" });
  return (key: string, fallback?: string, vars?: object): string => {
    const text = ours.t(key, "", vars);
    return text || theirs.t(key, fallback, vars);
  };
}
