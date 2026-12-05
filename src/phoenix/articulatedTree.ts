/**
 * LIMB-RENDER-002 Sunbird tree for the articulated placeholder (pure,
 * isolated prototype; NOT used by the plugin, no setting, no mount here).
 *
 * One container plus one FLAT sibling view per rectangle from
 * `articulatedFrame` (≈28 nodes for the full rig). Only prop names already in
 * the verified PROP table are used. Device-dependent rules:
 *  - paint order is tree order; no zIndex among siblings;
 *  - no `scaleX` mirroring (facing is baked into the geometry);
 *  - `rotation` is emitted only when the caller passes
 *    `rotation: "centre-cw-degrees"`, which is allowed only after the #27
 *    transform diagnostic row R confirms degrees, clockwise, centre pivot on
 *    device. With "unverified" (the only honest value today) a frame with
 *    any rotated rectangle is refused, so only unrotated poses (stand) build.
 * A frame is mounted once per discrete pose change through DiscreteMount;
 * never per frame or per physics step.
 */
import type { ArticulatedFrame } from "../client/render/limbArt";
import { PROP } from "./renderer";
import type { MountNode } from "./sunbird-api";

export type NativeRotation = "unverified" | "centre-cw-degrees";

export interface ArticulatedTreeOptions {
  idPrefix: string;
  rotation: NativeRotation;
}

/** Rotations below this (degrees) are treated as none. */
const ROT_EPS = 1e-3;

export class UnverifiedRotationError extends RangeError {
  constructor(key: string) {
    super(`Rectangle ${key} needs native rotation, which is not verified on device`);
    this.name = "UnverifiedRotationError";
  }
}

const round = (v: number) => Math.round(v * 100) / 100;

export function articulatedTree(frame: ArticulatedFrame, o: ArticulatedTreeOptions): MountNode {
  const { bounds: b } = frame;
  const children: MountNode[] = [];
  for (const r of frame.rects) {
    const rotated = Math.abs(r.rotationDeg) > ROT_EPS;
    if (rotated && o.rotation !== "centre-cw-degrees") throw new UnverifiedRotationError(r.key);
    const props: Record<string, unknown> = {
      [PROP.absolute]: true,
      [PROP.gravity]: "top|start",
      [PROP.translateX]: round(r.cx - r.w / 2 - b.left),
      [PROP.translateY]: round(r.cy - r.h / 2 - b.top),
      [PROP.width]: round(r.w),
      [PROP.height]: round(r.h),
      [PROP.background]: r.color,
    };
    if (rotated) props[PROP.rotation] = round(r.rotationDeg);
    children.push({ kind: "view", props });
  }
  return {
    kind: "view",
    props: {
      [PROP.absolute]: true,
      [PROP.gravity]: "top|start",
      [PROP.translateX]: round(b.left),
      [PROP.translateY]: round(b.top),
      [PROP.width]: round(b.right - b.left),
      [PROP.height]: round(b.bottom - b.top),
      [PROP.pointerEvents]: "none",
      [PROP.accessibilityId]: `${o.idPrefix}limbs`,
      [PROP.accessibilityHidden]: true,
    },
    children,
  };
}
