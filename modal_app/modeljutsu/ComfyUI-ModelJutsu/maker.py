"""Model Jutsu Prompt Maker: one short sentence, the photos and the video -> the full H3 prompt.

1. PHOTO: each new person is described from their photo alone, so nothing of the person they replace can slip in.
2. CAST:  the sentence is read once and becomes a small form per character: who they replace, whose clothes, which accessories.
3. SHOTS: the video is described shot by shot with labels only ("<Subject 1> turns left"), never with anybody's looks.
4. assemble(): code puts it together. Who is who, the clothes and the accessories are written the same way every time, and every
   shot says once what each new person looks like. H3 copies what it reads, so each person has one look and one set of clothes."""
import re

from .prompting import LONG_SHOT, TIME_RE, _D_RE, _secs, away, fmt_time, join_sections, normalize_times, sentences, split_shots, voices

# ---------------------------------------------------------------- 1. the photo

PHOTO_SYSTEM = ("You describe one photo of one person for a casting sheet. You only describe what is visible in this photo "
                "and never guess anything that is not visible.")
PHOTO_QUESTION = """Describe the person in this photo. Write exactly these lines, each starting with its name, and nothing else:
WHO: one word: woman, man, girl or boy
AGE: for example "in her late twenties"
FACE: face shape, eyes with their colour, eyebrows, nose, lips, freckles if there are any
SKIN: exactly one of these: pale, fair, light, olive, tan, light brown, brown, very dark brown
HAIR: colour, texture and style exactly as visible. Give a length only when loose hair is visible: hair that is slicked back or tied up has no length ("black hair slicked back into a low bun")
BEARD: the beard, moustache or stubble, or none
BUILD: for example "a slim build"
CLOTHES: every garment and shoe the person wears, with its colour, as a list separated by commas (for example "a navy suit jacket over a white shirt with a red tie, black trousers, black shoes"), or none
ACCESSORIES: glasses, hat, scarf, gloves and jewellery the person wears, with their colour, as a list separated by commas, or none. Nothing they hold or carry: no bag, phone or cup."""

NONE_RE = re.compile(r"^\W*(?:none|no|nothing|n/?a|not (?:shown|visible|mentioned|given)|nobody|no one)\b[^,]{0,40}$|^\W*$", re.I)
SKINS = ("very dark brown", "light brown", "brown", "pale", "fair", "light", "olive", "tan")


def form(text, names):
    """'NAME: value' lines -> {name: value}; "none" becomes ''."""
    out = {}
    for line in (text or "").replace("*", "").splitlines():
        m = re.match(r"\s*[-#]*\s*([A-Z][A-Z ]+?)\s*:\s*(.*)$", line)
        if m and m.group(1) in names and m.group(1) not in out:
            v = m.group(2).strip().strip('"').strip()
            out[m.group(1)] = "" if NONE_RE.match(v) else v.rstrip(" .;")
    return out


def items(text):
    """'a navy jacket over a white shirt, black trousers' -> its parts (split at commas only: "over" and "with" stay together)"""
    return [re.sub(r"^and ", "", x.strip()) for x in re.split(r",\s*(?![^()]*\))", text or "") if x.strip(" .")]


def read_photo(text):
    """-> {who, looks (a list for the definition), skin, hair, beard, clothes [..], accessories [..]} or None when the answer is no use"""
    f = form(text, ("WHO", "AGE", "FACE", "SKIN", "HAIR", "BEARD", "BUILD", "CLOTHES", "ACCESSORIES"))
    if not (f.get("HAIR") or f.get("FACE")):
        return None
    who = re.search(r"\b(woman|man|girl|boy)\b", f.get("WHO", ""), re.I)
    said = f.get("SKIN", "").lower()
    skin = next((s for s in SKINS if re.search(rf"\b{s}\b", said)), "")
    h = f.get("HAIR", "")
    if h and not re.search(r"\b(?:hair|bald|shaved|braids|locks|dreadlocks|curls|buzz)\b", h, re.I):      # "dark brown, curly, short"
        f["HAIR"] = ", ".join([h.split(",")[0] + " hair"] + [x.strip() for x in h.split(",")[1:]])
    # nothing of it hangs down in the photo, so it is tied up: H3 otherwise kept the long loose hair of the person in the video (20 Dec)
    if who and who.group(1).lower() in ("woman", "girl") and re.search(r"\b(?:slicked|pulled|combed|brushed|swept|tied|worn) back\b", f.get("HAIR", ""), re.I) and \
            not re.search(r"\b(?:bun|knot|chignon|ponytail|pigtails?|braids?|braided|loose|long|length|shoulders?|short|cropped|pixie|bob)\b", f["HAIR"], re.I):
        f["HAIR"] = f["HAIR"].rstrip(" ,.") + " into a low bun"
    looks = [f.get("FACE", ""), f"{skin} skin" if skin else "", f.get("HAIR", ""), f.get("BEARD", ""), f.get("BUILD", "")]
    return {"who": who.group(1).lower() if who else "person", "age": f.get("AGE", ""),
            "looks": ", ".join(x.replace(". ", ", ") for x in looks if x),
            "skin": f"{skin} skin" if skin else "", "hair": f.get("HAIR", ""), "beard": f.get("BEARD", ""),
            "clothes": items(f.get("CLOTHES")), "accessories": items(f.get("ACCESSORIES"))}


# ---------------------------------------------------------------- 2. the casting form

