/**
 * Turns a validated skin into the per-part art table the articulated frame
 * uses (pure). Parts the skin does not cover keep the original procedural
 * placeholder (missing-part fallback). Tables are built once per
 * (skin, face) and cached on the skin object.
 */
import type { RigView } from "../render/limbPresentation";
import { FACE_ART, type FaceName } from "../render/articulatedPoses";
import type { DetailArt, PartArt } from "../render/limbArt";
import type { LoadedSkin, SkinPart } from "./manifest";

const tables = new WeakMap<LoadedSkin, Map<FaceName, Readonly<Record<string, PartArt>>>>();

/** Texture box centre and size in the part's local frame (see manifest.ts for the UV convention). */
export function textureBox(part: SkinPart, rigW: number, rigL: number): { cx: number; cy: number; w: number; h: number } {
  const w = part.size ? part.size[0] : rigW;
  const h = part.size ? part.size[1] : rigL;
  const [pu, pv] = part.pivot;
  return { cx: (0.5 - pu) * w, cy: (pv - 0.5) * h, w, h };
}

export function skinArt(skin: LoadedSkin, face: FaceName, rig: RigView): Readonly<Record<string, PartArt>> {
  let byFace = tables.get(skin);
  if (!byFace) {
    byFace = new Map();
    tables.set(skin, byFace);
  }
  const hit = byFace.get(face);
  if (hit) return hit;
  const base = FACE_ART[face];
  const out: Record<string, PartArt> = { ...base };
  for (const rp of rig.parts) {
    const sp = skin.parts[rp.id as keyof LoadedSkin["parts"]];
    if (!sp) continue; // fallback: procedural placeholder
    const variant = sp.variants[face];
    const details: DetailArt[] = [];
    // The head keeps the procedural face on top unless the skin draws its own.
    if (rp.id === "head" && sp.faceOverlay) for (const d of base.head.details) details.push(d);
    for (const d of sp.decorations)
      details.push({ name: `deco-${d.key}`, x: d.x, y: d.y, w: d.w, h: d.h, color: 0x00000000, texture: d.texture, order: d.order });
    out[rp.id] = Object.freeze({
      color: base[rp.id]?.color ?? 0xffc98b52,
      details: Object.freeze(details),
      texture: variant ?? sp.texture,
      // An authored left texture only matches the base, not a face variant.
      textureLeft: variant ? undefined : sp.left,
      box: textureBox(sp, rp.width, rp.length),
    });
  }
  const frozen = Object.freeze(out);
  byFace.set(face, frozen);
  return frozen;
}
