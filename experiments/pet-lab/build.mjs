// Builds the pet lab into one self-contained HTML file (no network).
// Usage: node experiments/pet-lab/build.mjs [out.html]
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const here = dirname(fileURLToPath(import.meta.url));
const target = resolve(process.argv[2] ?? "dist/pet-lab.html");
const result = await build({ entryPoints: [resolve(here, "lab.ts")], bundle: true, write: false, format: "iife", target: "es2022" });
const code = result.outputFiles[0].text.replace(/<\/script/gi, "<\\/script");
const html = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Casualties: Discord — pet lab (browser prototype)</title>
<style>
body{margin:0;padding:12px;background:#313338;color:#dbdee1;font:13px system-ui,sans-serif}
#stage{position:relative;overflow:hidden;background:linear-gradient(#2b2d31 88%,#1e1f22 88%);border-radius:8px;touch-action:none;user-select:none}
.part{position:absolute;left:0;top:0;transform-origin:50% 50%;visibility:hidden}
#controls{margin:8px 0;display:flex;flex-wrap:wrap;gap:6px;align-items:center}
button,select{background:#404249;color:#dbdee1;border:0;border-radius:4px;padding:4px 8px}
pre{background:#1e1f22;padding:8px;border-radius:6px;white-space:pre-wrap}
fieldset{border:1px solid #404249;border-radius:6px;display:flex;flex-wrap:wrap;gap:6px;align-items:center;max-width:900px}
output{display:block;white-space:pre-wrap;margin-top:6px}
.note{color:#949ba4;max-width:640px}
</style>
<h3>Pet lab — browser prototype of a continuous, touchable articulated pet</h3>
<p class="note">Local transport model only (Codex's mounted-subtree mock plus a lab appearance/touch channel). Not Sunbird, not Android: no such host API is verified. One mount, stable part ids, acknowledged batches; never a remount per frame.</p>
<div id="stage"></div>
<div id="controls">
<label>skin <select id="skin"><option value="default">Default</option><option value="patchwork">Patchwork</option><option value="frost">Frost</option></select></label>
<label>stance <select id="stance"><option>stand</option><option>walk</option><option>sit</option><option>rest</option><option>sleep</option><option>exhausted</option><option>incapacitated</option></select></label>
<button data-act="eat">eat</button><button data-act="drink">drink</button><button data-act="pain">pain</button>
<button id="face">turn</button>
<label>rate <select id="hz"><option>15</option><option selected>30</option><option>60</option></select> Hz</label>
<label><input type="checkbox" id="reduced"> reduced motion</label>
<label><input type="checkbox" id="acks" checked> host acknowledges</label>
<button id="root">replace root</button><button id="reload">reload pet</button>
</div>
<fieldset id="condition"><legend>Synthetic body condition (isolated #51 model — cosmetic only, never saved, no gameplay authority)</legend>
<label>preset <select id="preset"><option value="">—</option><option value="healthy">healthy</option><option value="legs">injured legs</option><option value="arm">bleeding left arm</option><option value="tired">low alertness</option><option value="collapse">collapsed</option></select></label>
<label>part <select id="part"></select></label>
<label>integrity <input type="range" id="c-integrity" min="0" max="1" step="0.05"></label>
<label>pain <input type="range" id="c-pain" min="0" max="1" step="0.05"></label>
<label>bleed <input type="range" id="c-bleed" min="0" max="1" step="0.05"></label>
<label>impairment <input type="range" id="c-impairment" min="0" max="1" step="0.05"></label>
<label>alertness <input type="range" id="alert" min="0" max="1" step="0.05" value="1"></label>
<button id="adv60">recover 60 s</button><button id="adv1h">recover 1 h</button>
</fieldset>
<pre id="stats"></pre>
<output>Loading…</output>
<script>${code}</script></html>`;
await mkdir(dirname(target), { recursive: true });
await writeFile(target, html);
console.log(target);
