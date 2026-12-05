/**
 * LIMB-001 presentation adapter (pure, isolated; NOT wired into any renderer).
 *
 * Converts the headless rig's pose buffer (src/core/experimental/limbs, PR #25:
 * Y-up, radians, body-height units, [x, y, angle] per part in rig.parts order)
 * into screen-space draw items for a future native backend. It is the only
 * place that flips Y, scales to points, mirrors for facing and orders layers;
 * the model itself has no facing (design note on issue #23).
 *
 * Conventions confirmed by PR #25 at b3bb9ea (approved side view):
 *  - neutral faces +X, +Y up, positive angles counterclockwise;
 *  - a part's [x, y] is the centre of its box; local +Y runs along `length`
 *    (box height), local X along `width` (box width);
 *  - `parentAnchor`/`childAnchor` are the joint relative to the parent/child
 *    box centre, in that part's local axes;
 *  - canonical poses (`model.pose(name)`) are grounded: the model origin is
 *    the floor point and a standing pet is exactly 1 unit tall, so
 *    `pxPerUnit` is its height in points and `originY` is the floor line.
 *    Raw `forward()` with the default root is pelvis-centred instead; pass a
 *    grounded root (or use `lowestPoint`) before placing it on a floor.
 *
 * Transform semantics (one transform per item, never two):
 *  - `cx, cy` is where the box CENTRE ends up, already including the joint
 *    offset; `rotationDeg` (clockwise, Y-down) rotates the box about that
 *    centre. A backend places a `w × h` box centred on (cx, cy) and rotates
 *    it about its own centre: the Android View default pivot, to be confirmed
 *    on device by the transform diagnostic (#27).
 *  - `pivotX/pivotY` locate the joint inside the unrotated box. They are art
 *    alignment metadata only (where a sprite's joint must be drawn). A backend
 *    must NOT rotate again about the pivot: that would apply the joint
 *    rotation twice.
 *
 * Allocation: `presentPose(rig, pose, opts, previous)` writes into the
 * previous DrawItems and allocates nothing; layer tables are built once at
 * module load. `lowestPoint` allocates nothing. `screenPointOf` returns a new
 * tuple and is meant for tests and one-off queries. No host APIs.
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

/**
 * Accepted input ranges (Codex review at 74618a2: finite inputs could still
 * overflow on projection, e.g. pxPerUnit = Number.MAX_VALUE). Within these,
 * every projected field is finite and |cx|, |cy| ≤ maxAbsOrigin +
 * maxPxPerUnit · maxAbsPoseCoord ≈ 1.4e7 points. Out-of-range input throws
 * before anything is written.
 */
export const PRESENT_LIMITS = Object.freeze({
  /** Points per body height (pet size); far above any on-screen size. */
  maxPxPerUnit: 4096,
  /** Screen origin magnitude, points. */
  maxAbsOrigin: 1e6,
  /** Pose x/y magnitude, body-height units. */
  maxAbsPoseCoord: 1e3,
  /** Pose angle magnitude, radians (the solver is expected to wrap). */
  maxAbsAngle: 1e3,
  /** Part length/width, body-height units. */
  maxPartSize: 10,
});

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

/** Finite and |v| ≤ max (NaN and ±Infinity fail). */
const inRange = (v: number, max: number): boolean => Number.isFinite(v) && Math.abs(v) <= max;

type Side = "left" | "right";
const ARM = ["UpperArm", "Forearm", "Hand"] as const;
const LEG = ["Thigh", "Shin", "Foot"] as const;
const chain = (side: Side, segs: readonly string[]): PartId[] => segs.map((s) => `${side}${s}`);

function buildOrder(facing: Facing): readonly PartId[] {
  const near: Side = facing === "right" ? "right" : "left";
  const far: Side = near === "right" ? "left" : "right";
  return Object.freeze([...chain(far, ARM), ...chain(far, LEG), "tail", "lowerTorso", "upperTorso", "head", ...chain(near, LEG), ...chain(near, ARM)]);
}

/** Built once at module load; never per call. */
const ORDER: Readonly<Record<Facing, readonly PartId[]>> = Object.freeze({ right: buildOrder("right"), left: buildOrder("left") });
const LAYER: Readonly<Record<Facing, ReadonlyMap<PartId, number>>> = Object.freeze({
  right: new Map(ORDER.right.map((id, i) => [id, i])),
  left: new Map(ORDER.left.map((id, i) => [id, i])),
});

/**
 * Paint order for the approved side view (model faces +X, Y up): far arm,
 * far leg, tail, lower torso, upper torso, head, near leg, near arm. Right =
 * forward × up = +Z (towards the viewer), so facing right puts the right
 * limbs near; mirrored (facing left) the left limbs are near. Returns a
 * cached, frozen table (no allocation).
 */