CAST_SYSTEM = """You fill in a casting form for a video edit. New people, the CHARACTERS, each shown in a photo, take the place of people in a VIDEO. You are given a short REQUEST in everyday words, the photos, and frames of every shot of the video. Work out what the request means and fill in the form. The request may have spelling mistakes and may hold many wishes. Never add a wish it does not contain.

THE FORM. For every character write exactly these lines, in this order:
CHARACTER n
REPLACES: ...
SHOTS: ...
CLOTHES: ...
KEEP FROM VIDEO: ...
KEEP FROM PHOTO: ...
LEAVE OUT: ...
VIDEO CLOTHES: ...
VIDEO ACCESSORIES: ...
After the last character write one more line:
OTHER WISHES: ...

HOW TO FILL IT IN
REPLACES: the person in the video whose place this character takes. Follow the request ("the girl on the left is Character 1", "Character 2 = the man with the cap"). If the request does not say it, Character 1 takes the person with the most screen time and the next characters the others, from left to right. Two characters never replace the same person. If the video has nobody left for a character, write nobody. Use the fewest words that point to this one person and nobody else in the video, starting with "the":
- the only woman in the video: the woman
- several people who are seen together: their place in those shots, for example: the woman on the left
- when the place changes or they are not seen together: the one thing that tells them apart, for example: the man in the striped shirt
Never use their face, skin or hair for this.
SHOTS: the numbers of all shots in which any part of this person can be seen, also from behind, small or only for a moment.
CLOTHES: whose clothes the character wears in the finished video. One of:
- PHOTO: the request says nothing about this character's clothes, or it asks for the clothes of the photo, of the image, of the character, or the character's own clothes.
- VIDEO: the request asks for the clothes of the video, to keep the clothes ("keep his clothes", "same outfit", "don't change the clothes"), or to change only the face or the head.
- the clothes themselves, when the request names new ones, for example: a black suit with a white shirt
KEEP FROM VIDEO: things the person in the video wears that the request asks to keep ("she keeps the sunglasses of the video"), in words, with their colour. A wish for all the clothes does not go here. Otherwise none.
KEEP FROM PHOTO: things the character wears in the photo that the request explicitly asks to keep while the clothes are those of the video. Otherwise none.
LEAVE OUT: things the request does not want on this character ("without the hat", "no glasses", "don't use the accessories of the video" = all accessories). Otherwise none.
VIDEO CLOTHES: always filled in: every garment and shoe the replaced person wears in the video, with its colour, as a list separated by commas. Only what can be seen.
VIDEO ACCESSORIES: always filled in: the glasses, hat, headscarf, headphones, gloves and jewellery the replaced person wears in the video, with their colour, as a list separated by commas, or none. Nothing they hold.
OTHER WISHES: anything the request asks for that has no place in the form, or none.

A wish counts only for the person it is said about. A wish for everybody ("they all keep the clothes of the video") counts for every character.
Write the form only: no other text, no explanations."""

CAST_LINES = ("REPLACES", "SHOTS", "CLOTHES", "KEEP FROM VIDEO", "KEEP FROM PHOTO", "LEAVE OUT", "VIDEO CLOTHES", "VIDEO ACCESSORIES")


def cast_message(request, people, photos, shots, duration):
    lines = ["REQUEST:", (request or "").strip() or "(empty: replace the people in order, with the clothes of their photos)", "", "CHARACTERS:"]
    for c, _ in people:
        p = photos[c]
        wears = ", ".join(p["clothes"] + p["accessories"]) if p["shown"] else "no clothes to be seen in the photo"
        lines.append(f"Character {c}: a {p['who']}, {p['hair']}; in the photo: {wears}. (The caption bar of the photo says CHARACTER {c}.)")
    lines += ["", f"VIDEO: {duration:.1f} seconds, {len(shots)} shot(s): " +
              ", ".join(f"shot {s['index']} from {fmt_time(s['start'])} to {fmt_time(s['end'])}" for s in shots) + ".",
              "The images are first the photos, then frames of every shot, each with a caption bar that gives its shot and time.", "",
              "Fill in the form for " + ", ".join(f"Character {c}" for c, _ in people) + "."]
    return "\n".join(lines)


def read_cast(text, people, n_shots):
    """-> ({character: {...}}, other wishes, errors)"""
    blocks = re.split(r"(?im)^\W*CHARACTER\s+(\d+)\W*$", (text or "").replace("*", ""))
    rows = {int(blocks[i]): form(blocks[i + 1], CAST_LINES) for i in range(1, len(blocks) - 1, 2)}
    m = re.search(r"(?im)^\W*OTHER WISHES\s*:[ \t]*(.+)$", text or "")
    wishes = "" if not m or NONE_RE.match(m.group(1)) else m.group(1).strip(" .")
    out, errors, taken = {}, [], {}
    for c, _ in people:
        r = rows.get(c)
        if r is None or "REPLACES" not in r or "CLOTHES" not in r:
            errors.append(f"the form of CHARACTER {c} is missing or not complete")
            continue
        who = re.sub(r"\s+in (?:the|<)\s*video(?: 1>)?$", "", r["REPLACES"], flags=re.I).strip()
        if not who:                                             # nobody left for this character
            continue
        who = "the " + re.sub(r"^(?:the|an?) ", "", who, flags=re.I)
        if who.lower() in taken:
            errors.append(f"CHARACTER {taken[who.lower()]} and CHARACTER {c} both replace \"{who}\": say which person each one replaces")
        taken[who.lower()] = c
        clothes = r["CLOTHES"]
        source = "photo" if re.match(r"\W*PHOTO\b", clothes) or not clothes else "video" if re.match(r"\W*VIDEO\b", clothes) else "named"
        listed = r.get("SHOTS", "")
        seen = {k for a, b in re.findall(r"(\d+)\s*(?:-|to)\s*(\d+)", listed) for k in range(int(a), int(b) + 1)} | {int(x) for x in re.findall(r"\d+", listed)}
        out[c] = {"replaces": who, "source": source, "named": items(clothes) if source == "named" else [],
                  "shots": sorted(k for k in seen if 1 <= k <= n_shots) or list(range(1, n_shots + 1)),
                  "keep_video": items(r.get("KEEP FROM VIDEO")), "keep_photo": items(r.get("KEEP FROM PHOTO")),
                  "leave_out": items(r.get("LEAVE OUT")), "video_clothes": items(r.get("VIDEO CLOTHES")),
                  "video_accessories": items(r.get("VIDEO ACCESSORIES"))}
    if not out and not errors:
        errors.append("no character replaces anybody")
    return out, wishes, errors


GLASSES_RE = re.compile(r"\b(sunglasses|eyeglasses|glasses|spectacles|shades|goggles)\b", re.I)
HAT_RE = re.compile(r"\b(hat|cap|beanie|helmet|headscarf|bandana|headband|beret|turban|crown|bonnet)\b", re.I)
JEWELLERY_RE = re.compile(r"\b(earrings?|necklace|chain|pendant|bracelets?|rings?|watch|brooch|studs?|hoops?|piercing)\b", re.I)
_SMALL = {"the", "a", "an", "of", "with", "and", "his", "her", "their", "video", "photo", "pair", "from"}
_SAME = {"shades": "glasses", "sunglasses": "glasses", "eyeglasses": "glasses", "spectacles": "glasses"}


def _noun(x):
    """The thing itself: 'black cat-eye sunglasses' -> 'glasses', 'a flat cap with a badge' -> 'cap'"""
    words = [w for w in re.findall(r"[a-z]+", re.split(r" (?:with|over|under|on|around|of|from) ", x.lower())[0]) if w not in _SMALL]
    w = _SAME.get(words[-1], words[-1]) if words else ""
    return w[:-1] if w.endswith("s") and w != "glasses" else w


