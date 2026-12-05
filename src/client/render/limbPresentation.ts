/**
 * LIMB-001 presentation adapter (pure, isolated; NOT wired into any renderer).
 *
 * Converts the headless rig's pose buffer (src/core/experimental/limbs, PR #25:
 * Y-up, radians, body-height units, [x, y, angle] per part in rig.parts order)
 * into screen-space draw items for a future native backend. It is the only
 * place that flips Y, scales to points, mirrors for facing and orders layers;
 * the model itself has no facing (design note on issue #23).
 *
 * Conventions assumed from PR #25 (to be confirmed there):
 *  - a part's [x, y] is the centre of its box; local +Y runs along `length`
 *    (box height), local X along `width` (box width);
 *  - `joint.childAnchor` is the joint point in the part's own frame.
 * Screen: Y down, rotation in degrees clockwise about the box centre (the
 * Android View default pivot; device-unverified for mounted Sunbird views).
 *
 * No host APIs, no allocation per call when a previous result is passed in.
 */

/**
 * Structural view of the rig (PR #25 `Rig`), so the client does not import the
 * experimental core module; tests check the real rig satisfies it.
 */
export type PartId = string;
export interface RigView {
  readonly parts: readonly {
    readonly id: PartId;
    readonly length: number;
    readonly width: number;
    readonly joint: { readonly parent: PartId; readonly parentAnchor: readonly [number, number]; readonly childAnchor: readonly [number, number] } | null;
  }[];
}
/** Floats per part in the pose buffer: x, y, angle (PR #25 POSE_STRIDE). */
export const POSE_STRIDE = 3;

export type Facing = "right" | "left";

export interface PresentOptions {
  facing: Facing;
  /** Points per body-height unit (e.g. the pet size setting). */
  pxPerUnit: number;
  /** Screen position of the model origin, in points. */
  originX: number;
  originY: number;
}

export interface DrawItem {
  id: PartId;
  /** Box centre, screen points. */
  cx: number;
  cy: number;
  /** Box size, screen points. */
  w: number;
  h: number;
  /** Clockwise degrees about the box centre. */
  rotationDeg: number;
  /** Draw the part's art mirrored horizontally (facing left). */
  mirror: boolean;
  /** Joint pivot inside the box, from its top-left, before rotation (art alignment). */
  pivotX: number;
  pivotY: number;
  /** Paint order: lower first. */
  layer: number;
  /** On the side away from the viewer (gets the far tint). */
  far: boolean;
}

const RAD_TO_DEG = 180 / Math.PI;

type Side = "left" | "right";
const ARM = ["UpperArm", "Forearm", "Hand"] as const;
const LEG = ["Thigh", "Shin", "Foot"] as const;
const chain = (side: Side, segs: readonly string[]): PartId[] => segs.map((s) => `${side}${s}`);

/**
 * Paint order for a side view: far arm, far leg, tail, torso, head, near leg,
 * near arm. With the model facing +x and +y up, the right side faces the
 * viewer (right = forward × up = +z), so facing right puts right limbs near.
 */
export function layerOrder(facing: Facing): readonly PartId[] {
  const near: Side = facing === "right" ? "right" : "left";
  const far: Side = near === "right" ? "left" : "right";
  return [
    ...chain(far, ARM),
    ...chain(far, LEG),
    "tail",
    "lowerTorso",
    "upperTorso",
    "head",
    ...chain(near, LEG),
    ...chain(near, ARM),
  ];
}

export function isFar(id: PartId, facing: Facing): boolean {
  const far = facing === "right" ? "left" : "right";
  return id.startsWith(far);
}

/**
 * Fills (or creates) one DrawItem per rig part, in rig.parts order.
 * Pass the previous result as `out` to reuse its objects.
 */
export function presentPose(rig: RigView, pose: Float32Array, o: PresentOptions, out: DrawItem[] = []): DrawItem[] {
  const n = rig.parts.length;
  if (pose.length !== n * POSE_STRIDE) throw new RangeError("Pose buffer does not match the rig");
  if (!Number.isFinite(o.pxPerUnit) || o.pxPerUnit <= 0) throw new RangeError("Invalid scale");
  const s = o.pxPerUnit;
  const m = o.facing === "left" ? -1 : 1;
  const order = layerOrder(o.facing);
  out.length = n;
  for (let i = 0; i < n; i++) {
    const part = rig.parts[i];
    const k = i * POSE_STRIDE;
    const x = pose[k];
    const y = pose[k + 1];
    const angle = pose[k + 2];
    const w = part.width * s;
    const h = part.length * s;
    const [bx, by] = part.joint ? part.joint.childAnchor : [0, 0];
    const item = out[i] ?? ({} as DrawItem);
    item.id = part.id;
    item.cx = o.originX + m * x * s;
    item.cy = o.originY - y * s;
    item.w = w;
    item.h = h;
    // Model CCW (Y-up) → screen clockwise (Y-down) is a sign flip; mirroring flips it again.
    item.rotationDeg = -m * angle * RAD_TO_DEG;
    item.mirror = m === -1;
    item.pivotX = w / 2 + m * bx * s;
    item.pivotY = h / 2 - by * s;
    const layer = order.indexOf(part.id);
    item.layer = layer < 0 ? order.length : layer;
    item.far = isFar(part.id, o.facing);
    out[i] = item;
  }
  return out;
}

/** A point given in a part's local frame (model units), in screen points, using only the DrawItem. */
export function screenPointOf(item: DrawItem, localX: number, localY: number, pxPerUnit: number): [number, number] {
  const m = item.mirror ? -1 : 1;
  const u = m * localX * pxPerUnit;
  const v = -localY * pxPerUnit;
  const r = item.rotationDeg / RAD_TO_DEG;
  const c = Math.cos(r);
  const sn = Math.sin(r);
  return [item.cx + u * c - v * sn, item.cy + u * sn + v * c];
}

/** Lowest screen Y of any part box (rotated corners): place this on the floor line. */
export function lowestPoint(items: readonly DrawItem[], pxPerUnit: number): number {
  let max = -Infinity;
  for (const it of items) {
    const hw = it.w / 2 / pxPerUnit;
    const hh = it.h / 2 / pxPerUnit;
    for (const [lx, ly] of [[-hw, -hh], [hw, -hh], [-hw, hh], [hw, hh]] as const) {
      const [, sy] = screenPointOf(it, lx, ly, pxPerUnit);
      if (sy > max) max = sy;
    }
  }
  return max;
}