export function layerOrder(facing: Facing): readonly PartId[] {
  return ORDER[facing];
}

/** Layer index of a part for a facing; unknown ids paint last. No allocation. */
export function layerOf(id: PartId, facing: Facing): number {
  return LAYER[facing].get(id) ?? ORDER[facing].length;
}

export function isFar(id: PartId, facing: Facing): boolean {
  return id.startsWith(facing === "right" ? "left" : "right");
}

/**
 * Fills (or creates) one DrawItem per rig part, in rig.parts order.
 *
 * Allocation: with `out` from a previous call for the same rig, this call
 * allocates nothing (it writes into the existing objects; layer tables are
 * cached). Only the first call, or a larger rig, creates DrawItem objects.
 */
export function presentPose(rig: RigView, pose: Float32Array, o: PresentOptions, out: DrawItem[] = []): DrawItem[] {
  const n = rig.parts.length;
  if (pose.length !== n * POSE_STRIDE) throw new RangeError("Pose buffer does not match the rig");
  const L = PRESENT_LIMITS;
  if (!inRange(o.pxPerUnit, L.maxPxPerUnit) || o.pxPerUnit <= 0) throw new RangeError("Invalid scale");
  if (!inRange(o.originX, L.maxAbsOrigin) || !inRange(o.originY, L.maxAbsOrigin)) throw new RangeError("Invalid origin");
  if (o.facing !== "right" && o.facing !== "left") throw new RangeError("Invalid facing");
  // Validate everything before writing, so bad input never half-updates `out`.
  for (let i = 0; i < n; i++) {
    const k = i * POSE_STRIDE;
    if (!inRange(pose[k], L.maxAbsPoseCoord) || !inRange(pose[k + 1], L.maxAbsPoseCoord)) throw new RangeError("Pose position out of range");
    if (!inRange(pose[k + 2], L.maxAbsAngle)) throw new RangeError("Pose angle out of range");
    const part = rig.parts[i];
    if (!inRange(part.length, L.maxPartSize) || !inRange(part.width, L.maxPartSize)) throw new RangeError("Part size out of range");
    const a = part.joint ? part.joint.childAnchor : null;
    if (a && (!inRange(a[0], L.maxPartSize) || !inRange(a[1], L.maxPartSize))) throw new RangeError("Anchor out of range");
  }
  const s = o.pxPerUnit;
  const m = o.facing === "left" ? -1 : 1;
  if (out.length !== n) out.length = n;
  for (let i = 0; i < n; i++) {
    const part = rig.parts[i];
    const k = i * POSE_STRIDE;
    const x = pose[k];
    const y = pose[k + 1];
    const angle = pose[k + 2];
    const w = part.width * s;
    const h = part.length * s;
    const anchor = part.joint ? part.joint.childAnchor : null;
    const bx = anchor ? anchor[0] : 0;
    const by = anchor ? anchor[1] : 0;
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
    item.layer = layerOf(part.id, o.facing);
    item.far = isFar(part.id, o.facing);
    out[i] = item;
  }
  return out;
}

/**
 * A point given in a part's local frame (model units), in screen points,
 * using only the DrawItem. Allocates the returned tuple: for tests and
 * one-off queries, not for per-frame use.
 */
export function screenPointOf(item: DrawItem, localX: number, localY: number, pxPerUnit: number): [number, number] {
  return [screenX(item, localX, localY, pxPerUnit), screenY(item, localX, localY, pxPerUnit)];
}

function screenX(item: DrawItem, lx: number, ly: number, s: number): number {
  const m = item.mirror ? -1 : 1;
  const r = item.rotationDeg / RAD_TO_DEG;
  return item.cx + m * lx * s * Math.cos(r) + ly * s * Math.sin(r);
}

function screenY(item: DrawItem, lx: number, ly: number, s: number): number {
  const m = item.mirror ? -1 : 1;
  const r = item.rotationDeg / RAD_TO_DEG;
  return item.cy + m * lx * s * Math.sin(r) - ly * s * Math.cos(r);
}

/**
 * Lowest screen Y of any part box (rotated corners), to put on the floor line.
 * No allocation.
 */
export function lowestPoint(items: readonly DrawItem[], pxPerUnit: number): number {
  let max = -Infinity;
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const hw = it.w / 2 / pxPerUnit;
    const hh = it.h / 2 / pxPerUnit;
    for (let c = 0; c < 4; c++) {
      const y = screenY(it, c & 1 ? hw : -hw, c & 2 ? hh : -hh, pxPerUnit);
      if (y > max) max = y;
    }
  }
  return max;
}