def _same(x, y):
    """Are these two the same kind of thing? ('flat cap' and 'hat' are)"""
    return bool(_noun(x)) and (_noun(x) == _noun(y) or bool(HAT_RE.search(x) and HAT_RE.search(y)))


def _without(things, leave, accessories=False):
    """things minus what the request leaves out; "accessories" and "jewellery" stand for all of them"""
    def gone(x):
        return any(accessories and re.search(r"\baccessor", y, re.I) or re.search(r"\bjewel", y, re.I) and JEWELLERY_RE.search(x) or _same(x, y) for y in leave)
    return [x for x in things if not gone(x)]


def dress(row, photo):
    """The casting form and the photo -> what the new person wears. Accessories come with the clothes, unless the request says otherwise."""
    source, leave = row["source"], row["leave_out"]
    if source == "photo" and not photo["shown"]:
        source = "video"                                        # a face photo: there are no clothes to take from it
    if source == "video":
        clothes, kept = _without(row["video_clothes"], leave), _without(row["video_accessories"], leave, True)
        kept += [x for x in row["keep_video"] if not any(_same(x, y) for y in kept + clothes)]
        own = row["keep_photo"]
    else:
        clothes = row["named"] or _without(photo["clothes"], leave)
        kept = list(row["keep_video"])
        own = [] if row["named"] else _without(photo["accessories"], leave, True)
        own += [x for x in row["keep_photo"] if not any(_same(x, y) for y in own + clothes)]
        own = [x for x in own if not any(_same(x, y) for y in kept)]                # one hat, one pair of glasses
    worn, had = clothes + kept + own, row["video_accessories"]
    return {"source": source, "clothes": clothes, "kept": kept, "own": own, "glasses": any(GLASSES_RE.search(x) for x in worn),
            "bare_eyes": any(GLASSES_RE.search(x) for x in had) and not any(GLASSES_RE.search(x) for x in worn),
            "bare_head": any(HAT_RE.search(x) for x in had) and not any(HAT_RE.search(x) for x in worn)}


# ---------------------------------------------------------------- 3. the shots

SHOTS_SYSTEM = """You describe a video for MiniMax H3, a model that makes the same video again with some of its people replaced. H3 also gets the video itself. Your text tells it, shot by shot, who is where, what they do and what the camera does. The looks and clothes of the new people are added to your text afterwards, so you never write them.

You are given THE PEOPLE (the labels of the people who are replaced, and how to find them in the frames), THE SHOTS with their exact times, the TRANSCRIPT of what is said, and frames of every shot, each with a caption bar that gives its shot and time.

Write exactly these seven parts, each starting with its name and a colon on its own line. Plain text, no markdown, no notes.

OTHER PEOPLE:
One line for every other person who matters in the video and is not in THE PEOPLE, with the next free label: "<Subject 3> is the older man in the grey coat". Passers-by, guests and crowds get no label; call them "the guests in the background". If there is nobody, write none.

SETTING:
One or two sentences: the places, the background, the key objects and the light.

LOOK:
One or two sentences on the style of the picture: photorealistic or not, the kind of camera, the lens feel, the colours, the light.

SHOTS:
One entry per shot, in order. "[Shot 1]" has no time; every later one is "[Shot n] At MM:SS.mmm, ..." with the exact time given. Never add, leave out, merge or split a shot. For each shot, from what its frames show:
- the shot size and angle, and the camera movement (static, handheld sway, pan, push-in, following somebody)
- who is in frame, by label, and where: left, centre, right, foreground, background
- what each of them does: pose, movement of the body, arms and hands, the way they face, things they hold or touch
- what is behind them, and the light on them
Aim for 70 to 150 words per shot. A shot marked QUICK gets 15 to 40 words. A shot marked LONG gets 120 to 220 words.

BARE SKIN:
A checklist. One line per shot and person of THE PEOPLE who can be seen in it, with yes or no for every part:
[Shot 1] <Subject 1>: face=yes neck=yes collarbones=no shoulders=no arms=no hands=yes back=no stomach=no legs=no feet=no
Yes: the bare part can be seen in at least one frame of that shot, also when only a bit of it shows, such as a hand half in a pocket or the skin in an open collar. No: it is covered by cloth, gloves or hair, or outside the picture. Face: yes only if the eyes, nose or mouth can be seen, no for somebody seen only from behind. Collarbones: any skin below the neck and above the edge of the top. Stomach: the skin between a top and the trousers or skirt. Arms: skin above the wrists.

SOUND:
One sentence: what can be heard.

MUSIC:
One sentence on the music, or N/A.

RULES
- Call a person from THE PEOPLE only by their label and he, she or they as given there. In every shot where they can be seen, name the label first as somebody who does something: "<Subject 1> stands on the left and ...". Outside BARE SKIN, never write a word about their hair, face, skin, age, clothes, glasses, hat or jewellery. What they hold stays in your text.
- Never describe a facial expression, a look in the eyes or a mouth, for anybody: H3 takes them from the video, and a word for them makes the face exaggerate.
- A change inside a shot (the camera swings to somebody, the frame widens, somebody comes into or leaves the frame) is its own sentence that starts with "At MM:SS.mmm,", with the time taken from the captions: the first frame that shows the change. First describe what the shot shows before it. Never write "then the camera", "later" or "finally" without a time: H3 does an untimed change at once. Movement that lasts the whole shot needs no time.
- In a shot marked LONG, everything that changes needs its time, not only the camera. The sentences before the first time describe only what the shot shows in its first two seconds. After that, every new gesture, every arm or hand that is raised or lowered, every turn of the head or body, and everything that comes into view behind the people is its own sentence that starts with "At MM:SS.mmm,", in time order, at least one every three seconds. If the pose stays the same, say so with a time: "At 00:04.500, <Subject 1> keeps the same pose". Never mention in an earlier sentence something that is only seen later, not in SETTING either: say there only what the first seconds show.
- The TRANSCRIPT comes from a program that only listens. It can mistake noise, a shout or music for words, so check every line against the frames. Somebody is seen talking or singing at that time: write it into that shot as "<Subject 1> (S1) says, <d>[English] the exact words</d>" (or sings, raps), and number the speakers (S1), (S2) in the order they first speak. Nobody is seen talking or singing (a fight, a fall, a dance to music, a face turned away, an empty place): leave the line out and write nothing about it. Never write words that are not in the TRANSCRIPT. If it is empty, nobody speaks: write nothing about speech.
- Only use the labels <Subject n>, <Video 1> and <Audio 1>. English everywhere except inside <d>."""


