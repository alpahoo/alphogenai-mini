"""Model Jutsu prompt tools: the meta prompt for the local vision model, the user message, a checker that
repairs or rejects the model's prompt, and per-window prompts for chained 5 s windows.

The target format is MiniMax's own full-reference format (MiniMaxAI/MiniMax-H3, docs/VIDEO_PROMPT_WRITING_GUIDE_ref_en.md):
six sections, <Subject N>/<Picture N>/<Video N>/<Audio N> labels, [Shot N] At MM:SS.mmm cut marks, <d>[Lang] ...</d> speech.
"""
import re

SECTIONS = ["subject_definitions", "summary", "retention_analysis", "detailed_description",
            "overall_soundscape", "non_diegetic_music"]


OUTFIT_SYSTEM = "You look at one photo of a person and answer a yes/no question with the single word YES or NO."
OUTFIT_QUESTION = (
    "Is this person's outfit shown clearly enough to dress another person in exactly the same clothes? "
    "Answer YES if the main garment on the upper body (shirt, top, jacket, coat or dress) is clearly visible over most "
    "of the torso, at least from the shoulders down to the lower chest, and is not mostly hidden by arms, hands, a desk "
    "or objects, and not cut off by the edge of the picture. Answer NO for a face-only or head-and-shoulders crop, a "
    "bare-shoulder crop, a webcam or selfie crop that shows only the collar, a strap or a small part of the top, or a "
    "picture where the clothes are mostly hidden. Answer with one word: YES or NO.")


def fmt_time(seconds):
    ms = int(round(seconds * 1000))
    m, ms = divmod(ms, 60000)
    s, ms = divmod(ms, 1000)
    return f"{m:02d}:{s:02d}.{ms:03d}"


def parse_time(text):
    m = re.match(r"\s*(?:(\d+):)?(\d+)\.(\d+)", text)
    if not m:
        return None
    minutes = int(m.group(1) or 0)
    return minutes * 60 + int(m.group(2)) + float("0." + m.group(3))


QUICK_SHOT_FRAMES = 12                    # shots shorter than this (0.5 s) are marked as quick shots for the writer


def split_sections(text):
    t = text.replace("\r", "")
    t = re.sub(r"```[a-zA-Z]*", "", t)
    t = t.replace("**", "").replace("__", "")
    t = re.sub(r"(?m)^\s*#+\s*", "", t)
    pat = re.compile(r"(?im)^\s*[-*]?\s*(" + "|".join(SECTIONS) + r")\s*:\s*")
    found = list(pat.finditer(t))
    out = {}
    for i, m in enumerate(found):
        name = m.group(1).lower()
        body = t[m.end(): found[i + 1].start() if i + 1 < len(found) else len(t)].strip()
        if name not in out:
            out[name] = body
    order = [m.group(1).lower() for m in found]
    return out, order


def join_sections(sec):
    return "\n\n".join(f"{name}:\n{sec[name].strip()}" for name in SECTIONS if name in sec)


SHOT_RE = re.compile(r"\[Shot\s+(\d+)\]\s*(?:At\s+((?:\d+:)?\d+\.\d+)\s*,?\s*)?")


def split_shots(desc):
    """-> (style text before [Shot 1], [(given_time_or_None, body), ...])"""
    marks = list(SHOT_RE.finditer(desc))
    if not marks:
        return desc.strip(), []
    style = desc[:marks[0].start()].strip()
    shots = []
    for i, m in enumerate(marks):
        body = desc[m.end(): marks[i + 1].start() if i + 1 < len(marks) else len(desc)].strip()
        shots.append((parse_time(m.group(2)) if m.group(2) else None, body))
    return style, shots


def render_shots(style, shots, starts):
    parts = [style] if style else []
    for i, ((_, body), st) in enumerate(zip(shots, starts)):
        parts.append(f"[Shot {i + 1}] {body}" if i == 0 else f"[Shot {i + 1}] At {fmt_time(st)}, {body}")
    return "\n".join(parts)


DETAIL_WORDS = 50                         # a (not quick) shot entry shorter than this is too thin for H3


def thin_shots(prompt, shots):
    """Shot entries too short to steer H3 (v4 30 s run 1: entries of 30-44 words, H3 drew wide shots inside close-ups).
    -> list of messages (soft: they trigger the rewrite, never a failure)"""
    sec, _ = split_sections(prompt)
    _, entries = split_shots(sec.get("detailed_description", ""))
    out = []
    for s, (_, body) in zip(shots, entries):
        words = len(body.split())
        if s["end_frame"] - s["start_frame"] >= QUICK_SHOT_FRAMES and words < DETAIL_WORDS:
            out.append(f"[Shot {s['index']}] has only {words} words: describe it in 70 to 150 words (framing, camera, "
                       f"each person's action and gestures, no facial expressions, what is behind them, the light)")
    return out


LONG_SHOT = 5.2                           # seconds: a longer shot may be made in several pieces
LONG_GAP = 4.0                            # seconds of a long shot that may pass without a timed sentence


def loose_shots(prompt, shots):
    """AlphoGen, 26 Dec: a gesture without a time in a 10 s shot was made seconds early, together with the wall that comes into view
    after it. In a long shot every change needs its time. -> list of messages (soft, like thin_shots)"""
    sec, _ = split_sections(prompt)
    _, entries = split_shots(sec.get("detailed_description", ""))
    out = []
    for s, (_, body) in zip(shots, entries):
        if s["end"] - s["start"] <= LONG_SHOT:
            continue
        marks = [t for t, _ in split_phases(body, s["start"])] + [s["end"]]
        gaps = [(a, b) for a, b in zip(marks, marks[1:]) if b - a > LONG_GAP]
        if gaps:
            out.append(f"[Shot {s['index']}] is LONG and has no timed sentence between " + " and between ".join(
                f"{fmt_time(a)} and {fmt_time(b)}" for a, b in gaps) + ": write what each person does and what comes into view there in "
                "sentences that start with \"At MM:SS.mmm,\", with the times of the frame captions")
    return out


# 15 Nov: OFF. The source person's looks in the casting clause ("long braids, white sunglasses") tell H3 WHICH person
# to replace; scrubbing them made H3 mix up the two men in the 30 s test (Person 2's face on Person 1, an invented shot).
SCRUB_CAST_LOOKS = False
LOOK_RE = re.compile(r"\b(hair|haired|braids?|braided|dreads?|dreadlocks?|locs|cornrows?|curls|curly|afro|ponytail|"
                     r"pigtails?|bun|buzz ?cut|crew ?cut|mohawk|bald|balding|fringe|bangs|beard|bearded|moustache|"
                     r"mustache|stubble|goatee|sideburns|face|faced|eyes|skin|complexion|freckles|freckled|wrinkles|wrinkled)\b", re.I)
_PART_SEP = re.compile(r"(\s*,\s*|\s+and\s+|\s+with\s+|\s+in\s+|\s+wearing\s+|\s+who\s+)")
_LIST_SEP = re.compile(r"^(\s*,\s*|\s+and\s+)$")
_CAST_RES = (re.compile(r"(\breplaces\s+)([^.;\n]*?)(?=\s+(?:in|of)\s+<Video 1>|\s+consistently\b|"
                        r",\s+(?:taking|keeping|while|wearing|in every|from)\b)"),)


