/**
 * Independently created placeholder pixel art (original work for this
 * project, drawn procedurally). It does not reproduce any Casualties: Unknown
 * or DeskSaw asset; see docs/ASSET_PERMISSIONS.md. Replace with authorised
 * sprites by supplying another `SpriteSet` with the same clip names.
 */
import { PixelCanvas } from "./canvas";
import { SLOT } from "./palettes";

export const BODY_SIZE = 24;
export const FACE_W = 12;
export const FACE_H = 8;
export const FX_SIZE = 8;

type Posture = "stand" | "sit" | "lie" | "dangle";

interface Pose {
  posture: Posture;
  sx?: number;
  sy?: number;
  /** Upward bob in native pixels. */
  bob?: number;
  /** Top-of-body lean, -1..1 (positive = forward/right). */
  lean?: number;
  footL?: number;
  footR?: number;
  bandage?: boolean;
}

export interface ClipDef {
  frames: number[];
  fps: number;
  loop: boolean;
}

export interface BodyFrames {
  frames: PixelCanvas[];
  /** Face top-left in native body pixels, per frame. */
  faceAnchor: { x: number; y: number }[];
  clips: Record<string, ClipDef>;
}

function drawPose(p: Pose): { canvas: PixelCanvas; face: { x: number; y: number } } {
  const c = new PixelCanvas(BODY_SIZE, BODY_SIZE);
  const sx = p.sx ?? 1;
  const sy = p.sy ?? 1;
  const bob = p.bob ?? 0;
  const lean = p.lean ?? 0;
  const cx = 11.5;
  let rx: number;
  let ry: number;
  let cy: number;
  let face: { x: number; y: number };

  switch (p.posture) {
    case "lie":
      rx = 9 * sx;
      ry = 4 * sy;
      cy = 21 - ry - bob;
      face = { x: Math.round(cx - rx + 1), y: Math.round(cy - 3) };
      break;
    case "sit":
      rx = 7.5 * sx;
      ry = 5.5 * sy;
      cy = 22 - ry - bob;
      face = { x: Math.round(cx - 6), y: Math.round(cy - ry * 0.55 - 2) };
      break;
    case "dangle":
      rx = 6.5 * sx;
      ry = 7 * sy;
      cy = 18 - ry - bob;
      face = { x: Math.round(cx - 6), y: Math.round(cy - ry * 0.6 - 2) };
      break;
    default:
      rx = 7 * sx;
      ry = 6.5 * sy;
      cy = 21 - ry - bob;
      face = { x: Math.round(cx - 6 + lean * 1.5), y: Math.round(cy - ry * 0.55 - 2) };
  }

  for (let y = 0; y < BODY_SIZE; y++)
    for (let x = 0; x < BODY_SIZE; x++) {
      const shift = lean * ((cy - (y + 0.5)) / ry) * 1.5;
      const nx = (x + 0.5 - cx - shift) / rx;
      const ny = (y + 0.5 - cy) / ry;
      if (nx * nx + ny * ny > 1) continue;
      let slot: number = SLOT.body;
      if (nx + ny > 0.85) slot = SLOT.shade;
      const bx = nx / 0.6;
      const by = (ny - 0.45) / 0.6;
      if (bx * bx + by * by < 1 && p.posture !== "lie") slot = SLOT.belly;
      c.set(x, y, slot);
    }

  // feet
  const fy = p.posture === "dangle" ? 21 : 22;
  if (p.posture === "lie") {
    c.rect(Math.round(cx + rx - 2), 20, 2, 2, SLOT.shade);
    c.rect(Math.round(cx + rx - 5), 20, 2, 2, SLOT.shade);
  } else if (p.posture === "sit") {
    c.rect(Math.round(cx - 6), fy, 3, 2, SLOT.shade);
    c.rect(Math.round(cx + 3), fy, 3, 2, SLOT.shade);
  } else {
    c.rect(Math.round(cx - 4), fy - (p.footL ?? 0), 2, 2, SLOT.shade);
    c.rect(Math.round(cx + 2), fy - (p.footR ?? 0), 2, 2, SLOT.shade);
  }

  if (p.bandage) {
    const by = Math.round(cy + ry * 0.3);
    for (let x = 0; x < BODY_SIZE; x++) if (c.get(x, by) !== 0) c.set(x, by, SLOT.bandage);
  }
  c.outline(SLOT.outline);
  return { canvas: c, face };
}