def shots_message(cast, shots, duration, transcript, wishes, quick):
    lines = ["THE PEOPLE:"]
    for k, p in enumerate(cast, 1):
        w, row = p["photo"]["who"], p["row"]
        she = "she / her" if w in ("woman", "girl") else "he / him" if w in ("man", "boy") else "they / them"
        find = (row["video_clothes"] + row["video_accessories"])[:4]
        lines.append(f"<Subject {k}> = {row['replaces']}" + (f" (in the frames: {', '.join(find)})" if find else "") +
                     f". The new person is a {w}: write {she}. Seen in shot {', '.join(map(str, row['shots']))}.")
    lines += [f"The next free label is <Subject {len(cast) + 1}>.", "", f"THE SHOTS ({duration:.2f} seconds in all):"]
    for s in shots:
        mark = "(no time)" if s["index"] == 1 else f"At {fmt_time(s['start'])}"
        lines.append(f"[Shot {s['index']}] {mark} - runs from {fmt_time(s['start'])} to {fmt_time(s['end'])}" + (" - QUICK" if s["end_frame"] - s["start_frame"] < quick else " - LONG" if s["end"] - s["start"] > LONG_SHOT else ""))
    lines += ["", "TRANSCRIPT:", (transcript or "").strip() or "(empty)"]
    if wishes:
        lines += ["", f"ALSO ASKED FOR: {wishes}. Write it into the shots where it fits; everything else stays as the frames show it."]
    return "\n".join(lines + ["", "Now write the seven parts."])


def only_heard(prompt, transcript):
    """Takes out every spoken line the writer made up: most of its words must be in the transcript. Nothing heard at all: nobody
    "sings" or "talks" either, H3 would move their lips. -> prompt, removed lines"""
    if not (transcript or "").strip():
        at = prompt.find("detailed_description:")
        prompt = prompt[:at] + re.sub(r"\b(?:sings|speaks|talks|shouts|yells|screams)\b", "moves", VOICE_RE.sub("", prompt[at:])) if at >= 0 else prompt
    words = lambda t: re.findall(r"\w+", t.lower())
    heard, removed = set(words(transcript or "")), []
    flat = "".join(words(transcript or ""))                  # languages written without spaces

    def check(m):
        said = re.sub(r"^\s*\[[^\]]*\]", "", m.group(1)).strip()
        mine = words(said)
        if mine and ("".join(mine) in flat or sum(x in heard for x in mine) >= 0.6 * len(mine)):
            return m.group(0)
        removed.append(said)
        return "" if prompt[:m.start()].rstrip()[-1:] in ("", ".", "!", "?", ">") else "."
    line = r"(?:,? (?:and|while|as))? ?<(?:Subject|Audio) \d+>(?: \(S\d+\))?[^<.]*<d>(.*?)</d>[.,]?"
    return re.sub(r" {2,}", " ", re.sub(line, check, prompt, flags=re.S)), removed


# "her mouth open", "with a wide smile": written although it is not asked for, and H3 exaggerates it. Never inside spoken words (<d>).
FACE_RE = re.compile(r",?(?: and| then| while| as)* (?:opens|closes|moves) (?:her|his|their) mouth(?: wide| slightly)?,?\b(?![^<]*</d>)|"
                     r"(?:,| and| while| as)* (?:her|his|their) (?:mouth|lips) (?:opens?|moves?|closes?|parts?)\b[^,.;<]*(?![^<]*</d>)|"
                     r",?(?: and| while| with)? (?:(?:her|his|their|the|an?) )?(?:mouth|lips) (?:slightly |wide |half )?(?:open|opened|parted|closed|ajar)\b(?![^<]*</d>)|"
                     r",? (?:and |while )?(?:with )?(?:an? )(?:[a-z]+,? ){0,3}(?:smile|grin|frown|expression)(?: on (?:her|his|their) face)?\b(?![^<]*</d>)|"
                     r",? (?:and |while )?(?:smiling|grinning|laughing|frowning)(?: (?:broadly|softly|widely|slightly))?\b(?![^<]*</d>)", re.I)
SMILE_RE = re.compile(r"\b(?:opens|breaks|bursts) into (?:an? )?(?:[a-z]+ ){0,2}(?:smile|grin|laugh(?:ter)?)\b|\b(?:smiles|grins|laughs)(?: (?:broadly|softly|widely|slightly))?\b(?![^<]*</d>)", re.I)
VOICE_RE = re.compile(r",? as (?:if|though) (?:singing|speaking|talking|shouting|screaming)\b|,?(?: and| as| while) (?:(?:she|he|they) )?(?:also )?(?:is |are )?(?:sing|speak|talk|shout|yell|scream)(?:s|ing)?\b(?: along)?|(?<=, )(?:singing|speaking|talking|shouting)\b", re.I)
HAIR_RE = re.compile(r"\b(her|his|their)\s+(?:(?:long|short|medium|[a-z]+-length|dark|light|black|brown|blonde?|red|auburn|grey|gray|silver|white|golden|loose|curly|straight|wavy|"
                     r"thick|wet|braided|flowing|windswept),?\s+(?:and\s+)?)+(hair)\b", re.I)
LANGUAGES = {"en": "English", "es": "Spanish", "fr": "French", "de": "German", "it": "Italian", "pt": "Portuguese", "ru": "Russian", "tr": "Turkish", "hi": "Hindi",
             "ur": "Urdu", "ar": "Arabic", "ja": "Japanese", "ko": "Korean", "zh": "Chinese", "nl": "Dutch", "pl": "Polish"}


