// Model Jutsu: show each node's report on the node after a run.
import { app } from "../../scripts/app.js";
import { api } from "../../scripts/api.js";
import { ComfyWidgets } from "../../scripts/widgets.js";

const SHOW_TEXT = ["ModelJutsuSwap", "ModelJutsuSmallFaces"];

app.registerExtension({
  name: "ModelJutsu.ShowText",
  async beforeRegisterNodeDef(nodeType, nodeData) {
    if (!SHOW_TEXT.includes(nodeData.name)) return;
    const onExecuted = nodeType.prototype.onExecuted;
    nodeType.prototype.onExecuted = function (message) {
      onExecuted?.apply(this, arguments);
      const text = (message?.text ?? []).join("\n");
      let w = this.widgets?.find((x) => x.name === "result");
      if (!w) {
        w = ComfyWidgets.STRING(this, "result", ["STRING", { multiline: true }], app).widget;
        w.serialize = false;                       // shown only, never saved into the workflow
        if (w.inputEl) { w.inputEl.readOnly = true; w.inputEl.style.opacity = 0.85; }
      }
      w.value = text;
      app.graph.setDirtyCanvas(true, true);
    };
  },
});

// Characters: ComfyUI puts the extra image slots of a saved workflow at the bottom of the node. Make them in their place first.
app.registerExtension({
  name: "ModelJutsu.CharacterSlots",
  async beforeRegisterNodeDef(nodeType, nodeData) {
    if (nodeData.name !== "ModelJutsuCharacters") return;
    const configure = nodeType.prototype.configure;
    nodeType.prototype.configure = function (data) {
      for (const saved of data?.inputs ?? []) {
        const group = /^character_\d\./.exec(saved.name)?.[0];
        if (!group || this.inputs.some((x) => x.name === saved.name)) continue;
        this.addInput(saved.name, saved.type, { shape: saved.shape, localized_name: saved.localized_name });
        const slot = this.inputs.splice(this.inputs.length - 1, 1)[0];
        this.inputs.splice(this.inputs.findLastIndex((x) => x.name.startsWith(group)) + 1, 0, slot);
      }
      return configure.apply(this, arguments);
    };
  },
});

// Characters: how many of H3's 9 images are used. Photos go first, the big faces use what is left. A 10th photo is not connected.
const MAX_IMAGES = 9;

