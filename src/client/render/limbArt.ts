/**
 * LIMB-RENDER-002 procedural placeholder art for the 16-part rig (pure,
 * isolated prototype; NOT wired into any renderer, no setting).
 *
 * Original work for this project: plain coloured rectangles defined here in
 * code. No images, no Casualties: Unknown or DeskSaw assets or measurements.
 *
 * Turns the adapter's DrawItems (limbPresentation.ts, merged in #26) into a
 * FLAT, paint-ordered list of rectangles: one base rectangle per body part,
 * plus a few detail rectangles. Every rectangle carries its own screen
 * transform (centre, size, clockwise degrees about its centre), so a backend
 * needs neither nested-transform composition nor native mirroring:
 *  - details are placed with the part's full transform (mirror included) and
 *    share its rotation; all shapes are symmetric rectangles, so facing left
 *    needs no `scaleX: -1`;
 *  - paint order is list order: layerOrder(facing), each part followed by its
 *    details (no sibling zIndex).
 * Native rotation is still needed for any non-zero rotation; that gate lives
 * in the Phoenix tree builder (src/phoenix/articulatedTree.ts).
 */
import type { PoseName } from "../../core/experimental/limbs";
import { layerOrder, screenPointOf, type DrawItem, type Facing, type PartId } from "./limbPresentation";

/** ARGB colours (original palette). */
export const LIMB_PALETTE = Object.freeze({
  body: 0xffd9a066,
  limb: 0xffc98b52,
  light: 0xfff3d9b1,
  dark: 0xff3b2a1e,
  joint: 0xffb07840,
});

/** Far-side parts are darkened by this factor (RGB only). */
export const FAR_SHADE = 0.78;

/**
 * A decoded skin texture. `id` must be unique per image content (it keys the
 * part-image cache). `argb` is row-major ARGB (alpha in the top byte).
 */
export interface TextureRef {
  id: string;
  width: number;
  height: number;
  argb: Uint32Array;
}

/** Texture on one rectangle; `flipX` draws it mirrored (facing left without authored left art). */
export interface RectTexture {
  ref: TextureRef;
  flipX: boolean;
  /** RGB multiplier (the far-side tint); 1 = unchanged. */
  shade?: number;
}

export interface DetailArt {
  /** Suffix of the rectangle key: `${partId}.${name}`. */
  name: string;
  /** Centre in the part's local frame (model units; +X forward, +Y along length). */
  x: number;
  y: number;
  w: number;
  h: number;
  color: number;
  /** Optional skin texture (decorations); drawn instead of `color`. */
  texture?: TextureRef;
  /** Draw order relative to the base: negative = behind it, else in front (default). */
  order?: number;
  /** Separately authored left-facing art for a textured detail: its own texture and box, used unflipped. */
  left?: { texture: TextureRef; x: number; y: number; w: number; h: number };
}

export interface PartArt {
  color: number;
  details: readonly DetailArt[];
  /** Optional skin texture for the base, authored facing right (+X forward). */
  texture?: TextureRef;
  /** Optional separately authored left-facing texture (used unflipped). */
  textureLeft?: TextureRef;
  /** Texture box in the part's local frame (model units): centre and size. Defaults to the part box. */
  box?: { cx: number; cy: number; w: number; h: number };
  /** Box of `textureLeft` (its own size and pivot); defaults to `box`. */
  boxLeft?: { cx: number; cy: number; w: number; h: number };
}

const d = (name: string, x: number, y: number, w: number, h: number, color: number): DetailArt => Object.freeze({ name, x, y, w, h, color });
const P = LIMB_PALETTE;

/**
 * Art keyed by semantic part id. Details stay inside (or at the joint end
 * of) their part box; the elbow and knee caps sit on the joint pivot and
 * hide the corner notch a rotated joint leaves.
 */