def _scrub_clause(clause):
    """'the man on the left in the striped shirt with white sunglasses and long braids'
    -> 'the man on the left in the striped shirt with white sunglasses'"""
    def paren(m):                               # "(dark hair pulled back, black leather jacket)" -> "(black leather jacket)"
        items = [x for x in m.group(1).split(",") if x.strip() and not LOOK_RE.search(x)]
        return f" ({', '.join(x.strip() for x in items)})" if items else ""
    clause = re.sub(r"\s*\(([^()]*)\)", paren, clause)
    # look adjectives before the noun: "the fair-skinned, wavy-haired man" / "the bald man" -> "the man"
    clause = re.sub(r"\b[\w]+-(?:skinned|haired|bearded|faced|eyed)\b(?:\s*,\s*|\s+)", "", clause, flags=re.I)
    clause = re.sub(r"\b(?:bald|balding|bearded|blond|blonde|redheaded|curly|freckled)\s+(?=(?:young|old|older|younger|tall|short|lead|central|"
                    r"man|woman|boy|girl|guy|lady|person|kid|child|teen|teenager|singer|rapper|dancer)\b)", "", clause,
                    flags=re.I)
    parts = _PART_SEP.split(clause)
    keep, carry = [], None                      # keep: [(separator before, content)]; carry: a dropped "with"/"in"
    for i in range(0, len(parts), 2):
        sep = parts[i - 1] if i else ""
        if LOOK_RE.search(parts[i]) and i:      # the first part names the person ("the man"): always kept
            if not _LIST_SEP.match(sep) and carry is None:
                carry = sep
            continue
        if carry is not None and _LIST_SEP.match(sep):
            sep = " " if re.match(r"(in|with|wearing|holding|on|at)\b", parts[i]) else carry                        # "the man with braids and sunglasses" -> "the man with sunglasses"
        carry = None
        keep.append((sep, parts[i]))
    return "".join(s + c for s, c in keep).strip(" ,")


def scrub_cast_looks(sec):
    """v5 30 s run: the writer cast 'the man ... with white sunglasses and long braids' and H3 drew our man WITH
    the source's braids. H3 copies the face or hair it is told the replaced person has, so the casting clauses
    ('replaces X in <Video 1>' / 'replaces X consistently') lose every hair / face / skin word. If that would make two
    people's clauses identical, those two are left as written (they need it to be told apart).
    -> list of the clauses changed (for the node's report)"""
    changed = []
    for name in ("subject_definitions", "summary", "retention_analysis"):
        body = sec.get(name, "")
        found = [(m.start(2), m.end(2), m.group(2)) for rx in _CAST_RES for m in rx.finditer(body)]
        new = [(a, b, old, _scrub_clause(old)) for a, b, old in found]
        outs = [n for *_, n in new]
        for a, b, old, n in sorted(new, reverse=True):
            if n != old and n and outs.count(n) == 1:
                body = body[:a] + n + body[b:]
                changed.append(f"{old!r} -> {n!r}")
        sec[name] = body
    return changed


def check_prompt(text, n_pictures, shots, duration):
    """Repair what can be repaired; return (prompt, errors). Errors mean the model must rewrite."""
    errors = []
    sec, order = split_sections(text)
    missing = [s for s in SECTIONS[:4] if s not in sec]
    if missing:
        return text, [f"missing section(s): {', '.join(missing)}"]
    sec.setdefault("overall_soundscape", "The synchronized soundtrack <Audio 1> is copied in full.")
    sec.setdefault("non_diegetic_music", "N/A")
    if not sec["summary"].lstrip().startswith("["):
        sec["summary"] = "[video editing + reference generation + audio reuse] " + sec["summary"]
    # duration phrase
    sec["subject_definitions"] = re.sub(r"\b\d+(?:\.\d+)?-second\b", f"{duration:.2f}-second", sec["subject_definitions"])
    if SCRUB_CAST_LOOKS:
        scrub_cast_looks(sec)
    whole = join_sections(sec)
    for tag, n in re.findall(r"<(Picture|Video|Audio|Image)\s+(\d+)>", whole):
        n = int(n)
        if tag == "Image":
            errors.append(f"<Image {n}> is not a valid label; use <Picture N>")
        elif tag == "Picture" and not 1 <= n <= n_pictures:
            errors.append(f"<Picture {n}> does not exist (only <Picture 1> to <Picture {n_pictures}>)")
        elif tag in ("Video", "Audio") and n != 1:
            errors.append(f"<{tag} {n}> does not exist (only <{tag} 1>)")
    if "@" in whole and re.search(r"@\s*(person|image|picture)\s*\d", whole, re.I):
        errors.append("the output contains @Person/@Image references; use <Subject k> and <Picture N>")
    defined = set(re.findall(r"<Subject\s+(\d+)>\s+is\b", sec["subject_definitions"]))
    used = set(re.findall(r"<Subject\s+(\d+)>", whole))
    undefined = sorted(used - defined, key=int)
    if undefined:
        errors.append("undefined subject label(s): " + ", ".join(f"<Subject {u}>" for u in undefined))
    sec["detailed_description"] = normalize_times(sec["detailed_description"])
    style, got = split_shots(sec["detailed_description"])
    if len(got) != len(shots):
        errors.append(f"detailed_description has {len(got)} shots but the video has exactly {len(shots)} "
                      f"(times: {', '.join(fmt_time(s['start']) for s in shots)})")
    else:
        sec["detailed_description"] = render_shots(style, got, [s["start"] for s in shots])
    return join_sections(sec), errors


TIME_RE = re.compile(r"\b(\d{1,2}):(\d{2})\.(\d{1,3})\b")


def _secs(m):
    return int(m.group(1)) * 60 + int(m.group(2)) + float("0." + m.group(3))


def _retime(text, t0):
    """Times in a phase -> relative to the window start t0, in one pass. 'At <time>' before the window becomes
    'Already before this window starts,'."""
    def sub(m):
        t = int(m.group(3)) * 60 + int(m.group(4)) + float("0." + m.group(5))
        if t < t0 - EPS:
            if m.group(1):
                return "Already before this window starts, " if m.group(1).startswith("A") else "(already before this window starts) "
            return fmt_time(0.0)
        return (f"{m.group(1).rstrip()} " if m.group(1) else "") + fmt_time(t - t0) + (m.group(6) or "")
    return re.sub(r"\b([Aa]t\s+)?((\d{1,2}):(\d{2})\.(\d{1,3}))\b(,?\s*)?", sub, text)


EPS = 2e-3      # shot times are written to the millisecond; a window that starts on a cut frame is within 1 ms


# "<Subject 4> is the setting of <Video 1>:" and any wording of it ("is the night-time plaza setting of <Video 1>:",
# "is the setting in <Video 1>:"): the word setting and <Video 1> before the line's first colon
SETTING_RE = re.compile(r"<Subject\s+(\d+)>\s+is\s+[^:\n<]{0,160}?\bsetting\b[^:\n<]{0,40}<Video\s+1>", re.I)