app.registerExtension({
  name: "ModelJutsu.ImageCount",
  async beforeRegisterNodeDef(nodeType, nodeData) {
    if (nodeData.name !== "ModelJutsuCharacters") return;
    const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

    function photos(node) {                          // -> { character: number of connected photos }, without muted loaders
      const out = {};
      for (const x of node.inputs ?? []) {
        const c = /^character_(\d)\./.exec(x.name)?.[1];
        if (!c || x.link == null) continue;
        const from = node.graph?.getNodeById(node.graph.getLink?.(x.link)?.origin_id);
        if (from?.mode === 2 || from?.mode === 4) continue;
        out[c] = (out[c] ?? 0) + 1;
      }
      return out;
    }

    function refresh(node) {
      const w = node.widgets?.find((x) => x.name === "images");
      if (!w) return;
      const given = photos(node), n = Object.values(given).reduce((a, b) => a + b, 0);
      const faces = Object.keys(given).filter((c) => node.widgets.find((x) => x.name === `big_face_${c}`)?.value);
      const room = Math.max(0, MAX_IMAGES - n), left = faces.slice(room);
      const RED = "#ff6b6b", tone = n >= MAX_IMAGES ? RED : left.length ? "#ffc24b" : "";
      let lines = [[`${Math.min(MAX_IMAGES, n + faces.length)} of ${MAX_IMAGES} images used: ${plural(n, "photo")} + ${plural(faces.length - left.length, "big face")}`, tone]];
      if (n === MAX_IMAGES) lines = [[`MAXIMUM REACHED: ${n} of ${MAX_IMAGES} images`, tone]];
      if (n > MAX_IMAGES) lines = [[`TOO MANY: ${n} images, maximum ${MAX_IMAGES}. Disconnect ${n - MAX_IMAGES}.`, tone]];
      else if (left.length) lines.push([room ? `No room for the big face of character ${left.join(", ").replace(/, (?=\d$)/, " and ")}` : "No room for big faces", tone]);
      if (n < MAX_IMAGES && !left.length && n + faces.length === MAX_IMAGES) lines.push([`Maximum ${MAX_IMAGES} images allowed`, RED]);   // every one of the 9 is in use: said in red, on the line below
      const text = lines.map((l) => l.join("|")).join("\n");
      if (w.note !== text) {
        w.note = text;
        if (w.noteEl) w.noteEl.replaceChildren(...lines.map(([s, colour]) => { const d = document.createElement("div"); d.textContent = s; d.style.color = colour; return d; }));
        else { w.value = lines.map((l) => l[0]).join("\n"); if (w.inputEl) w.inputEl.style.color = lines.some((l) => l[1] === RED) ? RED : tone; }   // plain text box: one colour for all of it
        node.setDirtyCanvas(true, true);
      }
      const el = w.noteEl, wide = el?.clientWidth;
      if (wide >= 120 && (wide !== w.noteW || text !== w.noteFor)) {   // tall enough for its lines, also when a narrow node wraps them
        w.noteW = wide; w.noteFor = text;
        const need = Math.max(62, [...el.children].reduce((h, d) => h + d.offsetHeight, 0) + 6 + 20);   // 6 = the box's own padding, 20 = the space ComfyUI leaves around it
        if (need !== (w.noteH ?? 62)) {
          const snug = Math.abs(node.size[1] - node.computeSize()[1]) < 2;   // a node at its smallest height follows the box both ways; a taller one only grows if it has to
          w.noteH = need;
          const least = node.computeSize()[1];
          node.setSize([node.size[0], snug ? least : Math.max(node.size[1], least)]);
          node.setDirtyCanvas(true, true);
        }
      }
    }

    const onNodeCreated = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function () {
      onNodeCreated?.apply(this, arguments);
      let w;
      if (this.addDOMWidget) {                       // a box that looks like the text boxes, where each line can have its own colour
        const el = document.createElement("div");
        el.className = "comfy-multiline-input";
        Object.assign(el.style, { background: "var(--comfy-input-bg)", color: "var(--input-text)", fontFamily: "monospace", lineHeight: "16px", padding: "3px 4px", overflow: "hidden", whiteSpace: "pre-wrap", overflowWrap: "anywhere", boxSizing: "border-box" });
        el.style.setProperty("font-size", "13px", "important");
        w = this.addDOMWidget("images", "note", el, { getValue: () => w?.note ?? "", setValue: () => {} });
        w.noteEl = el;
      } else {
        w = ComfyWidgets.STRING(this, "images", ["STRING", { multiline: true }], app).widget;
        if (w.inputEl) { w.inputEl.readOnly = true; w.inputEl.style.setProperty("font-size", "13px", "important"); w.inputEl.style.overflow = "hidden"; }
      }
      if (!w) return;
      w.serialize = false;                           // shown only, never saved into the workflow
      w.options ??= {};
      w.options.serialize = false;
      w.options.getMinHeight = w.options.getMaxHeight = () => w.noteH ?? 62;
      refresh(this);
    };
    for (const event of ["onConfigure", "onConnectionsChange", "onWidgetChanged", "onDrawForeground"]) {
      const before = nodeType.prototype[event];
      nodeType.prototype[event] = function () {
        const r = before?.apply(this, arguments);
        if (event === "onDrawForeground") refresh(this);
        else setTimeout(() => refresh(this), 0);     // after ComfyUI has added or removed the slot
        return r;
      };
    }
    const onConnectInput = nodeType.prototype.onConnectInput;
    nodeType.prototype.onConnectInput = function (slot) {
      const x = this.inputs?.[slot];
      if (/^character_\d\./.test(x?.name ?? "") && x.link == null &&
          Object.values(photos(this)).reduce((a, b) => a + b, 0) >= MAX_IMAGES) {
        app.extensionManager?.toast?.add({ severity: "warn", summary: `Maximum ${MAX_IMAGES} images`, life: 7000,
          detail: `MiniMax H3 accepts ${MAX_IMAGES} images in total. This one was not connected. Disconnect another image first.` });
        return false;
      }
      return onConnectInput?.apply(this, arguments) ?? true;
    };
  },
});

