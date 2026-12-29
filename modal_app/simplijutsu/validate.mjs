// Free check of a job's first graph by a real ComfyUI, nothing run: node validate.mjs <checkout> <ComfyUI address> < job.json
import { readFileSync } from 'node:fs';
import { render } from './render.mjs';

const [root, base] = process.argv.slice(2);
const VALID = 'GRAPH_VALID';
const answer = await render(root, JSON.parse(readFileSync(0, 'utf8')), {
  base,
  async fetch(url, init) {
    if (url !== `${base}/prompt`) return fetch(url, init);
    const response = await fetch(`${base}/rehearsal/validate`, init);
    if (response.ok) throw Object.assign(new Error(VALID), { code: VALID });
    return response;
  },
}).then(() => ({ code: 'NOT_CHECKED', message: '' }), ({ code, message }) => ({ code: String(code), message }));
console.log(JSON.stringify(answer.code === VALID ? { result: answer.code } : { error: answer }));
process.exit(answer.code === VALID ? 0 : 1);