def local_setting(sec):
    """The setting line lists every place of the whole clip. In a window, H3 then drifts to a place another shot shows
    (girls4 v2: the last 1.7 s got the lettered wall of shot 4). Each window gets a setting line that points to what its
    own frames show; each shot's text below still says what is behind the people."""
    if "retention_analysis" in sec:       # "(appears in [Shot 3], [Shot 5])" counts the whole clip's shots, not the window's
        sec["retention_analysis"] = re.sub(r"\s*\(appears in [^)]*\)", "", sec["retention_analysis"])
    m = SETTING_RE.search(sec.get("subject_definitions", ""))
    if not m:
        return sec
    k = m.group(1)
    lines = sec["subject_definitions"].split("\n")
    for i, line in enumerate(lines):
        if SETTING_RE.search(line):
            lines[i] = (f"<Subject {k}> is the setting of <Video 1>: exactly the place, background and light that <Video 1> "
                        f"shows in this clip, frame by frame (each shot below says what is behind the people); nothing "
                        f"from any other place.")
    sec["subject_definitions"] = "\n".join(lines)
    if "retention_analysis" in sec:
        lines = sec["retention_analysis"].split("\n")
        for i, line in enumerate(lines):
            if re.match(rf"\s*<Subject\s+{k}>", line):
                lines[i] = (f"<Subject {k}>: fully_preserved - the background of every frame is "
                            f"exactly the background <Video 1> shows at that moment, from the same camera angle.")
        sec["retention_analysis"] = "\n".join(lines)
    return sec


SKIN_RE = re.compile(r"\b(?:very |warm |cool |rich |deep |light |medium |dark |pale |golden |rosy )*(?:light|fair|pale|tan|tanned|olive|medium|brown|dark|black|"
                     r"white|ebony|ivory|porcelain|beige|golden|bronze|bronzed|caramel|copper|rosy|pinkish|peach|deep|rich|warm|cool)"
                     r"(?:[- ]brown)? skin(?: tone)?\b", re.I)


GLASSES_RE = re.compile(r"\b(sunglasses|eyeglasses|glasses|spectacles|shades|goggles)\b", re.I)


SOON = 1.5          # seconds: the writer's "comes into view at" is up to a second late (4 Dec, girls4: 0.8 s)


# 20 Dec, cliff: "her face is that of <Picture 1>" and the close-up of her face, for a woman seen only from behind: H3 put the face on the back
# of her head. The Prompt Maker marks those shots with this sentence; then no face is named and no close-up is sent. It has to say whose hair
# it is: without that the whole original woman stayed.
AWAY_RE = re.compile(r"<Subject (\d+)> is seen without the face: [^.]*, never visible in this shot\.")


def away(k, picture, hair, skin):
    own = " and ".join(x for x in (hair, skin) if x) or "hair and skin"
    return (f"<Subject {k}> is seen without the face: the head, the {own} are those of <Picture {picture}>, not the source person's, and the face is "
            "turned away, never visible in this shot.")


def faceless(text):
    """Numbers of the people whose face is not seen anywhere in this piece"""
    sec, _ = split_sections(text)
    _, shots = split_shots(sec.get("detailed_description", ""))
    shots = [b for _, b in shots if "finished already" not in b]
    people = {k for b in shots for k in re.findall(r"<Subject (\d+)>", b)}
    return {k for k in people if all(k in AWAY_RE.findall(b) for b in shots if f"<Subject {k}>" in b)}


def own_face(text):
    """Every replaced person's face is named once in every shot, with its expression left to <Video 1>. 4 Dec, drama: a shot text
    without a word about his face left the original man as he was; with a word for his expression H3 invented one."""
    sec, _ = split_sections(text)
    cast = re.findall(r"^<Subject (\d+)> is (?:the|a|an) [^\n]*?<Picture (\d+)>", sec.get("subject_definitions", ""), re.M)
    style, shots = split_shots(sec.get("detailed_description", ""))
    if not cast or not shots:
        return text
    parts = [style] if style else []
    for i, (given, body) in enumerate(shots):
        said = sentences(body)
        for k, picture in cast:
            tag = f"<Subject {k}>"
            at = next((j for j, x in enumerate(said) if tag in _D_RE.sub("", x) and "finished already" not in x), None)
            if at is not None and k not in AWAY_RE.findall(body):
                hat = re.search(re.escape(tag) + r", with an? [^,.;]{2,60} on the head\b", body)      # "and hair" took the hat off (20 Dec)
                own = "face is that" if hat else "face and hair are those"
                said.insert(at + 1, f"{tag}'s {own} of <Picture {picture}>, with exactly the expression of <Video 1>.")
        body = " ".join(said)
        parts.append(f"[Shot {i + 1}] {body}" if i == 0 or given is None else f"[Shot {i + 1}] At {fmt_time(given)}, {body}")
    sec["detailed_description"] = "\n".join(parts)
    hidden = tuple(f"Face of <Subject {k}>" for k in faceless(text))          # only seen from behind: no face, or it is put on the back of the head
    sec["retention_analysis"] = "\n".join(x for x in sec.get("retention_analysis", "").splitlines() if not (hidden and x.startswith(hidden)))
    return join_sections(sec)


LIMB = r"(?:hands?|fists?|palms?|fingers?|fingertips?|forearms?|arms?|wrists?)"
LIMB_OWN_RE = re.compile(rf"\b(his|her|their)\s+((?:(?:bare|raised|open|outstretched|extended|clasped|right|left|two|both|index)\s+)*{LIMB})\b", re.I)
LIMB_RE = re.compile(rf"\b{LIMB}\b", re.I)


BARE_NAMED_RE = re.compile(r"\bbare [^.\n]*?\bmidriff\b[^.\n]*? showing, the same [^.\n]*? as (?:his|her|their) face\b")
BODY_RE = re.compile(r"\b(?:neck|throat|chest|cleavage|collarbones?|shoulders?|stomach|midriff|belly|abdomen|torso|waist|"
                     r"crop[- ]?top|tube top|bandeau|tank top|bra|bikini|bare|shirtless|topless|legs?|thighs?|knees?|skin)\b", re.I)
KEPT_OUTFIT_RE = re.compile(r"\bas in <Video 1>|\bfrom <Video 1>", re.I)


GLOVES_RE = re.compile(r"(?<!no )(?<!without )\b(?:gloves|mittens)\b", re.I)


