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
import type { ArticulatedFrame, ArtRect } from "../client/render/limbArt";
import type { PartRasterCache } from "../client/render/partRaster";
import { PROP } from "./renderer";
import type { MountNode } from "./sunbird-api";

/**
 * - "unverified": refuse any rotated part (only unrotated poses build).
 * - "centre-cw-degrees": native `rotation` under the #27/#42 hypothesis (opt-in).
 * - "raster": rotated parts become pre-rotated part images (software rotation;
 *   only image + translate, both seen on device). Unrotated parts stay views.
 */
export type NativeRotation = "unverified" | "centre-cw-degrees" | "raster";

export interface ArticulatedTreeOptions {
  idPrefix: string;
  rotation: NativeRotation;
  /** Required for "raster". */
  raster?: PartRasterCache;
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
  if (o.rotation === "raster") {
    if (!o.raster) throw new RangeError("raster rotation needs a PartRasterCache");
    // Parts are contiguous in paint order (base, then its details).
    for (let i = 0; i < frame.rects.length; ) {
      let j = i + 1;
      while (j < frame.rects.length && frame.rects[j].part === frame.rects[i].part) j++;
      const group: ArtRect[] = frame.rects.slice(i, j);
      if (Math.abs(group[0].rotationDeg) > ROT_EPS || group.some((r) => r.tex)) {
        const img = o.raster.get(group[0].part, group);
        children.push({
          kind: "image",
          props: {
            [PROP.uri]: img.uri,
            [PROP.absolute]: true,
            [PROP.gravity]: "top|start",
            [PROP.translateX]: round(img.left - b.left),
            [PROP.translateY]: round(img.top - b.top),
            [PROP.width]: round(img.w),
            [PROP.height]: round(img.h),
            [PROP.pixelate]: true,
          },
        });
      } else for (const r of group) children.push(rectView(r, b, false));
      i = j;
    }
    return container(frame, o, children);
  }
  if (frame.rects.some((r) => r.tex)) {
    // Skin textures are always drawn as software part images: native image
    // rotation and mirroring are unverified (#27 rows R/M cover views only).
    if (!o.raster) throw new RangeError("textured parts need a PartRasterCache");
    return articulatedTree(frame, { ...o, rotation: "raster" });
  }
  for (const r of frame.rects) {
    const rotated = Math.abs(r.rotationDeg) > ROT_EPS;
    if (rotated && o.rotation !== "centre-cw-degrees") throw new UnverifiedRotationError(r.key);
    children.push(rectView(r, b, rotated));
  }
  return container(frame, o, children);
}

function rectView(r: ArtRect, b: ArticulatedFrame["bounds"], rotated: boolean): MountNode {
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
  return { kind: "view", props };
}

function container(frame: ArticulatedFrame, o: ArticulatedTreeOptions, children: MountNode[]): MountNode {
  const { bounds: b } = frame;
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