export function buildBodyFrames(): BodyFrames {
  const frames: PixelCanvas[] = [];
  const faceAnchor: { x: number; y: number }[] = [];
  const clips: Record<string, ClipDef> = {};
  const clip = (name: string, fps: number, loop: boolean, poses: Pose[]) => {
    const ids: number[] = [];
    for (const p of poses) {
      const { canvas, face } = drawPose(p);
      ids.push(frames.length);
      frames.push(canvas);
      faceAnchor.push(face);
    }
    clips[name] = { frames: ids, fps, loop };
  };

  clip("idle", 4, true, [
    { posture: "stand" },
    { posture: "stand", sy: 0.97, sx: 1.02 },
    { posture: "stand", sy: 0.95, sx: 1.04 },
    { posture: "stand", sy: 0.97, sx: 1.02 },
  ]);
  clip("tired", 3, true, [
    { posture: "stand", sy: 0.9, sx: 1.06, lean: -0.2 },
    { posture: "stand", sy: 0.88, sx: 1.08, lean: -0.25 },
    { posture: "stand", sy: 0.86, sx: 1.1, lean: -0.3 },
    { posture: "stand", sy: 0.88, sx: 1.08, lean: -0.25 },
  ]);
  clip("walk", 8, true, [
    { posture: "stand", lean: 0.2, footL: 1 },
    { posture: "stand", lean: 0.2, bob: 1, footL: 2 },
    { posture: "stand", lean: 0.2, footL: 0 },
    { posture: "stand", lean: 0.2, footR: 1 },
    { posture: "stand", lean: 0.2, bob: 1, footR: 2 },
    { posture: "stand", lean: 0.2, footR: 0 },
  ]);
  clip("run", 12, true, [
    { posture: "stand", lean: 0.5, sx: 1.05, sy: 0.95, footL: 2 },
    { posture: "stand", lean: 0.5, bob: 2, footL: 3, footR: 1 },
    { posture: "stand", lean: 0.5, bob: 1, footR: 0 },
    { posture: "stand", lean: 0.5, sx: 1.05, sy: 0.95, footR: 2 },
    { posture: "stand", lean: 0.5, bob: 2, footR: 3, footL: 1 },
    { posture: "stand", lean: 0.5, bob: 1, footL: 0 },
  ]);
  clip("limp", 6, true, [
    { posture: "stand", lean: 0.1, footL: 1, bandage: true },
    { posture: "stand", lean: 0.1, bob: 1, footL: 2, bandage: true },
    { posture: "stand", lean: -0.15, sy: 0.92, sx: 1.05, bandage: true },
    { posture: "stand", lean: -0.15, sy: 0.9, sx: 1.06, bandage: true },
    { posture: "stand", lean: 0.1, footR: 1, bandage: true },
    { posture: "stand", lean: 0.1, footR: 0, bandage: true },
  ]);
  clip("jump", 8, false, [
    { posture: "stand", sx: 1.12, sy: 0.85 },
    { posture: "stand", sx: 0.88, sy: 1.15, bob: 1, footL: 1, footR: 1 },
  ]);
  clip("fall", 6, true, [
    { posture: "stand", sx: 0.92, sy: 1.08, footL: 1, footR: 2 },
    { posture: "stand", sx: 0.92, sy: 1.08, footL: 2, footR: 1 },
  ]);
  clip("land", 12, false, [
    { posture: "stand", sx: 1.18, sy: 0.8 },
    { posture: "stand", sx: 1.08, sy: 0.9 },
  ]);
  clip("sleep", 2, true, [
    { posture: "lie" },
    { posture: "lie", sy: 1.08 },
    { posture: "lie", sy: 1.12 },
    { posture: "lie", sy: 1.08 },
  ]);
  clip("sit", 2, true, [{ posture: "sit" }, { posture: "sit", sy: 0.96 }]);
  clip("tumble", 10, true, [
    { posture: "stand", sx: 1.1, sy: 0.9 },
    { posture: "stand", sx: 0.95, sy: 1.05 },
  ]);
  clip("dragged", 4, true, [
    { posture: "dangle" },
    { posture: "dangle", sy: 1.05, sx: 0.96 },
  ]);
  clip("eat", 6, true, [
    { posture: "sit", sy: 0.96 },
    { posture: "sit", bob: 1 },
    { posture: "sit", sy: 0.96 },
    { posture: "sit" },
  ]);
  return { frames, faceAnchor, clips };
}