def _own_skin_dressed(text):
    """The new person's skin colour goes for their hands and arms too. H3 was told to change the face and hair only, so it kept the
    hands of the original (12 Dec, suit clip: a Black man with a white man's hands). Hands are named only in shots that speak of
    them: named in a close-up, H3 would put them in. Never list chest, stomach or legs here: said in every swap (18 Dec, morning),
    it did not recolour a kept crop top's skin (C3) and it gave a dressed woman a bare stomach in a suits montage. Bare skin is named
    by name_bare(), only where the video shows it."""
    sec, _ = split_sections(text)
    defs, tones, gloved = sec.get("subject_definitions", "").splitlines(), {}, set()
    for i, x in enumerate(defs):
        m = re.match(r"(<Subject (\d+)> is (?:the|a|an) ([^\n]*?)(?:from|in) <Picture (\d+)>[^\n]*?\.)(?= |$)", x)
        tone = m and SKIN_RE.search(m.group(1))
        if not tone:
            continue
        tone = re.sub(r"\s+tone$", "", tone.group(0).lower())
        who = "woman" if re.search(r"\b(?:woman|girl|lady)\b", m.group(3)) else "man" if re.search(r"\b(?:man|boy|guy)\b", m.group(3)) else "person"
        his = {"woman": "her", "man": "his"}.get(who, "their")
        tones[m.group(2)] = (tone, re.sub(r"[- ]?skin$", "", tone).strip(), his, who, m.group(4))
        if GLOVES_RE.search(x):                          # gloves stay on: hands named as skin came out bare (20 Dec, cap man)
            gloved.add(m.group(2))
        defs[i] = f"{m.group(1)} All of {his} skin is this same {tone}: {'face, ears and neck' if m.group(2) in gloved else 'face, ears, neck, arms, hands, fingers and wrists'}.{x[m.end(1):]}"
    style, shots = split_shots(sec.get("detailed_description", ""))
    if not tones or not shots:
        return text
    sec["subject_definitions"] = "\n".join(defs)
    keep = sec.get("retention_analysis", "").splitlines()
    for i, x in enumerate(keep):
        m = re.match(r"<Subject (\d+)>", x)
        if m and m.group(1) in tones:
            tone, _, his, who, picture = tones[m.group(1)]
            keep[i] = (f"{x.rstrip('. ')}; {his} face and neck have the {tone} of <Picture {picture}>; {his} gloves stay on." if m.group(1) in gloved else
                       f"{x.rstrip('. ')}; {his} face, neck, arms, hands, fingers and wrists all have the {tone} of <Picture {picture}>; "
                       f"the source person's skin colour never shows, not on the hands either.")
        elif x.startswith("<Video 1>") and set(tones) - gloved:
            keep[i] = f"{x.rstrip('. ')}. The replaced person's hands take only their movement from <Video 1>, not their skin colour."
    sec["retention_analysis"] = "\n".join(keep)
    parts = [style] if style else []
    for n, (given, body) in enumerate(shots):
        said = sentences(body)
        here = [k for k in tones if f"<Subject {k}>" in body]
        for k in here:
            if k in gloved:
                continue
            tone, colour, his, who, _ = tones[k]
            alone_here = sum(tones[j][2] == his for j in here) == 1
            for j, x in enumerate(said):
                tags = set(re.findall(r"<Subject (\d+)>", x))
                if "finished already" in x or re.search(r"\b(?:gloves?|gloved|pockets?)\b", x, re.I) or not (k in tags and len(tags & set(tones)) == 1 or not tags and alone_here):
                    continue
                own = next((m for m in LIMB_OWN_RE.finditer(x) if m.group(1).lower() == his), None)
                if own is None and not (k in tags and LIMB_RE.search(x)):
                    continue
                if own:
                    x = x[:own.start(2)] + f"{colour}-skinned " + x[own.start(2):]
                said[j] = f"{x} The skin of {his} hands, fingers and wrists is the same {colour} colour as {his} face."
                break
        body = " ".join(said)
        parts.append(f"[Shot {n + 1}] {body}" if n == 0 or given is None else f"[Shot {n + 1}] At {fmt_time(given)}, {body}")
    sec["detailed_description"] = "\n".join(parts)
    return join_sections(sec)


def _own_skin_bare(text):
    """The new person's skin colour goes for all of their bare skin. H3 was told to change the face and hair only, so it kept the
    hands of the original (12 Dec, suit clip: a Black man with a white man's hands), and with a kept outfit the original's neck,
    chest and belly (18 Dec, fuchsia suit + crop top). Hands and body are named only in shots that speak of them: named in a
    close-up, H3 would put them in."""
    sec, _ = split_sections(text)
    defs, tones = sec.get("subject_definitions", "").splitlines(), {}
    for i, x in enumerate(defs):
        m = re.match(r"(<Subject (\d+)> is (?:the|a|an) ([^\n]*?)(?:from|in) <Picture (\d+)>[^\n]*?\.)(?= |$)", x)
        tone = m and SKIN_RE.search(m.group(1))
        if not tone:
            continue
        tone = re.sub(r"\s+tone$", "", tone.group(0).lower())
        who = "woman" if re.search(r"\b(?:woman|girl|lady)\b", m.group(3)) else "man" if re.search(r"\b(?:man|boy|guy)\b", m.group(3)) else "person"
        his = {"woman": "her", "man": "his"}.get(who, "their")
        tones[m.group(2)] = (tone, re.sub(r"[- ]?skin$", "", tone).strip(), his, who, m.group(4))
        rest = x[m.end(1):]
        kept = (f" Only the clothes come from <Video 1>: the bare skin between and around them is {his} own {tone}, never the "
                f"source person's." if KEPT_OUTFIT_RE.search(rest.split("replaces")[0]) else "")
        defs[i] = (f"{m.group(1)} All of {his} skin is this same {tone} wherever it shows: face, ears, neck, chest, shoulders, arms, "
                   f"{'' if GLOVES_RE.search(x) else 'hands, fingers, wrists, '}stomach and legs.{kept}{rest}")
    style, shots = split_shots(sec.get("detailed_description", ""))
    if not tones or not shots:
        return text
    sec["subject_definitions"] = "\n".join(defs)
    keep = sec.get("retention_analysis", "").splitlines()
    for i, x in enumerate(keep):
        m = re.match(r"<Subject (\d+)>", x)
        if m and m.group(1) in tones:
            tone, _, his, who, picture = tones[m.group(1)]
            keep[i] = (f"{x.rstrip('. ')}; {his} face, neck, chest, shoulders, stomach, arms, hands, fingers, wrists and legs all have "
                       f"the {tone} of <Picture {picture}>; the source person's skin colour never shows anywhere on {his} body, "
                       f"not on the hands, neck, chest or stomach either.")
        elif x.startswith("<Video 1>"):
            keep[i] = (f"{x.rstrip('. ')}. The replaced person's body takes only its movement from <Video 1>, never its skin colour "
                       f"(hands, arms, neck, chest and stomach included).")
    sec["retention_analysis"] = "\n".join(keep)
    parts = [style] if style else []
    for n, (given, body) in enumerate(shots):
        said = sentences(body)
        here = [k for k in tones if f"<Subject {k}>" in body]
        for k in here:
            tone, colour, his, who, _ = tones[k]
            alone_here = sum(tones[j][2] == his for j in here) == 1
            for j, x in enumerate(said):
                tags = set(re.findall(r"<Subject (\d+)>", x))
                if "finished already" in x or re.search(r"\b(?:gloves?|gloved|pockets?)\b", x, re.I) or not (k in tags and len(tags & set(tones)) == 1 or not tags and alone_here):
                    continue
                own = next((m for m in LIMB_OWN_RE.finditer(x) if m.group(1).lower() == his), None)
                if own is None and not (k in tags and LIMB_RE.search(x)):
                    continue
                if own:
                    x = x[:own.start(2)] + f"{colour}-skinned " + x[own.start(2):]
                said[j] = f"{x} The skin of {his} hands, fingers and wrists is the same {colour} colour as {his} face."
                break
            for j, x in enumerate(said):                    # bare neck, chest, belly, legs the shot speaks of
                tags = set(re.findall(r"<Subject (\d+)>", x))
                if "finished already" in x or not (k in tags and len(tags & set(tones)) == 1 or not tags and alone_here):
                    continue
                if BODY_RE.search(x):
                    said[j] = (f"{x.rstrip()} All of {his} bare skin, neck, chest and stomach included, is the same {colour} colour "
                               f"as {his} face, never the source person's.")
                    break
        body = " ".join(said)
        parts.append(f"[Shot {n + 1}] {body}" if n == 0 or given is None else f"[Shot {n + 1}] At {fmt_time(given)}, {body}")
    sec["detailed_description"] = "\n".join(parts)
    return join_sections(sec)