// Prompt Maker: one box. The switch says what it holds: your sentence (on) or your own prompt (off); the box remembers both.
// While it is empty it shows how to write it, in grey. After a run a second box shows the prompt that was made.
const RULES_ON = `HOW TO WRITE IT

Example:  The woman is Character 1.

Character 1, 2, 3 ... are the people in your PHOTOS
(the slots of the Characters node).

1. Point at a person in the VIDEO and say which
    Character takes their place:
    "The girl on the left is Character 1."
    "The man in the hat is Character 2."

2. Clothes come from the photo. Want other clothes? Say so:
    "Character 1 wears the clothes of the video."
    "Character 2 wears a black suit."

That's all. Movement, camera, background and sound
come from your video, so don't describe them.

After a run, a box below shows how your words were read.`;

const RULES_OFF = `YOUR OWN PROMPT

Your words are used as you write them.

WITH CHATGPT, CLAUDE, GEMINI OR ANY OTHER LLM:
1. Leave this box empty and press Run. No video is made yet.
2. Press Save pictures and Copy text below, and give both
    to the LLM. At the end, write who replaces whom.
3. Paste its prompt here and press Run.

BY HAND: run once with prompt maker on, copy the prompt it
makes, change what you want and paste it here.`;

const say = (severity, summary, detail) => app.extensionManager?.toast?.add({ severity, summary, detail, life: 5000 });

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {                                          // ComfyUI opened from another PC (http): the browser has no clipboard there
    const t = document.createElement("textarea");
    t.value = text;
    t.style.cssText = "position:fixed;opacity:0";
    document.body.append(t);
    t.select();
    const done = document.execCommand("copy");
    t.remove();
    if (!done) return say("error", "Not copied", "Click in the text, press Ctrl+A and Ctrl+C.");
  }
  say("success", "Text copied", "Paste it into your LLM.");
}

async function savePictures(images) {
  try {
    for (const [i, x] of images.entries()) {
      const r = await fetch(api.apiURL(`/view?${new URLSearchParams({ filename: x.filename, subfolder: x.subfolder ?? "", type: x.type ?? "output" })}`));
      if (!r.ok) throw new Error(r.status);
      const a = document.createElement("a");
      a.href = URL.createObjectURL(await r.blob());
      a.download = images.length > 1 ? `prompt sheet ${i + 1} of ${images.length}.png` : "prompt sheet.png";
      document.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 60000);
      await new Promise((ok) => setTimeout(ok, 400));   // one after the other, or the browser keeps only the last
    }
    say("success", images.length > 1 ? `${images.length} pictures saved` : "Picture saved", "Give all of them to your LLM.");
  } catch {
    say("error", "Not saved", "The pictures are in ComfyUI's output folder, in modeljutsu.");
  }
}

