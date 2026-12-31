// Copies SimpliJutsu's page (Apache-2.0) into vendor/simplijutsu, or checks that the copy is still the original.
//   node tools/sync-simplijutsu.mjs <checkout of SimpliGen/SimpliJutsu>          copy
//   node tools/sync-simplijutsu.mjs <checkout of SimpliGen/SimpliJutsu> --check  compare, change nothing
// Our changes to their files are the CHANGES below and nothing else: everything of ours lives in components/simplijutsu.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const COMMIT = "8d378eed15b23cd88612bc16cbffd9ee15f321c8";
const TARGET = join(dirname(fileURLToPath(import.meta.url)), "..", "vendor", "simplijutsu");
const FILES = [
  "LICENSE", "locales/en.json", "locales/fr.json",
  "src/copy/translator.mjs", "src/shared/runProgress.mjs", "src/shared/session.mjs",
  "src/shared/page/GuidePanel.jsx", "src/shared/page/guideBlocks.mjs", "src/shared/page/pageParts.mjs", "src/shared/page/PageErrorBoundary.jsx",
  "src/host/slots.css",
];
const CHANGES = {
  "src/host/slots.css": {
    what: "without the two rules on html, body and #root, which would restyle the whole site",
    apply: text => `/* Changed for AlphoGen, see UPSTREAM.md. */\n${text.replaceAll(/^(html, body, #root|body) \{.*\}\n/gm, "")}`,
  },
  "src/editor/model/modes.mjs": {
    what: "`restyle` is out of MODE_ORDER: \"Style\" is switched off (SWITCHED_OFF in lib/simplijutsu/config.ts)",
    apply: text => text.replace("'people', 'things', 'restyle', 'motion'", "'people', 'things', 'motion'"),
  },
};

const walk = dir => readdirSync(dir).flatMap(name => { const full = join(dir, name); return statSync(full).isDirectory() ? walk(full) : [full]; });
const [source, flag] = process.argv.slice(2);
if (!source) throw new Error("Give the path of a SimpliJutsu checkout");
const head = execFileSync("git", ["-C", source, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
if (head !== COMMIT) throw new Error(`Expected commit ${COMMIT}, found ${head}`);

const editor = walk(join(source, "src/editor")).map(file => relative(source, file).split(sep).join("/")).filter(file => !/\.test\.mjs$|\.fixture\./.test(file));
const wanted = new Map([...FILES, ...editor].sort().map(file => {
  const original = readFileSync(join(source, file), "utf8").replaceAll("\r\n", "\n");
  const text = CHANGES[file]?.apply(original) ?? original;
  if (CHANGES[file] && text.endsWith(original)) throw new Error(`${file}: the change no longer applies`);
  return [file, text];
}));
// Next cannot import Markdown as text: the guides travel in one JSON file.
wanted.set("guides.json", `${JSON.stringify(Object.fromEntries(["things", "restyle", "motion"].map(name => [name, readFileSync(join(source, `guides/${name}.md`), "utf8").replaceAll("\r\n", "\n")])), null, 2)}\n`);
wanted.set("UPSTREAM.md", `# SimpliJutsu

Copy of the page of https://github.com/SimpliGen/SimpliJutsu, commit ${COMMIT}.
Copyright 2026 SimpliGen, Apache License 2.0 (LICENSE). Their name and logo are not covered by the licence.

Do not edit these files: run \`node tools/sync-simplijutsu.mjs <checkout>\`. Changed files:

${Object.entries(CHANGES).map(([file, { what }]) => `- \`${file}\`: ${what}.`).join("\n")}
- \`guides.json\`: their \`guides/*.md\`, word for word, in one file.
`);

if (flag === "--check") {
  const present = new Set(walk(TARGET).map(file => relative(TARGET, file).split(sep).join("/")));
  const wrong = [...wanted].filter(([file, text]) => !present.has(file) || readFileSync(join(TARGET, file), "utf8").replaceAll("\r\n", "\n") !== text).map(([file]) => file);
  const extra = [...present].filter(file => !wanted.has(file));
  if (wrong.length || extra.length) throw new Error(`Not the original: ${[...wrong, ...extra].join(", ")}`);
  console.log(`${wanted.size} files identical to ${COMMIT.slice(0, 8)} plus the listed changes`);
} else {
  rmSync(TARGET, { recursive: true, force: true });
  for (const [file, text] of wanted) { mkdirSync(dirname(join(TARGET, file)), { recursive: true }); writeFileSync(join(TARGET, file), text); }
  console.log(`${wanted.size} files copied`);
}