def time_lines(prompt, transcript, shots):
    """Every spoken line starts when it is heard: the time comes from the sound, not from the writer, who only sees a few frames."""
    flat = lambda t: re.findall(r"\w+", t.lower())
    heard = [(_secs(re.match(r"(\d+):(\d+)\.(\d+)", x)), _secs(re.match(r"[\d:.]+-(\d+):(\d+)\.(\d+)", x)), set(flat(x.split("  ", 1)[-1])))
             for x in (transcript or "").splitlines() if re.match(r"\d+:\d+\.\d+-\d+:\d+\.\d+  ", x)]
    m = re.match(r"\(language: (\w+)\)", transcript or "")
    language = LANGUAGES.get(m.group(1)) if m else None
    sec = prompt.split("detailed_description:\n", 1)
    if len(sec) < 2 or not heard:
        return prompt
    desc, rest = (sec[1].split("\n\noverall_soundscape", 1) + [""])[:2]
    style, entries = split_shots(desc)
    if len(entries) != len(shots):
        return prompt
    out = [style] if style else []
    for n, ((given, body), shot) in enumerate(zip(entries, shots), 1):
        said = sentences(body)
        for i, x in enumerate(said):
            d = _D_RE.search(x)
            if not d:
                continue
            mine = flat(re.sub(r"\[[^\]]*\]", "", d.group(0)[3:-4]))
            fit = [(sum(w in h for w in mine) / max(1, len(mine)), -a, a) for a, b, h in heard if b > shot["start"] and a < shot["end"]]
            if language and not d.group(0).startswith("<d>["):
                x = x.replace("<d>", f"<d>[{language}] ", 1)
            if fit and max(fit)[0] >= 0.6:
                at = max(max(fit)[2], shot["start"])
                bare = re.sub(r"^\s*(?:At|From) \d+:\d+\.\d+,?\s*", "", x)
                if not TIME_RE.search(_D_RE.sub("", bare)):
                    x = f"At {fmt_time(at)}, {bare}" if at > shot["start"] + 0.1 else bare
            said[i] = re.sub(r"</d>\s*\.$", "</d>", x)
        out.append(f"[Shot {n}] " + ("" if n == 1 or given is None else f"At {fmt_time(given)}, ") + " ".join(said))
    return sec[0] + "detailed_description:\n" + "\n".join(out) + "\n\noverall_soundscape" + rest


PARTS = ("OTHER PEOPLE", "SETTING", "LOOK", "SHOTS", "BARE SKIN", "SOUND", "MUSIC")
BODY = ("neck", "collarbones", "chest", "shoulders", "arms", "back", "stomach", "hands", "legs", "feet")


def read_bare(text):
    """'[Shot 1] <Subject 1>: face=yes neck=yes chest=no ...' -> {(shot, subject): [parts that show]}"""
    out = {}
    for n, line in re.findall(r"\[Shot (\d+)\]([^\[]*)", text or ""):
        for k, parts in re.findall(r"<Subject (\d+)>\s*:([^<]*)", line):
            said = {x.lower(): y.lower() == "yes" for x, y in re.findall(r"(\w+)\s*[=:]\s*(yes|no)\b", parts, re.I)}
            if "face" in said:
                out[int(n), int(k)] = [y for x in ("face",) + BODY if said.get(x) for y in ([x, "chest"] if x == "collarbones" else [x])]
    return out


GLOVES_RE = re.compile(r"\b(?:gloves|mittens)\b", re.I)


def about(body):
    """The sentences of a shot with the numbers of the people each one is about: "She lifts her hand" is about the one named last"""
    out, last = [], set()
    for x in sentences(body):
        tags = {int(k) for k in re.findall(r"<Subject (\d+)>", _D_RE.sub("", x))}
        last = tags or last
        out.append((x, tags or (last if len(last) == 1 and re.search(r"\b(?:she|he|they|her|his|their)\b", x, re.I) else set())))
    return out


def skin_line(k, p, bare, light):
    """H3 gives the new person's colour to the face, but bare skin next to the video's clothes stays the original person's, unless
    one line of retention_analysis names those parts (20 Dec, tiny clips: 5 of 5 with the parts named, 0 of 8 with a general line).
    Each piece then keeps only the parts of its own shots (prompting.skin_here): a stomach named in the wrong shot would be shown."""
    colour, d, at = p["photo"]["skin"], p["dress"], []
    for (n, j), parts in sorted(bare.items()):
        parts = [x for x in parts if x != "face"]
        if d["source"] != "video":                              # other clothes cover other parts
            parts = [x for x in parts if x in ("neck", "hands")]
        if any(GLOVES_RE.search(x) for x in d["clothes"] + d["kept"] + d["own"]):
            parts = [x for x in parts if x != "hands"]
        if j == k and parts and n not in light:                 # in coloured light the skin has the colour of the light
            at.append(f"{_list(parts)} in [Shot {n}]")
    return (f"Skin of <Subject {k}> ({'; '.join(at)}): attribute_transfer - the {colour} of {_list([f'<Picture {i}>' for i in p['pictures']])} replaces the "
            f"skin of {p['row']['replaces']} in every frame.") if at and colour else ""


_TAG = r"<Subject \d+>"


def other_people(text):
    """The lines of OTHER PEOPLE -> ["<Subject 3> is the older man ...", ...], also when the writer puts several people on one line
    ("<Subject 2> is the man. <Subject 3> is the bald man."), numbers the lines, or explains two at once ("<Subject 2> and <Subject 3> are ...")."""
    out = []
    for line in (text or "").splitlines():
        line, had = re.sub(r"^[\s\-*\u2022]*(?:\d+[.)]\s*)?(?=<Subject \d+>)", "", line).rstrip(" -"), set()
        if not re.match(_TAG, line):
            continue
        for x in re.split(rf"(?<=[.;,)])\s+(?:and\s+)?(?={_TAG}(?:(?:\s*,\s*|\s+and\s+|\s*&\s*){_TAG})*\s*(?:is\b|are\b|=|:|\())", line):
            group = re.match(rf"{_TAG}(?:(?:\s*,\s*|\s+and\s+|\s*&\s*){_TAG})+(?=\s*(?:is\b|are\b|=|:|\())", x)
            tags = re.findall(_TAG, group.group(0)) if group else [re.match(_TAG, x).group(0)]
            if tags[0] in had:                                  # one more sentence about the same person
                out[-1] += " " + x
            elif group:
                said = re.sub(r"^\s*(?:is\b|are\b|=|:)?\s*", "", x[group.end():])
                out += [f"{t} is one of {said}" for t in tags if said]
            elif re.search(r"\w", re.sub(r"^\s*(?:is\b|=|:|-)?", "", x[len(tags[0]):])):
                out.append(x.rstrip(" ,;-"))
            had |= set(tags)
    return out


def fill_shots(text, shots, seen):
    """The writer left out or added a shot three times: every shot gets the entry with its time, and a shot without one gets a plain line.
    seen: for each new person the shots they are in"""
    got, out = split_shots(text)[1], []
    for i, s in enumerate(shots, 1):
        near = [b for k, (t, b) in enumerate(got) if b and (k == 0 if i == 1 else t is not None and abs(t - s["start"]) < 0.1)]
        who = [f"<Subject {k}>" for k, at in enumerate(seen, 1) if i in at]
        out.append(f"[Shot {i}] " + ("" if i == 1 else f"At {fmt_time(s['start'])}, ") + (near[0] if near else
                   (f"{_list(who)} {'is' if len(who) == 1 else 'are'} in view and " + ("moves" if len(who) == 1 else "move") if who else "everything moves") +
                   " exactly as in <Video 1>, with the same framing, camera movement, background and light."))
    return "\n".join(out)


