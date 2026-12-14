/**
 * Per-part condition overlays (original procedural art) for parts whose skin
 * has no authored condition variant, or for the default look.
 *
 * Presentation only. The input is the ISOLATED #51 body-condition presenter
 * (synthetic samples, no gameplay authority): this never reads or writes
 * survival state, injuries or saves, and the plugin does not call it yet.
 */
import type { LoadedSkin } from "../skins/manifest";
import type { DetailArt, PartArt } from "./limbArt";
import type { RigView } from "./limbPresentation";

export type PartCondition = "hurt" | "bleeding" | "impaired";

const BANDAGE = 0xfff3eee2;
const STITCH = 0xffb9a98e;
const BLOOD = 0xffb3262e;
const SLING = 0xff5b6470;

function overlay(kind: PartCondition, w: number, l: number): DetailArt[] {
  const d = (name: string, x: number, y: number, dw: number, dh: number, color: number): DetailArt => Object.freeze({ name: `cond-${name}`, x, y, w: dw, h: dh, color });
  switch (kind) {
    case "hurt":
      return [d("bandage", 0, 0, w, l * 0.22, BANDAGE), d("stitch", 0, 0, w * 0.5, l * 0.04, STITCH)];
    case "bleeding":
      return [d("bandage", 0, l * 0.05, w, l * 0.2, BANDAGE), d("stain", w * 0.12, l * 0.05, w * 0.4, l * 0.12, BLOOD)];
    case "impaired":
      return [d("sling", 0, -l * 0.1, w, l * 0.3, SLING)];
  }
}

const cache = new WeakMap<Readonly<Record<string, PartArt>>, Map<string, Readonly<Record<string, PartArt>>>>();

/**
 * Adds overlays to parts with a condition the skin does not draw itself.
 * Every overlay lies inside the RIG part's own box (width × length about the
 * part centre). A skin texture box can be smaller than the rig box, so an
 * overlay may show past such a texture's edge; it never leaves the rig box.
 */
export function withConditionOverlays(
  art: Readonly<Record<string, PartArt>>,
  rig: RigView,
  parts: Readonly<Partial<Record<string, PartCondition>>>,
  skin: LoadedSkin | null,
): Readonly<Record<string, PartArt>> {
  const entries = Object.entries(parts).filter(([, v]) => v) as [string, PartCondition][];
  if (entries.length === 0) return art;
  entries.sort(([a], [b]) => (a < b ? -1 : 1));
  const key = entries.map(([k, v]) => `${k}=${v}`).join(",");
  let byKey = cache.get(art);
  if (!byKey) cache.set(art, (byKey = new Map()));
  const hit = byKey.get(key);
  if (hit) return hit;
  const out: Record<string, PartArt> = { ...art };
  for (const [id, kind] of entries) {
    const authored = skin?.semantic.parts[id as keyof typeof skin.semantic.parts]?.conditions[kind];
    const rp = rig.parts.find((p) => p.id === id);
    if (authored || !rp || !art[id]) continue;
    const a = art[id];
    out[id] = Object.freeze({ ...a, details: Object.freeze([...a.details, ...overlay(kind, rp.width, rp.length)]) });
  }
  const frozen = Object.freeze(out);
  if (byKey.size >= 128) byKey.clear();
  byKey.set(key, frozen);
  return frozen;
}