export const PLACEHOLDER_LIMB_ART: Readonly<Record<string, PartArt>> = Object.freeze({
  lowerTorso: { color: P.body, details: [] },
  upperTorso: { color: P.body, details: [d("chest", 0.06, 0, 0.06, 0.12, P.light)] },
  head: { color: P.body, details: [d("ear", -0.04, 0.06, 0.04, 0.05, P.joint), d("eye", 0.035, 0.025, 0.025, 0.025, P.dark), d("nose", 0.07, -0.01, 0.02, 0.02, P.dark)] },
  tail: { color: P.body, details: [d("tip", -0.09, 0, 0.04, 0.045, P.light)] },
  leftUpperArm: { color: P.limb, details: [] },
  rightUpperArm: { color: P.limb, details: [] },
  leftForearm: { color: P.limb, details: [d("elbow", 0, 0.06, 0.05, 0.05, P.joint)] },
  rightForearm: { color: P.limb, details: [d("elbow", 0, 0.06, 0.05, 0.05, P.joint)] },
  leftHand: { color: P.light, details: [] },
  rightHand: { color: P.light, details: [] },
  leftThigh: { color: P.limb, details: [] },
  rightThigh: { color: P.limb, details: [] },
  leftShin: { color: P.limb, details: [d("knee", 0, 0.095, 0.06, 0.06, P.joint)] },
  rightShin: { color: P.limb, details: [d("knee", 0, 0.095, 0.06, 0.06, P.joint)] },
  leftFoot: { color: P.limb, details: [d("toe", 0.035, 0, 0.035, 0.05, P.dark)] },
  rightFoot: { color: P.limb, details: [d("toe", 0.035, 0, 0.035, 0.05, P.dark)] },
});

const FALLBACK_ART: PartArt = Object.freeze({ color: P.limb, details: [] });

/** One flat rectangle in paint order, screen points. */
export interface ArtRect {
  /** `partId` for a base rectangle, `partId.detail` for a detail. */
  key: string;
  part: PartId;
  cx: number;
  cy: number;
  w: number;
  h: number;
  /** Clockwise degrees about the rectangle's own centre. */
  rotationDeg: number;
  color: number;
  /** Textured rectangles are always drawn as software-rotated part images. */
  tex?: RectTexture;
}

export interface Bounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface ArticulatedFrame {
  rects: ArtRect[];
  /** Union of every rectangle's rotated corners, after floor alignment. */
  bounds: Bounds;
}

export function shade(argb: number, k: number): number {
  const a = Math.floor(argb / 0x1000000) % 0x100;
  const r = Math.round(((argb >>> 16) & 0xff) * k);
  const g = Math.round(((argb >>> 8) & 0xff) * k);
  const b = Math.round((argb & 0xff) * k);
  return a * 0x1000000 + r * 0x10000 + g * 0x100 + b; // stays a positive number above i32 like the renderer's colours
}

/**
 * How a frame meets the floor line `floorY`:
 *  - "align": shift so the art union's bottom sits exactly on it. For named
 *    static poses only (stand/rest/sleep are grounded by definition).
 *  - "lift-only": keep the pose's own ground reference (e.g. a LIMB-002
 *    solver snapshot, where presentPose's originY is already the solver
 *    floor) and only lift the art if a detail would poke below the floor.
 *    An airborne pose stays airborne (Codex review of #29 at d44edb1).
 */
export type GroundPolicy = "align" | "lift-only";

/**
 * Builds the flat rectangle list for one discrete pose. `items` come from
 * presentPose with the same `pxPerUnit` and `facing`. Without `floorY` the
 * geometry is left as presented. Allocates (one call per discrete pose
 * change, never per frame).
 */