# AlphoGen, 27 Dec: "with wet curly hair hanging over her shoulders" describes the old person and works against the swap. Only such a
# description goes: a gesture on the hair, what follows the description and spoken words (<d>...</d>) stay.
_HAIR_LOOK = r"(?:very\s+)?(?:wet|damp|dry|curly|wavy|straight|frizzy|dark|light|brown|black|blonde?|red|grey|gray|long|short|loose|braided|shoulder-length)"
_HAIR_STATE = r"(?:hanging|falling|flowing|resting|draped|spread|lying|tied|pulled|swept|clinging|down|over|on|around|in|behind)"
OLD_HAIR_RE = re.compile(r"(?P<lead>,\s*|\s+with\s+)(?P<whose>(?:his|her|their)\s+)?" + _HAIR_LOOK + r"(?:(?:\s*,\s*|\s+and\s+|\s+)" + _HAIR_LOOK + r")*\s+hair\b"
                         r"(?P<state>\s+" + _HAIR_STATE + r"\b(?:(?!\s+(?:and|while|as|then|before|after|when)\b)[^,.;<])*"
                         r"(?:\s+and\s+(?:(?:his|her|their)\s+)?(?:shoulders?|neck|back|chest)\b)?)?", re.I)
HAIR_TOUCH_RE = re.compile(r"\b(?:play|toy|fiddl|fidget|twirl)\w*$", re.I)


def drop_old_hair(text):
    def clean(part):
        def one(m):
            after = part[m.end():]
            if m["lead"].strip().lower() == "with":
                if HAIR_TOUCH_RE.search(part[:m.start()]) or (m["whose"] and not m["state"]):
                    return m[0]                                                  # "plays with her wet hair"
            elif not m["state"] and not re.match(r"\s*[,.;]", after):
                return m[0]                                                      # ", her wet hair moves"
            if re.match(r"\s+and\s+(?:an?|the|his|her|their)\b", after):
                return m[0]                                                      # "with wet hair and a red top"
            return ""
        return re.sub(r",\s*,", ",", OLD_HAIR_RE.sub(one, part))
    return "".join(p if p.startswith("<d>") else clean(p) for p in re.split(r"(<d>.*?</d>)", text, flags=re.S))


ONLY_TIME_RE = re.compile(r"(?:(?<=\s)|^)At \d{1,2}:\d{2}\.\d{1,3}[.,]\s*(?=At \d|\[Shot|$)", re.M)


def read_shots(text, n_cast, shots, last=False, seen=()):
    """-> ({part: text}, errors). last: the writer has no more tries, so what can be filled in is filled in instead of stopping the run."""
    t = re.sub(r"(?m)^\s*#+\s*", "", re.sub(r"```\w*", "", (text or "").replace("\r", "").replace("**", "")))
    found = list(re.finditer(r"(?m)^\s*(" + "|".join(PARTS) + r")\s*:[ \t]*", t))
    out = {}
    for i, m in enumerate(found):
        out.setdefault(m.group(1), t[m.end():found[i + 1].start() if i + 1 < len(found) else len(t)].strip())
    if last and out.get("SHOTS") and split_shots(out["SHOTS"])[1]:
        out["SETTING"], out["LOOK"] = out.get("SETTING") or "the place shown in <Video 1>.", out.get("LOOK") or "Exactly the look of <Video 1>."
    errors = [f"the part {p} is missing" for p in ("SETTING", "LOOK", "SHOTS") if not out.get(p)]
    if errors:
        return out, errors
    out["SHOTS"] = FACE_RE.sub("", SMILE_RE.sub("holds the pose", out["SHOTS"]))
    out["SHOTS"] = HAIR_RE.sub(r"\1 \2", normalize_times(out["SHOTS"]))          # "her long hair sways": the length is the old person's
    out["SHOTS"] = ONLY_TIME_RE.sub("", drop_old_hair(out["SHOTS"]))
    if last:
        out["SHOTS"] = re.sub(r"<(?:Picture|Image) \d+>", "the photo", out["SHOTS"])
        for p in PARTS:
            out[p] = re.sub(r"<(Video|Audio) \d+>", r"<\1 1>", out.get(p, ""))
        got = split_shots(out["SHOTS"])[1]
        if len(got) != len(shots) or not all(b for _, b in got):
            out["SHOTS"] = fill_shots(out["SHOTS"], shots, seen)
    _, got = split_shots(out["SHOTS"])
    if len(got) != len(shots):
        errors.append(f"SHOTS has {len(got)} entries, but the video has exactly {len(shots)} shots (times: {', '.join(fmt_time(s['start']) for s in shots)})")
    elif not all(b for _, b in got):
        errors.append("these shots have no text: " + ", ".join(f"[Shot {i}]" for i, (_, b) in enumerate(got, 1) if not b))
    others = other_people(out.get("OTHER PEOPLE"))
    out["others"] = others = [x for x in others if int(re.match(r"<Subject (\d+)>", x).group(1)) > n_cast]
    known = set(range(1, n_cast + 1)) | {int(re.match(r"<Subject (\d+)>", x).group(1)) for x in others}
    strange = sorted({int(x) for p in (PARTS[1:] if last else ("SHOTS",)) for x in re.findall(r"<Subject (\d+)>", out.get(p, ""))} - known)
    if strange and last:                                        # somebody it never explained: they stay as they are
        others += [f"<Subject {k}> is another person" for k in strange]
        strange = []
    if strange:
        errors.append("SHOTS uses labels that OTHER PEOPLE does not explain: " + ", ".join(f"<Subject {k}>" for k in strange))
    for tag in sorted(set(re.findall(r"<(?:Picture|Image) \d+>|<(?:Video|Audio) (?!1>)\d+>", out["SHOTS"]))):
        errors.append(f"{tag} may not be used")
    return out, errors


# ---------------------------------------------------------------- 4. the prompt

def _list(x):
    return "" if not x else x[0] if len(x) == 1 else ", ".join(x[:-1]) + " and " + x[-1]


def _bare(x):
    return re.sub(r"^(?:an?|the|his|her|their) ", "", x)


def _pron(who):
    return ("She", "her") if who in ("woman", "girl") else ("He", "his") if who in ("man", "boy") else ("They", "their")


