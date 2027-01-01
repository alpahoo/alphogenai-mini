"""Mini studio : redit une replique avec la voix entendue dans la video, puis la cale sur les levres.

    python moteur.py demande.json [--prises dossier]     (--prises : cale des prises deja faites, sans les refaire)

demande.json : {"video", "sortie", "debut", "fin", "texte", "modele": {"debut", "fin", "texte", "morceaux"}, "langue": "fr", "prises": 3, "graine": 1, "version": "complete"}
Resultat : prise_N.wav (la voix seule), prise_N.mp4 (apercu complet), resultat.json. La video d'origine n'est jamais modifiee.
"""
import difflib, json, os, re, subprocess, sys, threading, time, unicodedata
from pathlib import Path
import numpy as np

SR = 48000
X = int(.010 * SR)
ICI = Path(os.environ.get("QWEN_TTS_DIR", Path.home() / "qwen-tts"))
LANGUES = {"fr": "French", "en": "English", "es": "Spanish", "de": "German", "it": "Italian", "pt": "Portuguese"}
VERSIONS = {"complete": ("model17", 13.0), "petite": ("model", 7.0)}  # dossier, memoire libre exigee (Go)


class Refus(Exception):
    """Probleme a expliquer tel quel a l'utilisateur."""


def ffmpeg(*args):
    import imageio_ffmpeg
    subprocess.run([imageio_ffmpeg.get_ffmpeg_exe(), "-y", "-v", "error", *map(str, args)], check=True)


def morceaux(m):
    """Le modele de voix : un passage, ou plusieurs repliques courtes de la meme personne mises bout a bout."""
    return [tuple(x) for x in m.get("morceaux") or [(m["debut"], m["fin"])]]


def extrait(orig, m):
    """Le son du modele. Entre deux repliques, une courte pause : les mots ne se collent pas."""
    f = int(.01 * SR); bouts = []
    for t, z in morceaux(m):
        y = orig[int(t * SR):int(z * SR)].copy()
        if len(y) < 2 * f: continue
        y[:f] *= np.linspace(0, 1, f); y[-f:] *= np.linspace(1, 0, f); bouts += [y, np.zeros(int(.15 * SR))]
    return np.concatenate(bouts[:-1])


def lire_demande(d):
    if not str(d.get("texte", "")).strip(): raise Refus("Le texte à redire est vide.")
    if len(d["texte"]) > 400: raise Refus("Texte trop long : 400 caractères au plus par réplique.")
    if not 0 <= d["debut"] < d["fin"]: raise Refus("Le début de la réplique doit être avant sa fin.")
    if d["fin"] - d["debut"] > 20: raise Refus("Réplique trop longue : 20 secondes au plus.")
    m = d["modele"]
    if not 3 <= sum(f - t for t, f in morceaux(m)) <= 20 or any(f <= t for t, f in morceaux(m)): raise Refus("Le modèle de voix doit durer de 3 à 15 secondes.")
    if not str(m.get("texte", "")).strip(): raise Refus("Le texte du modèle de voix manque.")
    if not 1 <= d.get("prises", 3) <= 5: raise Refus("De 1 à 5 prises a la fois.")
    if d.get("langue", "fr") not in LANGUES: raise Refus("Langue inconnue du moteur de voix.")
    if d.get("version", "complete") not in VERSIONS: raise Refus("Version de voix inconnue.")
    return d


def simple(mot):
    s = unicodedata.normalize("NFD", mot.lower())
    return re.sub(r"[^a-z0-9]", "", "".join(c for c in s if not unicodedata.combining(c)))


def regrouper(mots):
    """Les signes seuls disparaissent ; « qu 'en », « peut -on » redeviennent un seul mot, qu'on ne coupe jamais."""
    out = []
    for t, a, b in mots:
        t = t.strip()
        if not simple(t): continue
        if out and (t[0] in "'’-" or out[-1][0][-1] in "'’-"): out[-1] = (out[-1][0] + t, out[-1][1], b)
        else: out.append((t, a, b))
    return out


