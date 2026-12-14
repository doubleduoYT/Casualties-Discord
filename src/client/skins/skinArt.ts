/**
 * Turns a loaded skin into the per-part art table the articulated frame uses
 * (pure). Appearance lookup is the core's `resolveAppearance` (condition,
 * then expression, then base); the client passes its face name as the
 * expression id and a pose-derived condition id (`skinCondition`).
 *
 * Parts the skin does not cover keep the original procedural placeholder
 * (missing-part fallback). Tables are built once per (skin, face, condition)
 * and cached on the skin object.
 *
 * Face rule (no schema field needed): if the skin's head has ANY expression
 * art, the skin draws the face itself; otherwise the procedural face is drawn
 * on top of the textured head.
 */
import { resolveAppearance, type Appearance, type Image } from "../../core/experimental/skins/manifest";
import { FACE_ART, type FaceName } from "../render/articulatedPoses";
import type { DetailArt, PartArt } from "../render/limbArt";
import type { RigView } from "../render/limbPresentation";
import type { LoadedSkin, SkinTexture } from "./manifest";

const tables = new WeakMap<LoadedSkin, Map<string, Readonly<Record<string, PartArt>>>>();

export type SkinBox = { cx: number; cy: number; w: number; h: number };

/**
 * Centre of an image in the part's local frame (model units, +X forward,
 * +Y up) when its UV pivot sits on `attach`. A right-authored image keeps
 * this box when facing left (the frame mirrors it); an authored LEFT image is
 * measured in its own UV space, already facing left, so its pivot offset is
 * not mirrored: in the mirrored local frame the sign of X flips. This matches
 * the core `mapTexture` projection.
 */
export function imageBox(img: Image, authoredLeft = false, attachX = 0, attachY = 0): SkinBox {
  const ox = (0.5 - img.pivotX) * img.width;
  return { cx: attachX + (authoredLeft ? -ox : ox), cy: attachY + (img.pivotY - 0.5) * img.height, w: img.width, h: img.height };
}

/** Condition id the client asks a skin for, derived from the presented pose. */
export function skinCondition(pose: string): string | undefined {
  return pose === "incapacitated" ? "incapacitated" : undefined;
}

/**
 * `condition` applies to every part; `partConditions` (e.g. from the
 * isolated #51 body-condition presenter) overrides it per part.
 */
export function skinArt(skin: LoadedSkin, face: FaceName, rig: RigView, condition?: string, partConditions?: Readonly<Partial<Record<string, string>>>): Readonly<Record<string, PartArt>> {
  let byKey = tables.get(skin);
  if (!byKey) {
    byKey = new Map();
    tables.set(skin, byKey);
  }
  const per = partConditions ? Object.entries(partConditions).filter(([, v]) => v).sort(([a], [b]) => (a < b ? -1 : 1)) : [];
  const cacheKey = `${face}|${condition ?? ""}|${per.map(([k, v]) => `${k}=${v}`).join(",")}`;
  // Per-part conditions are few at a time; keep the per-skin table bounded anyway.
  if (byKey.size >= 256) byKey.clear();
  const hit = byKey.get(cacheKey);
  if (hit) return hit;
  const tex = (path: string): SkinTexture => skin.textures.get(path)!;
  const base = FACE_ART[face];
  const out: Record<string, PartArt> = { ...base };
  for (const rp of rig.parts) {
    const sp = skin.semantic.parts[rp.id as keyof typeof skin.semantic.parts];
    if (!sp) continue; // fallback: procedural placeholder
    const look: Appearance = resolveAppearance(sp, face, partConditions?.[rp.id] ?? condition);
    const details: DetailArt[] = [];
    if (rp.id === "head" && Object.keys(sp.expressions).length === 0) for (const d of base.head.details) details.push(d);
    for (const d of sp.decorations) {
      const r = imageBox(d.appearance.right, false, d.x, d.y);
      const l = d.appearance.left ? imageBox(d.appearance.left, true, d.x, d.y) : undefined;
      details.push({
        name: `deco-${d.id}`, x: r.cx, y: r.cy, w: r.w, h: r.h, color: 0x00000000,
        texture: tex(d.appearance.right.texture),
        // Core layers are sorted; negative draws behind the part, zero and up in front.
        order: d.layer,
        left: l && { texture: tex(d.appearance.left!.texture), x: l.cx, y: l.cy, w: l.w, h: l.h },
      });
    }
    out[rp.id] = Object.freeze({
      color: base[rp.id]?.color ?? 0xffc98b52,
      details: Object.freeze(details),
      texture: tex(look.right.texture),
      box: imageBox(look.right),
      textureLeft: look.left && tex(look.left.texture),
      boxLeft: look.left && imageBox(look.left, true),
    });
  }
  const frozen = Object.freeze(out);
  byKey.set(cacheKey, frozen);
  return frozen;
}
