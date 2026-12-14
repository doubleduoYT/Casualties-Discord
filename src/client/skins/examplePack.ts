/**
 * "Patchwork": an ORIGINAL example skin pack, drawn in code by `claude` for
 * this project (no third-party, Casualties: Unknown or DeskSaw material).
 *
 * It exercises the whole pipeline through the same transactional loader an
 * imported pack would use:
 *  - per-part textures for head, torso, arms, forearms, thighs, shins, feet, tail;
 *  - hands deliberately omitted (missing-part fallback to the placeholder);
 *  - head expressions (happy, sleep, hurt, bliss) with its own eyes, an
 *    `incapacitated` condition, and a separately authored left-facing head;
 *  - decorations: a scarf in front of the upper torso, a bow behind the tail.
 * The manifest uses the core semantic skin schema (#52).
 * Files are generated lazily on first use, encoded as indexed PNG.
 */
import { PixelCanvas } from "../sprites/canvas";
import { encodeIndexedPng } from "../sprites/png";

/** Index → ARGB. 0 is transparent. */
const PAL = [0x00000000, 0xff2a9d8f, 0xff1f6f66, 0xffe9c46a, 0xffe76f51, 0xfff4f1de, 0xff264653, 0xfff2a7a0, 0xffffffff];
const FROST = [0x00000000, 0xff70a6d9, 0xff37547b, 0xfff4d777, 0xffc37dde, 0xffe7f2fb, 0xff263751, 0xffe8a5c3, 0xffffffff];
const T = 1, TD = 2, O = 3, C = 4, S = 5, D = 6, P = 7, W = 8;
/** Texture pixels per model unit. */
const PPU = 160;

function png(c: PixelCanvas, palette: number[]): Uint8Array {
  return encodeIndexedPng({ width: c.width, height: c.height, pixels: c.px, palette });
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

/** A white bandage band with stitches across the middle of a panel (original). */
function bandaged(c: PixelCanvas): PixelCanvas {
  const y0 = Math.floor(c.height * 0.4), y1 = Math.max(y0 + 2, Math.floor(c.height * 0.6));
  c.rect(0, y0, c.width, y1 - y0, W);
  for (let x = 1; x < c.width; x += 3) c.set(x, y0, S);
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

const cached = new Map<boolean, SkinPackFiles>();

/** Builds (once) the example pack's manifest text and files. */
export function patchworkPack(frost = false): SkinPackFiles {
  const hit = cached.get(frost);
  if (hit) return hit;
  const files = new Map<string, Uint8Array>();
  const add = (path: string, c: PixelCanvas) => {
    files.set(path, png(c, frost ? FROST : PAL));
    return path;
  };
  const limb = (name: string, wU: number, lU: number, patch: number, seed: number) => add(`limbs/${name}.png`, panel(...dims(wU, lU), patch, seed));
  // Core schema (#52): sizes in model units (body heights), UV pivots (v down).
  const img = (texture: string, width: number, height: number, pivotX = 0.5, pivotY = 0.5) => ({ texture, width, height, pivotX, pivotY });
  const headLook = (face: "normal" | "happy" | "sleep" | "hurt" | "bliss") => ({ right: img(add(`head/${face}.png`, head(face)), 0.16, 0.18) });
  const parts: Record<string, unknown> = {
    head: {
      // The base also has authored left-facing art (its own coral ear).
      base: { right: img(add("head/normal.png", head("normal")), 0.16, 0.18), left: img(add("head/normal-left.png", head("normal", true)), 0.16, 0.18) },
      expressions: { happy: headLook("happy"), bliss: headLook("bliss"), sleep: headLook("sleep"), hurt: headLook("hurt") },
      conditions: { incapacitated: headLook("hurt") },
    },
    upperTorso: {
      base: { right: img(limb("upper-torso", 0.21, 0.22, O, 2), 0.21, 0.22) },
      decorations: [{ id: "scarf", appearance: { right: img(add("deco/scarf.png", scarf()), 0.23, 0.07) }, x: 0, y: 0.085, layer: 1 }],
    },
    lowerTorso: { base: { right: img(limb("lower-torso", 0.17, 0.16, C, 5), 0.17, 0.16) } },
    tail: {
      base: { right: img(limb("tail", 0.22, 0.045, O, 1), 0.22, 0.045) },
      decorations: [{ id: "bow", appearance: { right: img(add("deco/bow.png", bow()), 0.06, 0.05) }, x: -0.08, y: 0, layer: -1 }],
    },
  };
  const pairs: [string, number, number, number][] = [
    ["UpperArm", 0.055, 0.135, O], ["Forearm", 0.048, 0.125, C], ["Thigh", 0.082, 0.2, O], ["Shin", 0.058, 0.19, C], ["Foot", 0.105, 0.05, O],
  ];
  pairs.forEach(([seg, w, l, patch], i) => {
    const look: Record<string, unknown> = { base: { right: img(limb(seg.toLowerCase(), w, l, patch, i + 1), w, l) } };
    // Patchwork authors a bandaged "hurt" variant for arm and leg segments (per-part
    // condition art); Frost relies on the renderer's procedural condition overlay.
    if (!frost && seg !== "Foot") look.conditions = { hurt: { right: img(add(`limbs/${seg.toLowerCase()}-hurt.png`, bandaged(panel(...dims(w, l), patch, i + 1))), w, l) } };
    parts[`left${seg}`] = look;
    parts[`right${seg}`] = look;
  });
  // Patchwork deliberately exercises missing fingers. Frost draws all 16 parts.
  if (frost) {
    const hands = { base: { right: img(limb("hand", 0.062, 0.064, O, 7), 0.062, 0.064) } };
    parts.leftHand = parts.rightHand = hands;
    parts.lowerTorso = { base: { right: img(limb("frost-torso", 0.20, 0.16, C, 4), 0.20, 0.16) } };
  }
  const textures = [...files].map(([path, bytes]) => {
    const pixelWidth = (bytes[16] << 24 | bytes[17] << 16 | bytes[18] << 8 | bytes[19]) >>> 0;
    const pixelHeight = (bytes[20] << 24 | bytes[21] << 16 | bytes[22] << 8 | bytes[23]) >>> 0;
    return { path, pixelWidth, pixelHeight, byteLength: bytes.length };
  });
  const manifest = JSON.stringify({ version: 1, textures, parts });
  const pack = { manifest, files };
  cached.set(frost, pack);
  return pack;
}
