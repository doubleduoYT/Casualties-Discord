/**
 * #57 review: the rendered character (every mounted node, including
 * software-rotated textures and decorations) and its tap box stay inside the
 * size × size box, for every built-in skin, size, state, reaction and facing;
 * oversized skin artwork fails closed to the default look.
 * Fake host / pure only: this is not device evidence.
 */
import { describe, expect, it } from "vitest";
import { MockSimulation } from "../../src/client/dev-mocks/mockSimulation";
import { present } from "../../src/client/presentation/mapper";
import type { ArticulatedReaction } from "../../src/client/render/articulatedPoses";
import { loadSkinPack } from "../../src/client/skins/manifest";
import { patchworkPack } from "../../src/client/skins/examplePack";
import { BUILT_IN_SKIN_IDS, SkinRegistry } from "../../src/client/skins/registry";
import { artFits, ArticulatedPicture, ASSUMED_MIN_WIDTH } from "../../src/phoenix/articulatedPet";
import type { MountNode } from "../../src/phoenix/renderer";

const presentation = () => present(new MockSimulation().snapshot());
type P = ReturnType<typeof presentation>;

function states(): [string, P][] {
  const b = presentation();
  const out: [string, P][] = [];
  for (const expression of ["normal", "happy", "tired", "sad", "hungry", "hurt"]) out.push([expression, { ...b, expression, sleeping: false, incapacitated: false, dead: false, idleClip: "idle" } as P]);
  out.push(["sit", { ...b, idleClip: "sit" } as P], ["tired", { ...b, idleClip: "tired" } as P], ["sleep", { ...b, sleeping: true } as P], ["incap", { ...b, incapacitated: true } as P], ["dead", { ...b, dead: true } as P]);
  return out;
}
const REACTIONS: ArticulatedReaction[] = [null, "eat", "drink", "pet", "recover", "walk"];

/** Union of every mounted node in the container's coordinate space (images are unrotated in raster mode). */
function nodeUnion(content: { children: MountNode[] }) {
  const limbs = content.children[0];
  const ox = Number(limbs.props.translateX), oy = Number(limbs.props.translateY);
  let l = Infinity, t = Infinity, r = -Infinity, b = -Infinity;
  for (const n of limbs.children ?? []) {
    expect(n.props.rotation).toBeUndefined();
    const x = ox + Number(n.props.translateX), y = oy + Number(n.props.translateY);
    l = Math.min(l, x);
    t = Math.min(t, y);
    r = Math.max(r, x + Number(n.props.width));
    b = Math.max(b, y + Number(n.props.height));
  }
  return { l, t, r, b };
}

describe("articulated art stays inside the pet box (fake host)", () => {
  it("every built-in skin × size × state × reaction × facing: all mounted nodes inside size × size (raster pixel rounding ≤ 1 pt)", () => {
    const reg = new SkinRegistry((id, e) => {
      throw new Error(`${id}: ${e.join()}`);
    });
    let checked = 0;
    for (const id of BUILT_IN_SKIN_IDS) {
      const rejected: string[] = [];
      const pic = new ArticulatedPicture({ idPrefix: "t.", skin: () => reg.get(id), onSkinRejected: (s, w) => rejected.push(`${s}@${w}`) });
      for (const size of [24, 72, 160])
        for (const facing of ["right", "left"] as const) {
          (pic as unknown as { facing: string }).facing = facing;
          for (const [name, p] of states())
            for (const reaction of REACTIONS) {
              const c = pic.render({ cfg: { size, opacity: 1, edgeOffset: 0, x: 0, visible: true, palette: "slate", placement: "bottom" }, presentation: p, reaction });
              expect([c.width, c.height]).toEqual([size, size]); // the tap box is the container
              const u = nodeUnion(c);
              const where = `${id} ${size} ${facing} ${name} ${reaction}`;
              expect(u.l, where).toBeGreaterThanOrEqual(-1);
              expect(u.t, where).toBeGreaterThanOrEqual(-1);
              expect(u.r, where).toBeLessThanOrEqual(size + 1);
              expect(u.b, where).toBeLessThanOrEqual(size + 1);
              checked++;
            }
        }
      expect(rejected).toEqual([]);
      expect(pic.stats.shrunk).toBe(0); // built-in art fits as authored; the shrink guard never runs
    }
    expect(checked).toBe(3 * 3 * 2 * 11 * 6);
  }, 60_000);

  it("a skin whose artwork overhangs the box in any pose is rejected once and the default look is drawn (fail closed)", () => {
    const pack = patchworkPack();
    const m = JSON.parse(pack.manifest);
    m.parts.tail.decorations[0].x = 0.9; // a decoration far outside the body
    const r = loadSkinPack("wide", JSON.stringify(m), pack.files);
    if (!r.ok) throw new Error(r.errors.join());
    const rejected: string[] = [];
    const pic = new ArticulatedPicture({ idPrefix: "t.", skin: () => r.skin, onSkinRejected: (id, where) => rejected.push(`${id}@${where}`) });
    const ctx = { cfg: { size: 96, opacity: 1, edgeOffset: 0, x: 0, visible: true, palette: "slate", placement: "bottom" as const }, presentation: presentation(), reaction: null };
    expect(pic.key(ctx)).toMatch(/\|-$/); // default look, not "wide"
    const c = pic.render(ctx);
    pic.render(ctx);
    expect(rejected).toHaveLength(1);
    expect(rejected[0]).toMatch(/^wide@/);
    expect(pic.stats.skinsRejected).toBe(1);
    const u = nodeUnion(c);
    expect(u.r).toBeLessThanOrEqual(97);
  });

  it("defence in depth: if overhanging art ever reaches render, the picture is shrunk to fit instead of overhanging", () => {
    const pack = patchworkPack();
    const m = JSON.parse(pack.manifest);
    m.parts.tail.decorations[0].x = 0.9;
    const r = loadSkinPack("wide", JSON.stringify(m), pack.files);
    if (!r.ok) throw new Error(r.errors.join());
    class Unchecked extends ArticulatedPicture {
      override usableSkin() {
        return r.ok ? r.skin : null; // bypass the per-skin check
      }
    }
    const pic = new Unchecked({ idPrefix: "t." });
    const c = pic.render({ cfg: { size: 96, opacity: 1, edgeOffset: 0, x: 0, visible: true, palette: "slate", placement: "bottom" }, presentation: presentation(), reaction: null });
    expect(pic.stats.shrunk).toBe(1);
    const u = nodeUnion(c);
    expect(u.l).toBeGreaterThanOrEqual(-1);
    expect(u.r).toBeLessThanOrEqual(97);
  });

  it("artFits and the width estimate", () => {
    expect(artFits({ left: 0, top: 0, right: 10, bottom: 10 }, 10)).toBe(true);
    expect(artFits({ left: -0.4, top: 0, right: 10.4, bottom: 10 }, 10)).toBe(true);
    expect(artFits({ left: -1, top: 0, right: 10, bottom: 10 }, 10)).toBe(false);
    expect(artFits({ left: 0, top: -2, right: 10, bottom: 10 }, 10)).toBe(false);
    // Unknown width: the box is clamped into the ESTIMATE, which is only a typical phone width.
    const pic = new ArticulatedPicture({ idPrefix: "t." });
    const c = pic.render({ cfg: { size: 128, opacity: 1, edgeOffset: 0, x: 300, visible: true, palette: "slate", placement: "bottom" }, presentation: presentation(), reaction: null });
    expect(300 + c.dx + 128).toBeLessThanOrEqual(ASSUMED_MIN_WIDTH);
  });
});
