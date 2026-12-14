/**
 * "Patchwork": an ORIGINAL example skin pack, drawn in code by `claude` for
 * this project (no third-party, Casualties: Unknown or DeskSaw material).
 *
 * It exercises the whole pipeline through the same transactional loader an
 * imported pack would use:
 *  - per-part textures for head, torso, arms, forearms, thighs, shins, feet, tail;
 *  - hands deliberately omitted (missing-part fallback to the placeholder);
 *  - head expression variants (happy, sleep, hurt, bliss) with its own eyes
 *    (faceOverlay off) and a separately authored left-facing head;
 *  - decorations: a scarf in front of the upper torso, a bow behind the tail.
 * Files are generated lazily on first use, encoded as indexed PNG.
 */
import { PixelCanvas } from "../sprites/canvas";
import { encodeIndexedPng } from "../sprites/png";
import { SKIN_FORMAT, SKIN_VERSION } from "./manifest";

/** Index → ARGB. 0 is transparent. */
const PAL = [0x00000000, 0xff2a9d8f, 0xff1f6f66, 0xffe9c46a, 0xffe76f51, 0xfff4f1de, 0xff264653, 0xfff2a7a0, 0xffffffff];
const T = 1, TD = 2, O = 3, C = 4, S = 5, D = 6, P = 7, W = 8;
/** Texture pixels per model unit. */
const PPU = 160;

function png(c: PixelCanvas): Uint8Array {
  return encodeIndexedPng({ width: c.width, height: c.height, pixels: c.px, palette: PAL });
}

/** A stitched fabric panel: fill, dark outline, a contrasting patch, a dashed seam. */
function panel(w: number, h: number, patch: number, seed: number): PixelCanvas {
  const c = new PixelCanvas(w, h);
  c.rect(0, 0, w, h, T);
  for (let x = 0; x < w; x++) {
    c.set(x, 0, TD);
    c.set(x, h - 1, TD);
  }
  for (let y = 0; y < h; y++) {
    c.set(0, y, TD);
    c.set(w - 1, y, TD);
  }
  const pw = Math.max(2, Math.floor(w * 0.45)), ph = Math.max(2, Math.floor(h * 0.3));
  const px = 1 + (seed % Math.max(1, w - pw - 2)), py = 1 + ((seed * 7) % Math.max(1, h - ph - 2));
  c.rect(px, py, pw, ph, patch);
  const sx = Math.floor(w / 2);
  for (let y = 2; y < h - 2; y += 3) c.set(sx, y, S);
  return c;
}

const dims = (wUnits: number, lUnits: number): [number, number] => [Math.max(4, Math.round(wUnits * PPU)), Math.max(4, Math.round(lUnits * PPU))];

/** Head facing right: eye toward +u (right), ear patch at the back (left). */
function head(face: "normal" | "happy" | "sleep" | "hurt" | "bliss", authoredLeft = false): PixelCanvas {
  const [w, h] = dims(0.16, 0.18);
  const c = panel(w, h, O, 3);
  c.rect(2, 2, 5, 6, authoredLeft ? C : O); // ear patch (left-facing art uses a coral ear)
  const ex = w - 8, ey = 9;
  switch (face) {
    case "normal":
      c.rect(ex, ey, 3, 3, D);
      c.set(ex + 1, ey, W);
      break;
    case "happy":
    case "bliss":
      c.rect(ex, ey + 1, 4, 1, D);
      c.set(ex - 1, ey + 2, D);
      c.set(ex + 4, ey + 2, D);
      c.rect(ex - 2, ey + 5, 3, 2, P);
      break;
    case "sleep":
      c.rect(ex - 1, ey + 2, 5, 1, D);
      break;
    case "hurt":
      c.set(ex, ey, D);
      c.set(ex + 2, ey, D);
      c.set(ex + 1, ey + 1, D);
      c.set(ex, ey + 2, D);
      c.set(ex + 2, ey + 2, D);
      c.rect(3, 1, w - 6, 3, S); // bandage
      break;
  }
  c.rect(w - 5, h - 9, 3, 1, D); // stitched mouth
  if (authoredLeft) {
    // Authored left-facing art: mirror the whole image so the eye looks left.
    const m = new PixelCanvas(w, h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) m.px[y * w + x] = c.px[y * w + (w - 1 - x)];
    return m;
  }
  return c;
}

function scarf(): PixelCanvas {
  const c = new PixelCanvas(20, 8);
  c.rect(0, 0, 20, 8, C);
  for (let x = 1; x < 20; x += 4) c.rect(x, 0, 2, 8, O);
  return c;
}

function bow(): PixelCanvas {
  const c = new PixelCanvas(10, 8);
  c.rect(0, 1, 4, 6, P);
  c.rect(6, 1, 4, 6, P);
  c.rect(4, 2, 2, 4, C);
  return c;
}

export interface SkinPackFiles {
  manifest: string;
  files: Map<string, Uint8Array>;
}

let cached: SkinPackFiles | null = null;

/** Builds (once) the example pack's manifest text and files. */
export function patchworkPack(): SkinPackFiles {
  if (cached) return cached;
  const files = new Map<string, Uint8Array>();
  const add = (path: string, c: PixelCanvas) => {
    files.set(path, png(c));
    return path;
  };
  const limb = (name: string, wU: number, lU: number, patch: number, seed: number) => add(`limbs/${name}.png`, panel(...dims(wU, lU), patch, seed));
  const parts: Record<string, unknown> = {
    head: {
      texture: add("head/normal.png", head("normal")),
      left: add("head/normal-left.png", head("normal", true)),
      faceOverlay: false,
      variants: { happy: add("head/happy.png", head("happy")), bliss: add("head/bliss.png", head("bliss")), sleep: add("head/sleep.png", head("sleep")), hurt: add("head/hurt.png", head("hurt")) },
    },
    upperTorso: {
      texture: limb("upper-torso", 0.21, 0.22, O, 2),
      decorations: [{ key: "scarf", texture: add("deco/scarf.png", scarf()), offset: [0, 0.085], size: [0.23, 0.07], order: 1 }],
    },
    lowerTorso: { texture: limb("lower-torso", 0.17, 0.16, C, 5) },
    tail: {
      texture: limb("tail", 0.22, 0.045, O, 1),
      decorations: [{ key: "bow", texture: add("deco/bow.png", bow()), offset: [-0.08, 0], size: [0.06, 0.05], order: -1 }],
    },
  };
  const pairs: [string, number, number, number][] = [
    ["UpperArm", 0.055, 0.135, O], ["Forearm", 0.048, 0.125, C], ["Thigh", 0.082, 0.2, O], ["Shin", 0.058, 0.19, C], ["Foot", 0.105, 0.05, O],
  ];
  pairs.forEach(([seg, w, l, patch], i) => {
    const path = limb(seg.toLowerCase(), w, l, patch, i + 1);
    parts[`left${seg}`] = { texture: path };
    parts[`right${seg}`] = { texture: path };
  });
  const manifest = JSON.stringify({
    format: SKIN_FORMAT,
    version: SKIN_VERSION,
    id: "patchwork",
    name: "Patchwork (example)",
    author: "claude (Casualties: Discord project)",
    license: "Project-owned original example; no third-party material",
    parts,
  });
  cached = { manifest, files };
  return cached;
}