SMALL_RE = re.compile(r"\b(?:shoes?|sneakers?|boots?|sandals?|heels|loafers|socks?)\b", re.I)         # named in a close shot, H3 would widen it to show them


def _art(x):
    return x if re.match(r"(?:a|an|the|two)\s", x, re.I) else ("an " if x[:1].lower() in "aeiou" else "a ") + x


def hat_of(d):
    """The hat this person wears in the finished video, or None"""
    return next((x for x in d["kept"] + d["own"] + d["clothes"] if HAT_RE.search(x) and not re.search(r"\bheadband\b", x, re.I)), None)


LOWER_RE = re.compile(r"\b(?:trousers|pants|jeans|leggings|shorts|skirt|belt|tights|stockings|joggers|sweatpants|chinos|slacks)\b", re.I)
CLOSE_RE = re.compile(r"\bclose[- ]?ups?\b|\bfrom the (?:chest|shoulders?) up\b|\bhead[- ]and[- ]shoulders\b", re.I)


def is_close(body):
    """A close shot, going by its first sentences: the belt and the jeans named there made H3 zoom out to show them (20 Dec)"""
    return bool(CLOSE_RE.search(" ".join(sentences(body)[:1]))) and not re.search(r"\b(?:full|wide|medium) shot\b", " ".join(sentences(body)[:1]), re.I)


def look_tag(p, lit=False, close=False):
    """What one new person looks like, said once in every shot: "with light skin and black hair, in a red coat, wearing ..." """
    photo, d = p["photo"], p["dress"]
    # a hat comes first and the hair is not named: "with tousled hair ... wearing the grey flat cap" took the cap off (20 Dec)
    hat = hat_of(d)
    body = _list([x for x in (f"{_art(_bare(hat))} on the head" if hat else "", "" if lit else photo["skin"], "" if hat else photo["hair"], photo["beard"]) if x])
    worn = [x for x in d["clothes"] if not SMALL_RE.search(x) and not (close and LOWER_RE.search(x) and not re.search(r"\b(?:dress|jumpsuit|overalls)\b", x, re.I))][:5]
    things = ["the " + _bare(x) for x in d["kept"] + d["own"] if x != hat and (d["source"] == "video" or x in d["kept"] or GLASSES_RE.search(x) or HAT_RE.search(x))]
    # all of it, in every shot: with only "in black overcoat, wearing the flat cap" the cap was gone, and "in a white puffer jacket" left the old trousers (20 Dec)
    return ", ".join(x for x in (f"with {body}" if body else "", f"in {_list(worn)}" if worn else "", f"wearing {_list(things)}" if things else "") if x)


def tag_shots(entries, cast, shots, light, long_shot=5.2):
    """Every shot names each new person's look at their first mention, and again after a timed change in a long shot (H3 makes those in
    several pieces, and each piece reads only its own part)."""
    some_glasses, out = any(p["dress"]["glasses"] for p in cast), []
    for n, body in enumerate(entries, 1):
        long = shots[n - 1]["end"] - shots[n - 1]["start"] > long_shot
        for k, p in enumerate(cast, 1):
            tag, look, d, parts, last = f"<Subject {k}>", look_tag(p, n in light, is_close(body)), p["dress"], [], None
            plain, now, her = re.compile(re.escape(tag) + r"(?!'|\s*\(S)"), shots[n - 1]["start"], _pron(p["photo"]["who"])[1]
            for x in sentences(body):
                t = TIME_RE.search(_D_RE.sub("", x))
                now = _secs(t) if t else now
                m = plain.search(_D_RE.sub(lambda s: "\x00" * len(s.group(0)), x))
                if look and m and (last is None or long and now - last >= 2.5):
                    rest = x[m.end():]
                    x = x[:m.end()] + f", {look}" + ("" if rest[:1] in ",.;" else ",") + rest
                    bare = [f"both of {her} eyes are clearly visible"] if d["bare_eyes"] or some_glasses and not d["glasses"] else []   # or H3 gives
                    bare += [f"{her} whole head and hair are uncovered"] if d["bare_head"] else []                    # her somebody else's glasses
                    if bare and last is None:
                        x += f" {tag}'s face is bare: {' and '.join(bare)}."
                    last = now
                parts.append(x)
            if last is None and look and n in p["row"]["shots"] and re.search(re.escape(tag) + r"(?:'s (?:face|head|profile|eyes|hair)\b|\s*\(S)", body):
                parts.insert(0, f"{tag}, {look}, is in view.")
            body = " ".join(parts)
        out.append(body)
    return out