def _without_skin(text):
    """The words about somebody's skin colour taken out: "with light brown skin and black hair" -> "with black hair" """
    tone = SKIN_RE.pattern
    text = re.sub(rf"\bwith {tone}(?:,? and |, )(?=[\w ]*\b(?:hair|head|beard|eyes)\b)", "with ", text, flags=re.I)
    text = re.sub(rf",? with {tone}(?=[,.;])", "", text, flags=re.I)
    text = re.sub(rf", {tone}(?=[,.;])", "", text, flags=re.I)
    return re.sub(tone, "skin", text, flags=re.I)


LIT_RE = re.compile(r"(<Subject (\d+)>)'s face and every bit of (her|his|their) skin that shows are lit by the same strong ([a-z-]+) light as in "
                    r"<Video 1>, so (?:her|his|their) skin looks [a-z-]+ there, with no (?:warm or )?white light on it\.")


def name_light(prompt, light):
    """light = {shot number: colour} from light.shot_light(). In those shots the light on the new people is named instead of their skin
    colour: "light brown skin" under blue light came out as a normally lit face in a blue club (19 Dec). -> prompt, shots changed"""
    sec, _ = split_sections(prompt)
    style, shots = split_shots(sec.get("detailed_description", ""))
    new = re.findall(r"^<Subject (\d+)> is ((?:the|a|an) [^\n]*?)<Picture \d+>[^\n]*? replaces ", sec.get("subject_definitions", ""), re.M)
    parts, done = [style] if style else [], []
    for n, (given, body) in enumerate(shots, 1):
        here = [(k, who) for k, who in new if n in light and f"<Subject {k}>" in body]
        if here:
            said, c = sentences(_without_skin(body)), light[n]
            for k, who in here:
                his = "her" if re.search(r"\b(?:woman|girl|lady)\b", who) else "his" if re.search(r"\b(?:man|boy|guy)\b", who) else "their"
                warm = "warm or " if c in ("blue", "cyan", "green", "purple") else ""
                at = next(i for i, x in enumerate(said) if f"<Subject {k}>" in x)
                said.insert(at + 1, f"<Subject {k}>'s face and every bit of {his} skin that shows are lit by the same strong {c} light as in <Video 1>, "
                                    f"so {his} skin looks {c} there, with no {warm}white light on it.")
            body = " ".join(said)
            done.append(n)
        parts.append(f"[Shot {n}] {body}" if n == 1 or given is None else f"[Shot {n}] At {fmt_time(given)}, {body}")
    sec["detailed_description"] = "\n".join(parts)
    return (join_sections(sec) if done else prompt), done


def in_light(text):
    """One piece's prompt with people in coloured light (see name_light): their skin colour is not said anywhere in it."""
    sec, _ = split_sections(text)
    lit = {m.group(2): m for m in LIT_RE.finditer(sec.get("detailed_description", ""))}
    if not lit:
        return text
    defs = sec["subject_definitions"].splitlines()
    for i, x in enumerate(defs):
        m = re.match(r"<Subject (\d+)> is [^\n]*?<Picture (\d+)>", x)
        k = x.find(f"<Subject {m.group(1)}> replaces") if m else -1
        if m and m.group(1) in lit and k > 0:
            her = {"her": "her", "his": "him"}.get(lit[m.group(1)].group(3), "them")
            defs[i] = (f"{_without_skin(x[:k])}The light of <Picture {m.group(2)}> stays behind: in the video only the light of <Video 1> falls on "
                       f"{her}. {x[k:]}")
    sec["subject_definitions"] = "\n".join(defs)
    style, shots = split_shots(sec["detailed_description"])
    colours = {m.group(4) for m in lit.values()}
    if style and len(colours) == 1 and all(LIT_RE.search(b) for _, b in shots if "finished already" not in b):
        style = (f"{style.rstrip()} The light on every person is strong {colours.pop()}, on {' and '.join(f'<Subject {k}>' for k in sorted(lit))} "
                 f"as much as on everybody else.")
        sec["detailed_description"] = "\n".join([style] + [f"[Shot {n}] {b}" if g is None or n == 1 else f"[Shot {n}] At {fmt_time(g)}, {b}"
                                                         for n, (g, b) in enumerate(shots, 1)])
    return join_sections(sec)


def own_skin(text):
    """The long version, with chest, stomach and legs, only where name_bare() named a bare midriff in this piece. 18-19 Dec, both measured:
    without it a kept crop top's skin stayed the original woman's (T0X: chest 69 against 62), and with it a fully dressed woman got
    a bare stomach (suits montage). The two need each other: the long version alone did not recolour the skin either (C3).
    Bare arms, legs, backs and chests take the new colour with the short version (T2, T3, T4, T7)."""
    text = in_light(text)
    if SKIN_LINE_RE.search(text):                               # the Prompt Maker has named the bare skin itself
        return text
    return _own_skin_bare(text) if BARE_NAMED_RE.search(text) else _own_skin_dressed(text)


def on_arrival(text):
    """Somebody who may come into view in this piece but is not in its shot text: who they are, for that moment."""
    sec, _ = split_sections(text)
    body, add = sec.get("detailed_description", ""), []
    for m in re.finditer(r"(<Subject \d+>) is (?:the|a|an) [^\n]*?<Picture \d+>([^\n]*?) replaces ([^\n]+?),? in <Video 1>", sec.get("subject_definitions", "")):
        if m.group(1) not in body:
            wears = re.search(r"the outfit from <Picture \d+>: (?:an? )?([^\n;,.]+)", m.group(2))
            add.append(f"As soon as {m.group(3)} comes into view, that is {m.group(1)}" + (f", in the {wears.group(1).strip()}" if wears else "") + ".")
    if add and body:
        sec["detailed_description"] = body.rstrip() + " " + " ".join(add)
        return join_sections(sec)
    return text


def absent_people(full, t0, t1):
    """Numbers of the cast people who are NOT in any shot of [t0, t1) seconds: not named there, and not listed for it."""
    cast, here = cast_in(full, t0, t1)
    return [k for k in cast if k not in here] if here else []       # nobody named at all: leave the text alone


