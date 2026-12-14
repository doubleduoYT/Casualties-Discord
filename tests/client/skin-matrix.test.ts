/**
 * Priority 5 verification matrix for the three built-in looks (Default,
 * Patchwork, Frost): every one of the 16 rig parts, pivots, both facings,
 * every face, the pose-derived condition, the isolated #51 per-part
 * conditions (authored variant or procedural overlay), decorations and the
 * pack limits. Static/mock evidence only.
 */
import { describe, expect, it } from "vitest";
import { PART_IDS } from "../../src/core/experimental/limbs";
import { resolveAppearance, type Image } from "../../src/core/experimental/skins/manifest";
import { ArticulatedPoseLibrary, ARTICULATED_POSE_NAMES, FACE_ART, FACE_NAMES } from "../../src/client/render/articulatedPoses";
import { withConditionOverlays, type PartCondition } from "../../src/client/render/conditionArt";
import { articulatedFrame, type PartArt } from "../../src/client/render/limbArt";
import { presentPose, type Facing } from "../../src/client/render/limbPresentation";
import { CLIENT_SKIN_LIMITS as SKIN_LIMITS, type LoadedSkin } from "../../src/client/skins/manifest";
import { BUILT_IN_SKIN_IDS, SkinRegistry } from "../../src/client/skins/registry";
import { skinArt, skinCondition } from "../../src/client/skins/skinArt";

const reg = new SkinRegistry((id, e) => {
  throw new Error(`${id}: ${String(e)}`);
});
const poses = new ArticulatedPoseLibrary();
const rig = poses.model.rig;
const FACINGS: Facing[] = ["right", "left"];
const KINDS: PartCondition[] = ["hurt", "bleeding", "impaired"];
const LIMB_SEGMENTS = ["UpperArm", "Forearm", "Thigh", "Shin"];

const artFor = (skin: LoadedSkin | null, face: (typeof FACE_NAMES)[number], condition?: string, parts?: Record<string, PartCondition>) =>
  withConditionOverlays(skin ? skinArt(skin, face, rig, condition, parts) : FACE_ART[face], rig, parts ?? {}, skin);

function images(skin: LoadedSkin): Image[] {
  const out: Image[] = [];
  const add = (a: { right: Image; left?: Image }) => (out.push(a.right), a.left && out.push(a.left));
  for (const p of Object.values(skin.semantic.parts)) {
    if (!p) continue;
    add(p.base);
    for (const a of Object.values(p.expressions)) add(a);
    for (const a of Object.values(p.conditions)) add(a);
    for (const d of p.decorations) add(d.appearance);
  }
  return out;
}