export function articulatedFrame(
  items: readonly DrawItem[],
  o: { facing: Facing; pxPerUnit: number; floorY?: number; ground?: GroundPolicy },
  art: Readonly<Record<string, PartArt>> = PLACEHOLDER_LIMB_ART,
): ArticulatedFrame {
  const s = o.pxPerUnit;
  const byId = new Map(items.map((it) => [it.id, it]));
  const order: PartId[] = layerOrder(o.facing).filter((id) => byId.has(id));
  for (const it of items) if (!order.includes(it.id)) order.push(it.id); // unknown ids paint last
  const rects: ArtRect[] = [];
  for (const id of order) {
    const it = byId.get(id)!;
    const a = art[id] ?? FALLBACK_ART;
    const k = it.far ? FAR_SHADE : 1;
    const detail = (det: DetailArt) => {
      const g = it.mirror && det.left ? det.left : det;
      const [cx, cy] = screenPointOf(it, g.x, g.y, s);
      const r: ArtRect = { key: `${id}.${det.name}`, part: id, cx, cy, w: g.w * s, h: g.h * s, rotationDeg: it.rotationDeg, color: shade(det.color, k) };
      if (it.mirror && det.left) r.tex = { ref: det.left.texture, flipX: false, shade: k };
      else if (det.texture) r.tex = { ref: det.texture, flipX: it.mirror, shade: k };
      rects.push(r);
    };
    for (const det of a.details) if ((det.order ?? 0) < 0) detail(det);
    if (a.texture) {
      const left = it.mirror && a.textureLeft !== undefined;
      const box = (left ? a.boxLeft ?? a.box : a.box) ?? { cx: 0, cy: 0, w: it.w / s, h: it.h / s };
      const [cx, cy] = screenPointOf(it, box.cx, box.cy, s);
      rects.push({ key: id, part: id, cx, cy, w: box.w * s, h: box.h * s, rotationDeg: it.rotationDeg, color: shade(a.color, k), tex: { ref: left ? a.textureLeft! : a.texture, flipX: it.mirror && !left, shade: k } });
    } else rects.push({ key: id, part: id, cx: it.cx, cy: it.cy, w: it.w, h: it.h, rotationDeg: it.rotationDeg, color: shade(a.color, k) });
    for (const det of a.details) if ((det.order ?? 0) >= 0) detail(det);
  }
  const bounds = unionBounds(rects);
  if (o.floorY !== undefined) {
    const lift = o.floorY - bounds.bottom; // negative = move up
    const dy = (o.ground ?? "align") === "align" ? lift : Math.min(0, lift);
    for (const r of rects) r.cy += dy;
    bounds.top += dy;
    bounds.bottom += dy;
  }
  return { rects, bounds };
}

/** Union of rotated rectangle corners (clockwise degrees about each centre). */
export function unionBounds(rects: readonly ArtRect[]): Bounds {
  const b: Bounds = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
  for (const r of rects) {
    const t = (r.rotationDeg * Math.PI) / 180;
    const ex = Math.abs((r.w / 2) * Math.cos(t)) + Math.abs((r.h / 2) * Math.sin(t));
    const ey = Math.abs((r.w / 2) * Math.sin(t)) + Math.abs((r.h / 2) * Math.cos(t));
    b.left = Math.min(b.left, r.cx - ex);
    b.right = Math.max(b.right, r.cx + ex);
    b.top = Math.min(b.top, r.cy - ey);
    b.bottom = Math.max(b.bottom, r.cy + ey);
  }
  return b;
}

/**
 * Named discrete poses the prototype draws. One picture per pose; changing
 * pose is a single remount (never per frame). Mapping from the existing
 * presentation state, for a later, separately reviewed integration.
 */
export const ARTICULATED_POSES: readonly PoseName[] = Object.freeze(["stand", "rest", "sleep"]);

export function poseNameFor(p: { sleeping: boolean; incapacitated: boolean; idleClip: "idle" | "tired" | "sit" }): PoseName {
  if (p.sleeping || p.incapacitated) return "sleep";
  if (p.idleClip === "sit" || p.idleClip === "tired") return "rest";
  return "stand";
}