def cast_in(full, t0, t1):
    """-> (numbers of the replaced people, those of them who are in [t0, t1) seconds)"""
    sec, _ = split_sections(full)
    cast = re.findall(r"<Subject (\d+)> is (?:the|a|an) [^\n]*?<Picture \d+>", sec.get("subject_definitions", ""))
    style, shots = split_shots(sec.get("detailed_description", ""))
    starts = [0.0 if st is None else st for st, _ in shots]
    here = [i for i in range(len(shots)) if starts[i] < t1 - EPS and (starts[i + 1] if i + 1 < len(shots) else 1e9) > t0 + EPS]
    out = []
    for k in cast:
        tag = f"<Subject {k}>"
        row = next((x for x in sec.get("retention_analysis", "").splitlines() if x.startswith(tag)), "").split("):")[0]
        listed = {int(x) - 1 for x in re.findall(r"\[Shot (\d+)\]", row)}


        def seen(i):                                            # somebody who comes into view only after this piece is not in it
            times = [at for at, words in split_phases(shots[i][1], starts[i]) if tag in words]
            return min(times) < t1 + SOON if times else i in listed
        if "every shot" in row or any(seen(i) for i in here):
            out.append(k)
    return cast, out


def voices(full):
    """Somebody who speaks in a shot but is not seen in it is a voice: named, H3 put her in (4 Dec, drama: a second waitress)."""
    sec, _ = split_sections(full)
    if "detailed_description" not in sec:
        return full
    style, shots = split_shots(sec["detailed_description"])
    if not shots:
        return full
    rows = {m.group(1): m.group(0).split("):")[0] for m in re.finditer(r"^<Subject (\d+)>.*", sec.get("retention_analysis", ""), re.M)}
    out = []
    for i, (given, body) in enumerate(shots):
        seen = re.sub(r"<Subject \d+> \(S\d+\) [^<]*<d>.*?</d>", "", body, flags=re.S)
        for k in set(re.findall(r"<Subject (\d+)> \(S\d+\)", body)):
            row = rows.get(k, "")
            if f"<Subject {k}>" not in seen and "every shot" not in row and not re.search(rf"Shot {i + 1}(?!\d)", row):
                body = re.sub(rf"<Subject {k}> (?=\(S\d+\))", "A voice off screen ", body)
        out.append((given, body))
    parts = [style] if style else []
    for i, (g, body) in enumerate(out):
        parts.append(f"[Shot {i + 1}] {body}" if i == 0 or g is None else f"[Shot {i + 1}] At {fmt_time(g)}, {body}")
    sec["detailed_description"] = "\n".join(parts)
    return join_sections(sec)


def original_shots(full):
    """Shots with nobody to swap (a title card, a kept person alone): [(start, end)] seconds. They stay the original video."""
    sec, _ = split_sections(full)
    cast = re.findall(r"<Subject (\d+)> is (?:the|a|an) [^\n]*?<Picture \d+>", sec.get("subject_definitions", ""))
    style, shots = split_shots(sec.get("detailed_description", ""))
    rows = [x.split("):")[0] for x in sec.get("retention_analysis", "").splitlines() if x.startswith(tuple(f"<Subject {k}>" for k in cast))]
    if not cast or any("every shot" in x for x in rows):
        return []
    listed = {int(x) - 1 for row in rows for x in re.findall(r"\[Shot (\d+)\]", row)}
    starts = [0.0 if st is None else st for st, _ in shots] + [1e9]
    out = [(starts[i], starts[i + 1]) for i in range(len(shots))
           if i not in listed and not any(f"<Subject {k}>" in shots[i][1] for k in cast)]
    return out if len(out) < len(shots) else []


def alone(line):
    """'the woman in the centre of the group shots' -> 'the woman'. 3 Dec, girls4: in a piece with only her in it, H3 found no
    group and no centre, and left the source woman as she was."""
    side = r"(?:far )?(?:left|right|centre|center|middle)(?:most|-hand)?"
    line = re.sub(rf"(?: who is)? (?:standing |seated |sitting )?(?:on|in|at|to) the {side}\b(?: side| one)?"
                  r"(?: (?:of|in) the (?:group shots?|group|trio|frame|three)\b)?", "", line)
    line = re.sub(rf"\b{side} (?=(?:man|woman|girl|boy|person|lady|guy)\b)", "", line)
    return re.sub(r" (?:in|of) the group shots?\b", "", line)


def without(text, absent):
    """One piece's prompt without the absent people. H3 takes what it reads: told about "the woman who keeps her sunglasses",
    it put sunglasses on the only woman in the piece (3 Dec, girls4).  -> (text, pictures it still uses, in order)"""
    sec, _ = split_sections(text)
    gone = tuple(x for k in absent for x in (f"<Subject {k}>", f"Skin of <Subject {k}>", f"Worn by <Subject {k}>", f"Face of <Subject {k}>", f"Hair of <Subject {k}>"))
    defs = sec["subject_definitions"].splitlines()
    cast = [x for x in defs if re.match(r"<Subject \d+> is (?:the|a|an) [^\n]*?<Picture \d+>", x) and not x.startswith(gone)]
    if len(cast) == 1:                                          # alone: there is no left, centre or group in this piece
        defs = [alone(x) if x in cast else x for x in defs]
        tag = cast[0].split(" is ")[0]
        sec["retention_analysis"] = "\n".join(alone(x) if x.startswith(tag) else x for x in sec["retention_analysis"].splitlines())
    who = []
    for x in defs:
        m = re.match(r"(<Subject \d+>) is (?:the|a|an) [^\n]*?<Picture \d+>.*? replaces (.+?),? in <Video 1>", x)
        if m and not x.startswith(gone):
            who.append(f"{m.group(1)} replaces {m.group(2)}")
    sec["subject_definitions"] = "\n".join(x for x in defs if not x.startswith(gone))
    sec["retention_analysis"] = "\n".join(x for x in sec["retention_analysis"].splitlines() if not x.startswith(gone))
    tags = re.match(r"\s*\[[^\]]*\]", sec.get("summary", ""))
    sec["summary"] = ((tags.group(0).strip() + " " if tags else "") + "The target video is an edited version of <Video 1>. "
                      + ("; ".join(who) + ". " if who else "") + "The camera framing, camera movement, cuts, timing, performance, gestures, setting, "
                      "lighting, colour grade and the <Audio 1> soundtrack are preserved exactly.")
    text = join_sections(sec)
    pics = sorted({int(x) for x in re.findall(r"<Picture (\d+)>", text)})
    subs = sorted({int(x) for x in re.findall(r"<Subject (\d+)>", text)})
    text = re.sub(r"<Picture (\d+)>", lambda m: f"<Picture {pics.index(int(m.group(1))) + 1}>", text)
    text = re.sub(r"<Subject (\d+)>", lambda m: f"<Subject {subs.index(int(m.group(1))) + 1}>", text)
    return text, pics