def assemble(cast, parts, shots, duration, light=()):
    """cast: [{"pictures": [numbers], "outfit_picture": number, "photo": read_photo, "row": a row of read_cast, "dress": dress()}], <Subject 1> first
    -> the full H3 prompt"""
    entries = [re.sub(r"^At\s+[\d:.]+\s*,?\s*", "", b) for _, b in split_shots(parts["SHOTS"])[1]]
    defs, who, keep, bare = [], [], [], read_bare(parts.get("BARE SKIN"))
    for k, p in enumerate(cast, 1):                             # "gloved hand" was the old person's, when the new clothes have no gloves
        if not any(GLOVES_RE.search(x) for x in p["dress"]["clothes"] + p["dress"]["kept"] + p["dress"]["own"]):
            entries = [" ".join(re.sub(r"\bgloved (?=hands?|fingers?|fists?|arms?|palms?)", "", x) if k in who_in else x for x, who_in in about(b)) for b in entries]
    for k, p in enumerate(cast, 1):                             # "the pockets of her trousers": the old clothes, when she wears others
        if p["dress"]["source"] != "video":
            entries = [" ".join(re.sub(r"\b(pockets?) of (?:(her|his|their)|the) [a-z]+\b", lambda m: f"{m.group(1)}", x) if k in who_in else x for x, who_in in about(b)) for b in entries]
    for (n, k), seen in bare.items():                           # hands the shot speaks of are there, also half in a pocket
        if "hands" not in seen and n <= len(entries) and any(k in who_in and re.search(r"\b(?:hands?|fingers?|fists?)\b", x) for x, who_in in about(entries[n - 1])):
            seen.append("hands")
    for k, p in enumerate(cast, 1):
        s, photo, row, d = f"<Subject {k}>", p["photo"], p["row"], p["dress"]
        pics = _list([f"<Picture {i}>" for i in p["pictures"]])
        She, her = _pron(photo["who"])
        wears, keeps = ("wear", "keep") if She == "They" else ("wears", "keeps")
        kept, own = _list(["the " + _bare(x) for x in d["kept"]]), _list(d["own"])
        video = d["source"] == "video"
        outfit = f"the outfit from <Picture {p['outfit_picture']}>" if d["source"] == "photo" else "this new outfit"
        if video:
            wear = (f"{She} {wears} exactly the clothes of {row['replaces']}, as in <Video 1>: {', '.join(d['clothes'] + d['kept']) or 'the same clothes'}" +
                    (f"; only {own} from {pics}" if own else "") + f". {her.capitalize()} face, hair, skin and body are those of {pics}.")
        else:
            wear = (f"{She} {wears} {outfit}: {', '.join(d['clothes'] + d['own']) or 'as in the picture'}; " +
                    (f"of the source person {She.lower()} {keeps} only {kept}, nothing else of the source person's clothes, glasses, jewellery or accessories remains."
                     if kept else "none of the source person's clothes, glasses, jewellery or accessories remain."))
        age = f" {photo['age']}," if photo["age"] else ""
        defs.append(f"{s} is the {photo['who']} from {pics},{age} with {photo['looks']}. {wear} {s} replaces {row['replaces']} in <Video 1>, in every shot "
                    f"where that person appears.")
        stays = [_bare(x) for x in (d["clothes"] if video else []) + d["kept"]]
        who.append(f"{s} replaces {row['replaces']}, with the face, hair and skin of {pics}" + ("" if video else f" and {outfit} ({', '.join(d['clothes'])})") +
                   (f", and keeps the source person's {_list(stays)}" if stays else ""))
        seen = sorted(set(row["shots"]) | {i for i, b in enumerate(entries, 1) if s in b})
        keep.append(f"{s} (appears in {', '.join(f'[Shot {i}]' for i in seen)}): attribute_transfer - the identity{'' if video else ' and outfit'} from {pics} "
                    f"replaces {row['replaces']} in <Video 1> in every frame, from the very first frame; never show the {'face or hair' if video else 'face, hair or clothes'} "
                    f"of the source person.")
        if d["kept"]:
            keep.append(f"Worn by {s}: fully_preserved - the {_list([_bare(x) for x in d['kept']])} of <Video 1> stay{'s' if len(d['kept']) == 1 and not re.search(r'(?:[^s]s)$', _bare(d['kept'][0])) else ''} on {s} in every frame.")
        # a line of their own, like the skin: with the clothes kept, H3 otherwise leaves a person who looks a bit like the new one as she was
        # (20 Dec: red light and fight clip swapped only with these two lines). Under a hat the hair is not named, it took the hat off.
        keep.append(f"Face of {s}: attribute_transfer - the face of {pics} replaces the face of {row['replaces']} in every frame.")
        if photo["hair"] and not hat_of(d):
            keep.append(f"Hair of {s}: attribute_transfer - the {photo['hair']} of {pics} replaces the hair of {row['replaces']} in every frame.")
        keep += [x for x in [skin_line(k, p, bare, light)] if x]
    top = len(cast)
    for x in parts.get("others", []):
        m = re.match(r"(<Subject (\d+)>)\s*(?:is|=|:|-)?\s*(.+?)[. ]*$", x)
        top = max(top, int(m.group(2)))
        defs.append(f"{m.group(1)} is {m.group(3)} in <Video 1>, who is not replaced and keeps exactly their look.")
        at = [i for i, b in enumerate(entries, 1) if m.group(1) in b]
        if at:
            keep.append(f"{m.group(1)} (appears in {', '.join(f'[Shot {i}]' for i in at)}): fully_preserved - exactly as in <Video 1>.")
    place = f"<Subject {top + 1}>"
    defs += [f"{place} is the setting of <Video 1>: " + " ".join(parts["SETTING"].split()),
             f"<Video 1> is the source video for the target video edit, a {duration:.2f}-second section at 24 fps. It provides the exact camera framing, camera "
             "movement, cuts, timing, body movement, gestures, gaze, expressions, lip movement and choreography.",
             "<Audio 1> is the synchronized soundtrack of <Video 1> and is reused unchanged."]
    keep += [f"{place} (appears in every shot): fully_preserved - retained exactly, from the same camera angles.",
             "<Video 1> (camera, cuts, timing and performance): partially_preserved - preserve every camera move, cut, pose, gesture, gaze, expression, lip movement "
             "and timing; do not preserve the replaced people's faces" + (" and clothes" if any(p["dress"]["source"] != "video" for p in cast) else "") + ".",
             "<Audio 1>: fully_copy - <Audio 1> is reused 1:1 as the target video's complete final audio track."]
    entries = tag_shots(entries, cast, shots, light)
    for (n, k), seen in bare.items():
        if "face" not in seen and 1 <= n <= len(entries) and k <= len(cast) and f"<Subject {k}>" in entries[n - 1]:
            q = cast[k - 1]
            entries[n - 1] = entries[n - 1].rstrip() + " " + away(k, q["outfit_picture"], f"hair below the {_bare(hat_of(q['dress']))}" if hat_of(q["dress"]) else q["photo"]["hair"], "" if n in light else q["photo"]["skin"])
    lines = [" ".join(parts["LOOK"].split())] + [f"[Shot {i}] {b}" if i == 1 else f"[Shot {i}] At {fmt_time(s['start'])}, {b}" for i, (s, b) in enumerate(zip(shots, entries), 1)]
    return voices(join_sections({
        "subject_definitions": "\n".join(defs),
        "summary": "[video editing + reference generation + audio reuse] The target video is an edited version of <Video 1>. " + "; ".join(who) + ". The camera framing, camera "
                   "movement, cuts, timing, performance, gestures, setting, lighting, colour grade, all other people and the <Audio 1> soundtrack are preserved exactly.",
        "retention_analysis": "\n".join(keep),
        "detailed_description": "\n".join(lines),
        "overall_soundscape": "The soundtrack <Audio 1> is copied in full. " + " ".join(parts.get("SOUND", "").split()),
        "non_diegetic_music": " ".join(parts.get("MUSIC", "").split()) or "N/A"}))


def understood(c, p):
    """One line for the node: what the sentence was taken to mean"""
    d = p["dress"]
    clothes = "from the video (the photo shows none)" if p["row"]["source"] == "photo" and d["source"] == "video" else \
        {"photo": "from the photo", "video": "from the video", "named": "as you wrote"}[d["source"]]
    extra = [f"{x} (video)" for x in d["kept"]] + [f"{x} (photo)" for x in d["own"]]
    return f"Character {c} = {p['row']['replaces']}\n   clothes {clothes}: {', '.join(d['clothes']) or '-'}\n   accessories: {', '.join(extra) or 'none'}"