def reperes(nouveaux, anciens):
    """Debuts des memes mots dans les deux sons, meme quand le texte a change autour."""
    m = difflib.SequenceMatcher(None, [simple(w[0]) for w in nouveaux], [simple(w[0]) for w in anciens], autojunk=False)
    return [(nouveaux[i + k][1], anciens[j + k][1]) for i, j, n in m.get_matching_blocks() for k in range(n)]


def en_lettres(n):
    """L'ecoute ecrit « 20 » pour « vingt » : les nombres sont compares en lettres (francais seulement)."""
    u = "zéro un deux trois quatre cinq six sept huit neuf dix onze douze treize quatorze quinze seize".split()
    if n < 17: return u[n]
    if n < 20: return "dix " + u[n - 10]
    if n < 100:
        d = min(n // 10, 6) if n < 80 else 8; r = n - 10 * d
        return ["vingt", "trente", "quarante", "cinquante", "soixante", "", "quatre vingt"][d - 2] + (" et" if r in (1, 11) and d < 8 else "") + (" " + en_lettres(r) if r else "")
    base, mot = (1000, "mille") if n >= 1000 else (100, "cent"); c, r = divmod(n, base)
    return (en_lettres(c) + " " if c > 1 else "") + mot + (" " + en_lettres(r) if r else "")


def mots_differents(dit, voulu):
    if _langue == "fr": dit, voulu = (re.sub(r"\d{1,6}", lambda x: f" {en_lettres(int(x[0]))} ", t) for t in (dit, voulu))
    a, b = ([simple(x) for x in re.split(r"[\s'’-]+", t) if simple(x)] for t in (dit, voulu))
    rond = lambda x: x[:-1] if len(x) > 4 and x[-1] in "sx" else x  # un pluriel muet ne s'entend pas
    m = difflib.SequenceMatcher(None, [rond(x) for x in a], [rond(x) for x in b], autojunk=False)
    return [" ".join(b[j1:j2]) or " ".join(a[i1:i2]) for op, i1, i2, j1, j2 in m.get_opcodes() if op != "equal"]


_oreille = None; _langue = "fr"
def ecouter(y):
    global _oreille
    import librosa
    from faster_whisper import WhisperModel
    _oreille = _oreille or WhisperModel("small", device="cpu", compute_type="int8", cpu_threads=min(8, os.cpu_count() or 4))
    z = librosa.resample(y, orig_sr=SR, target_sr=16000).astype("float32")
    seg = list(_oreille.transcribe(z, language=_langue, word_timestamps=True, condition_on_previous_text=False)[0])
    return regrouper([(w.word, w.start, w.end) for g in seg for w in g.words]), " ".join(g.text.strip() for g in seg)


def niveau(y, n=960): return np.sqrt(np.convolve(y ** 2, np.ones(n) / n, "same"))


def vrai_debut(r, x):
    """L'ecoute place parfois un mot au debut de la pause qui le precede : on avance jusqu'au son (r : niveau)."""
    i = j = max(0, int(x * SR)); seuil = r.max() * .03
    while j < len(r) and r[j] < seuil and j - i < .5 * SR: j += 48
    return j / SR if j < len(r) and r[j] >= seuil else x


def parole(y):
    r = niveau(y); k = np.where(r > r.max() * .04)[0] / SR
    return max(0, k[0] - .02), min(len(y) / SR, k[-1] + .10)


def poser(q, orig, a, b, dossier, nom, mots_orig):
    """q : la prise. orig : tout le son d'origine (mono). a, b : la replique dans la video."""
    import librosa, soundfile as sf
    from scipy.ndimage import gaussian_filter1d
    mots, texte = ecouter(q)
    s, e = parole(q); s = max(.01, s); e = min(len(q) / SR - .01, e)
    da, db = parole(orig[int(a * SR):int(b * SR)]); t0, fin = a + da, a + db
    r = niveau(q)
    def calme(t):
        g = np.arange(max(s, t - .05), t + .05, .004); return float(g[np.argmin([r[min(len(r) - 1, int(x * SR))] for x in g])])
    cut, T = [s], [t0]
    for x, y in reperes(mots, mots_orig):
        y += a
        if x - cut[-1] < .3 or y - T[-1] < .3 or e - x < .15 or fin - y < .15: continue
        if not .6 < (x - cut[-1]) / (y - T[-1]) < 1.35: continue
        c = calme(x); cut.append(c); T.append(y + c - x)
    cut.append(e); T.append(min(fin, T[-1] + (e - cut[-2]) / .9))
    reel = [(cut[i + 1] - cut[i]) / (T[i + 1] - T[i]) for i in range(len(cut) - 1)]
    tempo = [max(t, .9) for t in reel]  # jamais trainant : ce qui manque devient une courte pause
    new = np.zeros(len(orig)); souffles = []
    for i, v in enumerate(tempo):
        a0 = max(0, cut[i] - .04); f1, f2 = dossier / f"_{nom}_{i}.wav", dossier / f"_{nom}_{i}b.wav"
        sf.write(f1, q[int(a0 * SR):int((cut[i + 1] + .04) * SR)], SR)
        ffmpeg("-i", f1, "-af", f"rubberband=tempo={v}:pitchq=quality:channels=together", "-ar", SR, f2)
        y, _ = sf.read(f2); f1.unlink(); f2.unlink()
        p = int((cut[i] - a0) / v * SR); n = int(min(T[i + 1] - T[i], (cut[i + 1] - cut[i]) / v) * SR) + 2 * X
        y = np.pad(y, (X, X + n))[p:p + n]; w = np.ones(n); w[:2 * X] = np.linspace(0, 1, 2 * X)
        vide = (T[i + 1] - T[i]) * SR - (n - 2 * X); long = vide > .1 * SR and i < len(tempo) - 1
        fo = int(.07 * SR) if long else 2 * X
        w[-fo:] = np.cos(np.linspace(0, np.pi / 2, fo)) ** 2 if long else np.linspace(1, 0, fo)
        j = max(0, int(T[i] * SR) - X); n = min(n, len(new) - j); new[j:j + n] += (y * w)[:n]
        if long: souffles.append((j + n - int(.01 * SR), int(T[i + 1] * SR) - int(.03 * SR)))
    i0, i1 = max(0, int((t0 - .03) * SR)), min(len(orig), int((fin + .05) * SR))
    # meme couleur de son et meme volume que la voix d'origine a cet endroit
    sp = lambda z: np.sqrt(np.mean(np.abs(librosa.stft(z, n_fft=2048)) ** 2, axis=1)) + 1e-5
    vieux, y = orig[i0:i1], new[i0:i1]
    g = np.clip(gaussian_filter1d(np.log(sp(vieux) / sp(y)), 40), -.9, 1.2)
    y = librosa.istft(librosa.stft(y, n_fft=2048) * np.exp(g)[:, None], length=len(y))
    y *= np.sqrt(np.mean(vieux ** 2) / np.mean(y ** 2)); y = np.clip(y, -.95, .95)
    for p, z in souffles:  # les pauses gardent la vraie respiration de la video
        if z - p < int(.06 * SR): continue
        v = np.ones(z - p); f = int(.02 * SR); v[:f] = np.linspace(0, 1, f); v[-f:] = np.linspace(1, 0, f); y[p - i0:z - i0] += orig[p:z] * v
    return y, i0, i1, texte, [round(float(t), 2) for t in reel]


def hauteur(y):
    import librosa
    h = librosa.pyin(librosa.resample(y, orig_sr=SR, target_sr=16000), fmin=60, fmax=400, sr=16000, frame_length=1024, hop_length=256)[0]
    return float(np.nanmedian(h)) if np.isfinite(h).any() else 0.


def controler(y, orig, i0, i1, a, mots_orig, voulu, tempo):
    """Chaque doute est signale : le moteur n'affirme jamais qu'une prononciation est bonne."""
    doutes = []; z = np.concatenate([np.zeros(SR // 4), y, np.zeros(SR // 4)]); mots, dit = ecouter(z); r, ro = niveau(z), niveau(orig)
    diff = mots_differents(dit, voulu)
    if diff: doutes.append("Mots à réécouter : " + ", ".join(diff[:4]))
    ecarts = [abs((vrai_debut(r, x) - .25 + i0 / SR) - vrai_debut(ro, t + a)) for x, t in reperes(mots, mots_orig)]
    ecart = max(ecarts[1:] or [0.])
    if ecart > .15: doutes.append(f"Lèvres : jusqu'à {ecart:.1f} s d'écart".replace(".", ","))
    if max(tempo) > 1.25: doutes.append("Passage accéléré")
    ton = 12 * np.log2(max(hauteur(y), 1) / max(hauteur(orig[i0:i1]), 1))
    if abs(ton) > 2.5: doutes.append("Voix plus " + ("aiguë" if ton > 0 else "grave") + " que dans la vidéo")
    return {"entendu": dit, "ecart_max": round(float(ecart), 2), "ecart_ton": round(float(ton), 1), "doutes": doutes}


def redire(d, orig, dossier, dire):
    import psutil, librosa
    nom, besoin = VERSIONS[d.get("version", "complete")]; libre = psutil.virtual_memory().available / 1e9
    if libre < besoin: raise Refus(f"Pas assez de mémoire libre sur l'ordinateur : {libre:.0f} Go, il en faut {besoin:.0f}. Fermez les gros programmes, puis relancez.")
    def garde():
        while True:
            if psutil.virtual_memory().available < .9e9:
                (dossier / "resultat.json").write_text(json.dumps({"etat": "echec", "erreur": "Mémoire presque pleine : travail arrêté pour protéger l'ordinateur."}), "utf-8"); os._exit(3)
            time.sleep(.3)
    threading.Thread(target=garde, daemon=True).start()
    import torch; from qwen_tts import Qwen3TTSModel
    torch.set_num_threads(max(2, (os.cpu_count() or 4) // 2)); dire("chargement de la voix")
    m = Qwen3TTSModel.from_pretrained(str(ICI / nom), device_map="cpu", dtype=torch.float32); mo = d["modele"]
    p = m.create_voice_clone_prompt(ref_audio=(extrait(orig, mo).astype("float32"), SR), ref_text=mo["texte"], x_vector_only_mode=False)
    maxi = int(12.5 * 2.5 * max(d["fin"] - d["debut"], len(d["texte"]) / 15)) + 25
    for k in range(d.get("prises", 3)):
        dire(f"prise {k + 1}"); torch.manual_seed(d.get("graine", 1) + k)
        w, sr = m.generate_voice_clone(text=d["texte"], language=LANGUES[d.get("langue", "fr")], voice_clone_prompt=p, max_new_tokens=maxi)
        yield librosa.resample(np.asarray(w[0], dtype="float32"), orig_sr=sr, target_sr=SR)


def monter(video, son, sortie):
    """La meme image, avec un autre son."""
    import soundfile as sf
    f = Path(str(sortie) + ".wav"); sf.write(f, son, SR)
    ffmpeg("-i", video, "-i", f, "-map", "0:v:0", "-map", "1:a:0", "-c:v", "copy", "-c:a", "aac", "-b:a", "256k", "-movflags", "+faststart", sortie); f.unlink()


def melanger(st, voix, place, de, a, gain_db):
    """Le son d'origine se tait de « de » a « a » ; la voix, posee a « place » (secondes), n'y sort jamais. Comme l'apercu de la page."""
    n = len(st); i0, i1 = max(0, round(de * SR)), min(n, round(a * SR)); w = np.zeros(n)
    w[i0:i1] = 1; f = min(round(.015 * SR), (i1 - i0) // 2)
    w[i0:i0 + f] = np.linspace(0, 1, f); w[i1 - f:i1] = np.linspace(1, 0, f)
    v = np.zeros(n); j = round(place * SR); q0, q1 = max(0, -j), min(len(voix), n - j)
    if q1 > q0:
        y = voix[q0:q1] * 10 ** (gain_db / 20); g = min(f, len(y) // 2)
        y[:g] *= np.linspace(0, 1, g); y[len(y) - g:] *= np.linspace(1, 0, g); v[j + q0:j + q1] = y
    return np.clip(st * (1 - w)[:, None] + (v * w)[:, None], -.99, .99)


def enregistrer(video, prise, place, de, a, gain_db, sortie):
    import soundfile as sf
    s = Path(str(sortie) + ".origine.wav"); ffmpeg("-i", video, "-vn", "-ac", 2, "-ar", SR, "-c:a", "pcm_f32le", s)
    st, _ = sf.read(s); s.unlink(); voix, _ = sf.read(prise); monter(video, melanger(st, voix, place, de, a, gain_db), sortie)


def lancer(d, deja=None, dire=lambda t: print(t, flush=True)):
    global _langue
    import soundfile as sf, librosa
    d = lire_demande(d); _langue = d.get("langue", "fr"); S = Path(d["sortie"]); S.mkdir(parents=True, exist_ok=True); t = time.time()
    ffmpeg("-i", d["video"], "-vn", "-ac", 2, "-ar", SR, "-c:a", "pcm_f32le", S / "origine.wav")
    st, _ = sf.read(S / "origine.wav"); orig = st.mean(1); a, b = d["debut"], min(d["fin"], len(orig) / SR)
    mots_orig, _ = ecouter(orig[int(a * SR):int(b * SR)]); prises = []
    source = (librosa.load(f, sr=SR)[0] for f in sorted(Path(deja).glob("q*.wav"))) if deja else redire(d, orig, S, dire)
    for k, q in enumerate(source, 1):
        y, i0, i1, _, tempo = poser(q, orig, a, b, S, f"p{k}", mots_orig)
        c = controler(y, orig, i0, i1, a, mots_orig, d["texte"], tempo)
        w = np.ones(len(y)); w[:X] = np.linspace(0, 1, X); w[-X:] = np.linspace(1, 0, X)
        sf.write(S / f"prise_{k}.wav", y, SR)
        if d.get("apercu", True):
            res = st.copy(); res[i0:i1] = res[i0:i1] * (1 - w)[:, None] + (y * w)[:, None]; monter(d["video"], res, S / f"prise_{k}.mp4")
        prises.append({"prise": k, "debut": round(i0 / SR, 3), "fin": round(i1 / SR, 3), "vitesse": tempo, **c}); dire(json.dumps(prises[-1], ensure_ascii=False))
    prises.sort(key=lambda p: (len(p["doutes"]), p["ecart_max"] + abs(p["ecart_ton"]) / 10))  # la plus sure en premier
    return {"etat": "pret", "secondes": round(time.time() - t), "prises": prises}


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8"); d = json.loads(Path(sys.argv[1]).read_text("utf-8")); code = 0
    try: r = lancer(d, sys.argv[3] if "--prises" in sys.argv else None)
    except Refus as x: r = {"etat": "echec", "erreur": str(x)}; code = 2
    Path(d["sortie"]).mkdir(parents=True, exist_ok=True); (Path(d["sortie"]) / "resultat.json").write_text(json.dumps(r, ensure_ascii=False, indent=1), "utf-8")
    print(r["etat"], r.get("erreur", ""), r.get("secondes", ""))
    sys.stdout.flush(); os._exit(code)