describe("built-in skin matrix (Default / Patchwork / Frost)", () => {
  it("the rig has the 16 canonical parts and every look draws all 16 (textured or the procedural fallback)", () => {
    expect(rig.parts.map((p) => p.id).sort()).toEqual([...PART_IDS].sort());
    const coverage: Record<string, number> = {};
    for (const id of BUILT_IN_SKIN_IDS) {
      const skin = reg.get(id);
      const art = artFor(skin, "normal");
      for (const p of PART_IDS) expect(art[p], `${id}.${p}`).toBeDefined();
      coverage[id] = PART_IDS.filter((p) => art[p].texture).length;
    }
    // Default is the procedural look; Patchwork leaves the hands to the fallback; Frost authors all 16.
    expect(coverage).toEqual({ default: 0, patchwork: 14, frost: 16 });
  });

  it("every image references a decoded texture, pivots lie in [0,1], sizes are positive, and packs keep their limits", () => {
    for (const id of ["patchwork", "frost"]) {
      const skin = reg.get(id)!;
      for (const img of images(skin)) {
        expect(skin.textures.has(img.texture), `${id}: ${img.texture}`).toBe(true);
        expect(img.pivotX).toBeGreaterThanOrEqual(0);
        expect(img.pivotX).toBeLessThanOrEqual(1);
        expect(img.pivotY).toBeGreaterThanOrEqual(0);
        expect(img.pivotY).toBeLessThanOrEqual(1);
        expect(img.width).toBeGreaterThan(0);
        expect(img.height).toBeGreaterThan(0);
      }
      expect(skin.textures.size).toBeLessThanOrEqual(SKIN_LIMITS.files);
      expect(skin.pixels).toBeLessThanOrEqual(SKIN_LIMITS.totalPixels);
      for (const t of skin.textures.values()) {
        expect(t.width).toBeLessThanOrEqual(SKIN_LIMITS.maxSide);
        expect(t.height).toBeLessThanOrEqual(SKIN_LIMITS.maxSide);
      }
    }
  });

  it("every face resolves on every look and both facings frame without non-finite geometry", () => {
    for (const id of BUILT_IN_SKIN_IDS) {
      const skin = reg.get(id);
      for (const face of FACE_NAMES)
        for (const facing of FACINGS)
          for (const pose of ARTICULATED_POSE_NAMES) {
            const items = presentPose(rig, poses.get(pose, face), { facing, pxPerUnit: 100, originX: 100, originY: 200 });
            const f = articulatedFrame(items, { facing, pxPerUnit: 100, floorY: 200 }, artFor(skin, face, skinCondition(pose)));
            for (const r of f.rects) expect([r.cx, r.cy, r.w, r.h, r.rotationDeg].every(Number.isFinite), `${id} ${face} ${facing} ${pose} ${r.key}`).toBe(true);
            expect(Math.abs(f.bounds.bottom - 200)).toBeLessThan(1e-6);
          }
    }
  });

  it("left facing: authored left art is used unflipped, otherwise the right art is mirrored", () => {
    for (const id of ["patchwork", "frost"]) {
      const skin = reg.get(id)!;
      const items = presentPose(rig, poses.get("stand", "normal"), { facing: "left", pxPerUnit: 100, originX: 100, originY: 200 });
      const f = articulatedFrame(items, { facing: "left", pxPerUnit: 100, floorY: 200 }, artFor(skin, "normal"));
      for (const r of f.rects) {
        if (!r.tex) continue;
        const part = skin.semantic.parts[r.part as keyof typeof skin.semantic.parts];
        if (r.key === r.part && part?.base.left) expect(r.tex.flipX, `${id} ${r.key}`).toBe(false);
        else if (r.key === r.part) expect(r.tex.flipX, `${id} ${r.key}`).toBe(true);
      }
    }
  });

  it("authored condition variants: Patchwork has a bandaged 'hurt' image for each arm and leg segment; Frost relies on overlays", () => {
    const pw = reg.get("patchwork")!, fr = reg.get("frost")!;
    for (const side of ["left", "right"])
      for (const seg of LIMB_SEGMENTS) {
        const id = `${side}${seg}`;
        const look = pw.semantic.parts[id as keyof typeof pw.semantic.parts]!;
        expect(resolveAppearance(look, "normal", "hurt").right.texture, id).toBe(`limbs/${seg.toLowerCase()}-hurt.png`);
        expect(skinArt(pw, "normal", rig, undefined, { [id]: "hurt" })[id].texture!.id).toContain("hurt");
        const frost = fr.semantic.parts[id as keyof typeof fr.semantic.parts]!;
        expect(Object.keys(frost.conditions), id).toEqual([]);
      }
    // The variant replaces the overlay; without a variant the overlay is drawn.
    const withVariant = artFor(pw, "normal", undefined, { leftThigh: "hurt" });
    expect(withVariant.leftThigh.details.some((d) => d.name.startsWith("cond-"))).toBe(false);
    const overlay = artFor(fr, "normal", undefined, { leftThigh: "hurt" });
    expect(overlay.leftThigh.details.some((d) => d.name === "cond-bandage")).toBe(true);
  });

  it("every per-part condition overlay lies inside its rig part box, on every look", () => {
    for (const id of BUILT_IN_SKIN_IDS) {
      const skin = reg.get(id);
      for (const p of rig.parts)
        for (const kind of KINDS) {
          const art = artFor(skin, "normal", undefined, { [p.id]: kind });
          const overlays = art[p.id].details.filter((d) => d.name.startsWith("cond-"));
          const authored = skin?.semantic.parts[p.id as keyof typeof skin.semantic.parts]?.conditions[kind];
          expect(overlays.length > 0, `${id} ${p.id} ${kind}`).toBe(!authored);
          for (const d of overlays) {
            expect(Math.abs(d.x) + d.w / 2, `${id} ${p.id} ${kind} ${d.name} x`).toBeLessThanOrEqual(p.width / 2 + 1e-9);
            expect(Math.abs(d.y) + d.h / 2, `${id} ${p.id} ${kind} ${d.name} y`).toBeLessThanOrEqual(p.length / 2 + 1e-9);
          }
        }
    }
  });

  it("decorations keep their layers and stay attached on both facings", () => {
    const pw = reg.get("patchwork")!;
    for (const facing of FACINGS) {
      const items = presentPose(rig, poses.get("stand", "normal"), { facing, pxPerUnit: 100, originX: 100, originY: 200 });
      const f = articulatedFrame(items, { facing, pxPerUnit: 100, floorY: 200 }, artFor(pw, "normal"));
      const keys = f.rects.map((r) => r.key);
      const at = (k: string) => keys.indexOf(k);
      expect(at("upperTorso.deco-scarf")).toBeGreaterThan(at("upperTorso")); // layer 1: in front of its base
      expect(at("tail.deco-bow")).toBeLessThan(at("tail")); // layer -1: behind its base
    }
  });

  it("per-part art tables are cached and bounded", () => {
    const pw = reg.get("patchwork")!;
    const a = skinArt(pw, "normal", rig, undefined, { leftThigh: "hurt", rightShin: "hurt" });
    const b = skinArt(pw, "normal", rig, undefined, { rightShin: "hurt", leftThigh: "hurt" });
    expect(a).toBe(b); // key is order-independent
    for (let i = 0; i < 600; i++) skinArt(pw, FACE_NAMES[i % FACE_NAMES.length], rig, undefined, { [PART_IDS[i % 16]]: KINDS[i % 3], [PART_IDS[(i * 7) % 16]]: KINDS[(i + 1) % 3] });
    // After 600 distinct keys (the per-skin table clears at 256) lookups still resolve and rebuild.
    const again = skinArt(pw, "normal", rig, undefined, { leftThigh: "hurt", rightShin: "hurt" });
    expect(again.leftThigh.texture!.id).toBe(a.leftThigh.texture!.id);
  });
});