app.registerExtension({
  name: "ModelJutsu.PromptMaker",
  async beforeRegisterNodeDef(nodeType, nodeData) {
    if (nodeData.name !== "ModelJutsuPlan" || !nodeData.input?.required?.text) return;
    const find = (node, name) => node.widgets?.find((w) => w.name === name);

    function refresh(node) {
      const on = find(node, "prompt_maker")?.value, box = find(node, "text");
      if (!box) return;                              // never stop a workflow from loading
      box.options ??= {};
      box.options.placeholder = on ? RULES_ON : RULES_OFF;
      if (box.inputEl) box.inputEl.placeholder = box.options.placeholder;
      node.setDirtyCanvas(true, true);
    }

    const onNodeCreated = nodeType.prototype.onNodeCreated;
    nodeType.prototype.onNodeCreated = function () {
      onNodeCreated?.apply(this, arguments);
      const toggle = find(this, "prompt_maker");
      if (!toggle) return;
      const callback = toggle.callback;
      this.boxMode = toggle.value;
      toggle.callback = (...args) => {
        callback?.apply(toggle, args);
        if (toggle.value !== this.boxMode) {         // put the other text in the box, keep this one for later
          const box = find(this, "text");
          if (!box) return refresh(this);
          const other = this.properties.other_text ?? "";
          this.properties.other_text = box.value;
          box.value = other;
          this.boxMode = toggle.value;
        }
        refresh(this);
      };
      refresh(this);
    };
    const configure = nodeType.prototype.configure;
    nodeType.prototype.configure = function (data) {  // a workflow saved when there were two boxes
      const v = data?.widgets_values;
      if (Array.isArray(v) && v.length >= 5 && typeof v[1] === "string" && typeof v[2] === "string" && ["768", "480"].includes(v[3])) {
        const [on, sentence, own, size, seconds] = v;
        data = { ...data, widgets_values: [on, on ? sentence : own, size, seconds], properties: { ...data.properties, other_text: on ? own : sentence },
          inputs: data.inputs?.filter((x) => !["instruction", "own_prompt"].includes(x.name)) };
        delete data.widgets_values_named;
      }
      return configure.call(this, data);
    };
    const onConfigure = nodeType.prototype.onConfigure;
    nodeType.prototype.onConfigure = function () {
      onConfigure?.apply(this, arguments);
      this.boxMode = find(this, "prompt_maker")?.value;
      refresh(this);
    };
    const onExecuted = nodeType.prototype.onExecuted;
    nodeType.prototype.onExecuted = function (message) {
      onExecuted?.apply(this, arguments);
      const all = (message?.text ?? []).join("\n");
      const sheet = !!message?.sheet;                // prompt maker off, empty box: the text for the LLM, shown as it is
      const [report, ...prompt] = all.split("\n\n");
      const [understood, details] = report.includes("\nDETAILS\n") ? report.split("\nDETAILS\n") : ["", report];      // how the sentence was read comes first
      let last = find(this, "last_run");
      if (!last) {
        last = ComfyWidgets.STRING(this, "last_run", ["STRING", { multiline: true }], app).widget;
        last.serialize = false;                      // shown only, never saved into the workflow
        last.options ??= {};
        last.options.serialize = false;
        if (last.inputEl) { last.inputEl.readOnly = true; last.inputEl.style.opacity = 0.85; }
      }
      last.value = sheet ? all : `${understood ? understood + "\n\n\nTHE PROMPT\n\n" : ""}${prompt.join("\n\n")}\n\n\nREPORT\n\n${details}`;
      for (const name of ["Copy text", "Save pictures"]) {      // only while the prompt sheet is on the node
        const old = this.widgets.findIndex((x) => x.name === name);
        if (old >= 0) this.widgets.splice(old, 1);
      }
      if (sheet) {
        const pictures = message.images ?? [];
        for (const [name, press] of [["Copy text", () => copyText(all)], ["Save pictures", () => savePictures(pictures)]]) {
          const b = this.addWidget("button", name, null, press, { serialize: false });
          b.serialize = false;
          this.widgets.splice(this.widgets.indexOf(b), 1);
          this.widgets.splice(this.widgets.indexOf(last), 0, b);     // above the text
        }
        if (message.sheet[0]) say("warn", "Long video", message.sheet[0]);
        const least = this.computeSize()[1];
        if (this.size[1] < least) this.setSize([this.size[0], least]);
      }
      this.setDirtyCanvas(true, true);
    };
  },
});