// ------------------------------------------------------------------ faces

const FACE_KEY = { o: SLOT.outline, w: SLOT.white, p: SLOT.pupil, b: SLOT.blush, r: SLOT.red, q: SLOT.water };

const FACES: Record<string, string[]> = {
  normal: ["............", "............", "..pp....pp..", "..pw....pw..", "............", ".....oo.....", "............", "............"],
  blink: ["............", "............", "............", "..pp....pp..", "............", ".....oo.....", "............", "............"],
  happy: ["............", "............", "..p......p..", ".p.p....p.p.", "............", ".b...oo...b.", "......o.....", "............"],
  tired: ["............", "............", "..oo....oo..", "..pp....pp..", "............", ".....oo.....", "............", "............"],
  sad: ["............", ".o........o.", "..o......o..", "..pp....pp..", "............", ".....oo.....", "....o..o....", "............"],
  hungry: ["............", "............", "..pp....pp..", "..pw....pw..", "............", ".....oo.....", ".....oo.q...", ".......q...."],
  scared: ["............", "..ww....ww..", ".wpw...wpw..", "..ww....ww..", "............", ".....oo.....", "............", ".q.........."],
  panic: ["............", ".www...www..", ".wpw...wpw..", ".www...www..", "............", ".....oo.....", ".....oo.....", "............"],
  sleep: ["............", "............", "............", "..oo....oo..", "............", "......o.....", "............", "............"],
  hurt: ["............", "..o.o..o.o..", "...o....o...", "..o.o..o.o..", "............", ".....oo.....", "....o..o....", "............"],
  eat: ["............", "............", "............", "..oo....oo..", "............", ".....oo.....", ".....pp.....", "............"],
  eatClosed: ["............", "............", "............", "..oo....oo..", "............", ".....oo.....", "............", "............"],
};

export const FACE_NAMES = Object.keys(FACES);

export function buildFaceFrames(): PixelCanvas[] {
  return FACE_NAMES.map((name) => {
    const c = new PixelCanvas(FACE_W, FACE_H);
    c.stamp(0, 0, FACES[name], FACE_KEY);
    return c;
  });
}

// ------------------------------------------------------------------ effects

const FX_KEY = { h: SLOT.heart, z: SLOT.dream, q: SLOT.water, w: SLOT.white, o: SLOT.outline, r: SLOT.red, b: SLOT.bandage, f: SLOT.belly };

const FX: Record<string, string[]> = {
  heart: ["........", ".hh.hh..", "hhhhhhh.", "hhhhhhh.", ".hhhhh..", "..hhh...", "...h....", "........"],
  zzz: ["........", ".zzzz...", "...z....", "..z.....", ".zzzz...", ".....zz.", "......z.", ".....zz."],
  sweat: ["........", "....q...", "...qq...", "..qqqq..", "..qqwq..", "...qq...", "........", "........"],
  sparkle: ["...w....", "...w....", ".wwwww..", "...w....", "...w....", "......w.", ".....www", "......w."],
  plus: ["........", "..bbb...", "..brb...", "bbbrbbb.", "brrrrrb.", "bbbrbbb.", "..brb...", "..bbb..."],
  alert: ["...rr...", "...rr...", "...rr...", "...rr...", "...rr...", "........", "...rr...", "...rr..."],
  droplet: ["...q....", "...q....", "..qqq...", ".qqqqq..", ".qqwqq..", ".qqqqq..", "..qqq...", "........"],
  crumb: ["........", "........", "..f.....", ".fff..f.", "..f..fff", "......f.", "........", "........"],
};

export const FX_NAMES = Object.keys(FX);

export function buildEffectFrames(): PixelCanvas[] {
  return FX_NAMES.map((name) => {
    const c = new PixelCanvas(FX_SIZE, FX_SIZE);
    c.stamp(0, 0, FX[name], FX_KEY);
    return c;
  });
}