def not_here(text):
    """Numbers of the people who are kept as they are and are not in this piece: described, H3 puts them in (4 Dec, drama: guests)."""
    sec, _ = split_sections(text)
    return [k for k in re.findall(r"<Subject (\d+)> is [^\n]*not replaced", sec.get("subject_definitions", ""))
            if f"<Subject {k}>" not in sec.get("detailed_description", "")]


OF_A_SHOT = re.compile(r"\b(?:in|for|during)\s+(?:the\s+)?(?:(?:first|second|third|fourth|fifth|sixth|last|final|next|other|opening|closing)\b"
                       r"(?:\s+(?:shot|scene|half|part|one)\b)?|\[?shots?\s+\d+\]?)", re.I)


def local_style(style):
    """The style line speaks for the whole clip. "Daylight in the first shot and red light in the second" made the car's grey
    ceiling red in the daylight piece (12 Dec, trend clip). Parts tied to a shot are left out; each shot's own text has its light."""
    if not style or not OF_A_SHOT.search(style):
        return style
    out = []
    for sentence in sentences(style):
        parts = re.split(r"(?<=[,;])\s+|\s+(?=(?:and|then|but|while)\s)", sentence.rstrip(". "))
        parts = [x for x in parts if not OF_A_SHOT.search(x)]
        if parts:
            out.append(re.sub(r"^(?:and|then|but|while)\s+", "", " ".join(parts)).rstrip(",; ") + ".")
    return " ".join(out)


SKIN_LINE_RE = re.compile(r"(Skin of <Subject \d+>) \(([^)]*)\)")


def skin_here(keep, shots):
    """'Skin of <Subject 1> (neck and hands in [Shot 1]; hands in [Shot 2]): ...' -> only the parts that show in these shots"""
    out = []
    for x in keep.splitlines():
        m = SKIN_LINE_RE.match(x)
        if m and "[Shot" in m.group(2):
            parts = []
            for names, n in re.findall(r"([^;]+?) in \[Shot (\d+)\]", m.group(2)):
                parts += [w for w in re.split(r", | and ", names.strip()) if int(n) in shots and w not in parts]
            if not parts:
                continue
            x = f"{m.group(1)} ({' and '.join([', '.join(parts[:-1]), parts[-1]] if len(parts) > 1 else parts)}){x[m.end():]}"
        out.append(x)
    return "\n".join(out)


def window_prompt(full, t0, t1, kept_until=None, kept_from=0.0, lead=None):
    """The full prompt cut to one generation window [t0, t1) seconds: shots outside are dropped, the rest re-timed.
    Inside a shot, a timed change (a phase, see split_phases) outside the window is dropped too, and every time in
    the text is re-timed to the window.
    kept_until: the window's frames after this time are made but thrown away (a window rounded up to H3's 17n+5
    sizes). A shot or change that starts only there is left out: described, H3 starts it early (14 Nov, girls4).
    kept_from: what comes before is finished already. If that is another shot with other people, they are not described: H3 turned
    the waitress into the man of the shot before (4 Dec, drama).
    lead: what the frames before kept_from show, if they come from another place in the clip."""
    t1_text = t1 if kept_until is None else min(t1, kept_until)
    sec, _ = split_sections(full)
    if "detailed_description" not in sec:
        return full
    style, shots = split_shots(sec["detailed_description"])
    if not shots:
        return full
    starts = [0.0 if (st is None and i == 0) else (st if st is not None else 0.0) for i, (st, _) in enumerate(shots)]
    keep, here = [], []
    for i, (st, (_, whole)) in enumerate(zip(starts, shots)):
        en = starts[i + 1] if i + 1 < len(starts) else 1e9
        if en <= t0 + EPS or st >= t1_text - EPS:
            continue
        phases = split_phases(whole, st)
        texts = []
        for k, (pt, text) in enumerate(phases):
            pen = phases[k + 1][0] if k + 1 < len(phases) else en
            if pen <= t0 + EPS or pt >= t1_text - EPS:
                continue
            texts.append(_retime(text, t0))
        body = " ".join(texts)
        for m in LIT_RE.finditer(whole):             # the light goes on after the part of the shot that named it
            if m.group(1) in body and m.group(0) not in body:
                body = m.group(0) + " " + body
        for m in AWAY_RE.finditer(whole):            # so does a face that is not seen
            if f"<Subject {m.group(1)}>" in body and m.group(0) not in body:
                body += " " + m.group(0)
        if st < t0 - EPS:
            body = "Continuing the same shot from the previous moment: " + body
        keep.append((max(st, t0) - t0, body, en <= kept_from + EPS))
        here += [] if en <= kept_from + EPS else [i + 1]
    now = set(re.findall(r"<Subject \d+>", " ".join(b for _, b, old in keep if not old)))
    keep = [(s, "The last moment of the previous shot. It is finished already and stays exactly as it is."
             if old and not set(re.findall(r"<Subject \d+>", b)) <= now else b) for s, b, old in keep]
    if lead:
        keep = [(0.0, lead)] + [(s, b) for s, b in keep if s >= kept_from - t0 - EPS]
    sec["detailed_description"] = render_shots(local_style(style), [(None, b) for _, b in keep], [s for s, _ in keep])
    sec = local_setting(sec)
    sec["retention_analysis"] = skin_here(sec.get("retention_analysis", ""), here)
    duration = t1 - t0
    sec["subject_definitions"] = re.sub(r"\b\d+(?:\.\d+)?-second\b", f"{duration:.2f}-second", sec["subject_definitions"])
    return join_sections(sec)


# ---------------------------------------------------------------- camera moves need a time
# H3 does an untimed change ("the frame then widens to all three") at once, seconds early (girls3, girls4). Every
# camera move or framing change that happens at a moment inside a shot must carry its time
# ("At 00:16.250, the camera swings back"). Camera behaviour over the whole shot (handheld sway) needs none.

_D_RE = re.compile(r"<d>.*?</d>", re.S)
_SECS_RE = re.compile(r"\b([Aa]t)\s+(\d+(?:\.\d+)?)\s*(?:s|sec|secs|seconds)\b")
_UNAMBIG = (r"(?:whip[- ]?pan\w*|pans?|panned|panning|push(?:es|ed|ing)?[- ]in|dolly|dollies|dollying|"
            r"zoom(?:s|ed|ing)?|rack[- ]focus\w*|crash[- ]zoom\w*)")
_EVENT = (r"(?:widen\w*|swing\w*|swung|swivel\w*|whip\w*|"
          r"reveal\w*|return\w*|comes?\s+back|came\s+back|cut\w*\s+(?:to|back|away)|switch\w*|snap\w*|jerk\w*|"
          r"mov\w*\s+(?:to|in|closer|back|away|off|over|onto)|"
          r"pan\w*\s+(?:to|back|left|right|across|over|away|down|up|onto)|tilt\w*\s+(?:up|down|to|toward|towards|away)|"
          r"re-?frame\w*|opens?\s+(?:up|out)|pulls?\s+wide|goes\s+wide)")
