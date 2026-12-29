import { NextResponse } from "next/server";
import { privateHeaders } from "@/lib/comfy/admin";
import type { GateBlockerCode } from "@/lib/comfy/gate-blockers";

export const BUCKET = "modeljutsu-inputs";
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** Why the gate is closed, for the administrator. */
const CLOSED: Partial<Record<GateBlockerCode, string>> = {
  expired: "Autorisation expirée : choisis une nouvelle date de fin.",
  no_runs_left: "Plus aucun rendu autorisé : augmente le nombre, ou choisis « Sans limite ».",
  gate_disabled: "Les rendus sont en pause : réactive-les.",
};
export const closedText = (blockers: { code: GateBlockerCode }[]) => blockers.map(b => CLOSED[b.code]).find(Boolean) ?? "Le moteur n'est pas encore ouvert pour ce compte.";
/** Closed until the owner switches it on; the page then stays a simulation. */
export const simplijutsuEnabled = () => process.env.COMFY_SIMPLIJUTSU_ENABLED === "true";
export const answer = (body: object, status = 200) => NextResponse.json(body, { status, headers: privateHeaders });
/** `code` picks the sentence the studio shows (hostContract.mjs HOST_CODES); `error` is the detail under it. */
export const refuse = (status: number, code: string, error: string) => answer({ code, error }, status);
export const switchedOff = () => refuse(503, "not_installed", "Le Studio Remplacer est désactivé sur le serveur.");
