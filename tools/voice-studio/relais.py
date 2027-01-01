"""Moteur de voix : va chercher les corrections demandees dans AlphoGen et rend les prises.

Ce PC appelle toujours AlphoGen, jamais l'inverse : rien n'est ouvert vers lui. Laisser la fenetre ouverte pendant le travail.
Reglages dans %USERPROFILE%\\.alphogen-voix\\reglages.json : {"adresse", "cle"}. La cle n'est jamais affichee.
"""
import json, os, shutil, subprocess, sys, tempfile, time, urllib.error, urllib.request
from pathlib import Path
import moteur

MAISON = Path(os.environ.get("ALPHOGEN_VOIX", Path.home() / ".alphogen-voix")); ICI = Path(__file__).parent
ATTENTE = float(os.environ.get("ALPHOGEN_VOIX_ATTENTE", 8)); DUREE_MAX = 25 * 60


class Refuse(Exception): pass


def reglages():
    f = MAISON / "reglages.json"
    if not f.exists(): raise SystemExit("Réglages absents : lancez d'abord Installer.ps1.")
    r = json.loads(f.read_text("utf-8-sig")); a = r["adresse"].rstrip("/")
    if not (a.startswith("https://") or a.startswith("http://localhost:") or a.startswith("http://127.0.0.1:")): raise SystemExit("L'adresse doit commencer par https://")
    return a, r["cle"]


def demander(corps):
    a, cle = reglages()
    q = urllib.request.Request(a + "/api/voice-worker", json.dumps(corps).encode(), {"Content-Type": "application/json", "Authorization": "Bearer " + cle, "User-Agent": "alphogen-voix/1"})
    try:
        with urllib.request.urlopen(q, timeout=130) as r: return json.load(r)
    except urllib.error.HTTPError as e:
        if e.code == 401: raise Refuse("AlphoGen refuse la clé : elle doit être la même dans Vercel (VOICE_STUDIO_WORKER_SECRET).") from None
        if e.code == 409: raise Refuse("Demande annulée ou reprise ailleurs.") from None
        raise


def telecharger(url, f):
    with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "alphogen-voix/1"}), timeout=120) as r, open(f, "wb") as o: shutil.copyfileobj(r, o)


def deposer(f, url, genre):
    with urllib.request.urlopen(urllib.request.Request(url, Path(f).read_bytes(), {"Content-Type": genre, "x-upsert": "true", "User-Agent": "alphogen-voix/1"}, method="PUT"), timeout=300): pass


def faire_prises(job, D, dire):
    r = job["request"]; ref = r["ref"]; telecharger(r["video_url"], D / "video.mp4")
    d = {"video": str(D / "video.mp4"), "sortie": str(D / "prises"), "debut": r["from"], "fin": r["to"], "texte": r["text"], "prises": r["takes"], "graine": r["seed"], "langue": r.get("language", "fr"), "apercu": False,
         "modele": {"debut": ref["from"], "fin": min(ref["to"], ref["from"] + 15), "texte": ref["text"], "morceaux": [(x["from"], x["to"]) for x in ref.get("parts") or []]}}
    (D / "demande.json").write_text(json.dumps(d, ensure_ascii=False), "utf-8"); dire(5)
    # Un programme a part : toute la memoire est rendue des qu'il a fini.
    p = subprocess.Popen([sys.executable, "-u", str(ICI / "moteur.py"), str(D / "demande.json")], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, encoding="utf-8", env={**os.environ, "PYTHONIOENCODING": "utf-8"})
    debut = time.time()
    try:
        for ligne in p.stdout:
            if time.time() - debut > DUREE_MAX: raise moteur.Refus("Trop long : travail arrêté.")
            if ligne.startswith("prise "): n = int(ligne.split()[1]); print("   prise", n, flush=True); dire(10 + round(85 * (n - 1) / r["takes"]))
        p.wait(60)
    finally:
        if p.poll() is None: p.kill()
    f = D / "prises" / "resultat.json"; res = json.loads(f.read_text("utf-8")) if f.exists() else {"etat": "echec", "erreur": "Le moteur s'est arrêté sans rien rendre."}
    if res["etat"] != "pret": raise moteur.Refus(res.get("erreur", "Échec"))
    for x in res["prises"]: deposer(D / "prises" / f"prise_{x['prise']}.wav", job["uploads"][x["prise"] - 1], "audio/wav")
    return {"action": "takes", "takes": [{"file": x["prise"] - 1, "from": x["debut"], "to": x["fin"], "doubts": x["doutes"]} for x in res["prises"]]}


def enregistrer(job, D, dire):
    telecharger(job["video_url"], D / "video.mp4"); telecharger(job["take_url"], D / "prise.wav"); dire(30)
    moteur.enregistrer(D / "video.mp4", D / "prise.wav", job["at"], job["from"], job["to"], job["gain_db"], D / "corrigee.mp4"); dire(60)
    deposer(D / "corrigee.mp4", job["upload"], "video/mp4"); return {"action": "saved"}


def traiter(job):
    qui = {"id": job["id"], "claim_id": job["claim_id"]}; D = Path(tempfile.mkdtemp(prefix="voix-")); print("Demande reçue :", "3 prises" if job["kind"] == "takes" else "enregistrement", flush=True)
    dire = lambda n: demander({"action": "progress", "progress": n, **qui})
    try: demander({**(faire_prises if job["kind"] == "takes" else enregistrer)(job, D, dire), **qui}); print("   terminé", flush=True)
    except Refuse as e: print("  ", e, flush=True)
    except Exception as e:
        print("   échec :", e, flush=True)
        try: demander({"action": "failed", "error": str(e) if isinstance(e, moteur.Refus) else "Le moteur de voix a rencontré un problème. Le détail est dans sa fenêtre.", **qui})
        except Exception as x: print("   AlphoGen n'a pas pu être prévenu :", x, flush=True)
    finally: shutil.rmtree(D, ignore_errors=True)


def main(une_fois=False):
    reglages(); print("Moteur de voix prêt. Laissez cette fenêtre ouverte pendant vos corrections.", flush=True); dernier = None
    while True:
        try:
            job = demander({"action": "claim"})["job"]; dernier = None
            if job: traiter(job); continue
        except KeyboardInterrupt: return
        except Exception as e:
            if str(e) != dernier: dernier = str(e); print("En attente d'AlphoGen :", e, flush=True)
        if une_fois: return
        time.sleep(ATTENTE)


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    try: main("--une-fois" in sys.argv)
    except KeyboardInterrupt: pass