_STYLE = (r"(?:push\w*\s+in|pull\w*\s+(?:back|out|away)|zoom\w*|tighten\w*|shak\w*|sway\w*|drift\w*|bob\w*|jitter\w*|track\w*|follow\w*|hold\w*|stay\w*|remain\w*|moves?|moving|"
          r"handheld|static|steady|locked)")
_NOUN = r"(?:camera|frame|framing|view)"
# the camera word must be the subject ("the camera swings"), not an object ("she looks toward camera, hands moving in")
_NEAR = (r"(?<!toward )(?<!towards )(?<!at )(?<!to )(?<!into )(?<!facing )(?<!past )(?<!from )(?<!of )(?<!in )"
         r"(?<!toward the )(?<!towards the )(?<!at the )(?<!to the )(?<!into the )(?<!facing the )(?<!past the )"
         r"(?<!from the )(?<!of the )(?<!in the )(?<!fills the )(?<!fill the )(?<!filling the )"
         r"\b%s\b\W+(?:(?!(?:and|as|while|she|he|they|who|when|which|whose|but)\b)[\w'-]+\W+){0,5}?%s\b")
_SEQ = (r"\b(?:then|later|afterwards?|after that|eventually|finally|suddenly|until|next|again|halfway|midway|"
        r"partway|at the end|by the end|towards? the end|at first|begins? to|starts? to|followed by|soon)\b")
_WHOLE = (r"\b(?:throughout|whole shot|entire shot|full shot|all shot long|the whole time|continuously|constantly|"
          r"from start to (?:end|finish)|from beginning to end|as the shot (?:begins|opens|starts)|"
          r"at the start of the shot|from the first frame|until the end of the (?:clip|shot|video)|"
          r"to the end of the (?:clip|shot|video)|for the rest of the (?:clip|shot|video))\b")


def sentences(body):
    """Split a shot body into sentences (speech inside <d>...</d> is never split)."""
    masked = _D_RE.sub(lambda m: m.group(0).replace(".", "\x00").replace("!", "\x01").replace("?", "\x02"), body)
    parts = re.split(r"(?<=[.!?])\s+(?=[A-Z<\[])", masked.strip())
    return [p.replace("\x00", ".").replace("\x01", "!").replace("\x02", "?") for p in parts if p.strip()]


def first_time(sentence):
    m = TIME_RE.search(_D_RE.sub("", sentence))
    return _secs(m) if m else None


def split_phases(body, shot_start):
    """A shot body -> [(start_time, text)]. A sentence with a time (a timed camera move) starts a new phase at that
    time, so a window that ends before the move never hears about it."""
    phases = [[shot_start, []]]
    for sent in sentences(body):
        t = first_time(sent)
        if t is not None and t > phases[-1][0] + 1e-6:
            phases.append([t, [sent]])
        else:
            phases[-1][1].append(sent)
    return [(t, " ".join(x)) for t, x in phases if x]


def camera_kind(sentence):
    """None (no camera move), 'style' (lasts the whole shot) or 'event' (happens at a moment: needs a time)."""
    s = _D_RE.sub("", sentence).lower()
    unambig = re.search(r"\b" + _UNAMBIG + r"\b", s)
    event = re.search(_NEAR % (_NOUN, _EVENT), s) or re.search(r"\bwhip[- ]?pan", s)
    style = re.search(_NEAR % (_NOUN, _STYLE), s)
    if not (unambig or event or style):
        return None
    if re.search(_WHOLE, s):
        return "style"
    # a sequencing word counts only right at the camera ("then the camera ...", "finally pans", "the camera then
    # tracks"), not when it orders the person's gestures in the same sentence ("pressing a hand, then pointing")
    if event or camera_seq(s):
        return "event"
    return "style"


def camera_seq(sentence):
    """'then the camera ...', 'finally pans', 'the camera then tracks'"""
    s = _D_RE.sub("", sentence).lower()
    return (re.search(_SEQ + r"\W+(?:the\W+)?(?:[\w-]+\W+)?(?:\b%s|\b%s)\b" % (_NOUN, _UNAMBIG), s) or
           re.search(r"\b%s\b\W+(?:then|later|finally|eventually|suddenly|again)\W+(?:%s|%s|%s)\b" % (_NOUN, _EVENT, _STYLE, _UNAMBIG), s))


def normalize_times(text):
    """'at 16.25 s' -> 'at 00:16.250' (the one clock the window cutter reads)."""
    return _SECS_RE.sub(lambda m: f"{m.group(1)} {fmt_time(float(m.group(2)))}", text)


def camera_issues(prompt, shots):
    """-> [(shot_number, sentence, problem)]: a camera move inside a shot with no time, or a time outside its shot."""
    sec, _ = split_sections(prompt)
    if "detailed_description" not in sec:
        return []
    _, got = split_shots(sec["detailed_description"])
    out = []
    for i, (_, body) in enumerate(got[:len(shots)]):
        a, b = shots[i]["start"], shots[i]["end"]
        for j, sent in enumerate(sentences(body)):
            t = first_time(sent)
            if t is not None and not (a - 0.05 <= t <= b + 0.05):
                out.append((i + 1, sent, f"its time {fmt_time(t)} is outside [Shot {i + 1}] ({fmt_time(a)} to {fmt_time(b)})"))
            elif t is None and camera_kind(sent) == "event" and (j > 0 or camera_seq(sent)):
                # (the first sentence of a shot is timed by the shot's own mark, unless it says "then the camera")
                out.append((i + 1, sent, "a camera move or framing change with no time"))
    return out


def describe_issues(issues):
    return [f"[Shot {n}]: \"{sent[:200]}\" - {why}. Write it as its own sentence \"At MM:SS.mmm, ...\" with the time "
            f"it happens, taken from the frame captions." for n, sent, why in issues]


def insert_time(prompt, sentence, t):
    """Put the time into one sentence: a wrong time is replaced; 'then' -> 'at MM:SS.mmm'; else 'At MM:SS.mmm, ...'."""
    if TIME_RE.search(sentence):
        fixed = TIME_RE.sub(fmt_time(t), sentence, count=1)
    elif re.search(r"\bthen\b", sentence):
        fixed = re.sub(r"\bthen\b", f"at {fmt_time(t)}", sentence, count=1)
    else:
        lower = re.match(r"(The|A|An|It|Her|His|Their|She|He|They|This|That|Now)\b", sentence)
        fixed = f"At {fmt_time(t)}, " + (sentence[:1].lower() if lower else sentence[:1]) + sentence[1:]
    return prompt.replace(sentence, fixed, 1)


def add_heads(text, numbers, first):
    """Tell H3 about the close-ups: numbers = the pictures they were cut from, first = the number of the first close-up."""
    lines = text.splitlines()
    for i, n in enumerate(numbers):
        for j, x in enumerate(lines):
            m = re.match(r"(<Subject [0-9]+>) is ", x)
            if m and f"<Picture {n}>" in x:
                say = f"<Picture {first + i}> is a close-up of the same person's face: {m.group(1)}'s face comes from <Picture {first + i}>. "
                k = x.find(m.group(1) + " replaces")
                lines[j] = x[:k] + say + x[k:] if k > 0 else x + " " + say.strip()
                break
    return chr(10).join(lines)
