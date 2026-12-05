/**
 * LIMB-RENDER-002 articulated placeholder prototype (pure). Uses the real
 * LIMB-001 rig and the merged #26 adapter. No host, no mount: NOT a device
 * test. Geometry checks that involve rotation use the CENTRE-PIVOT HYPOTHESIS
 * (clockwise degrees about each view's centre), still to be confirmed by #27.
 */
import { describe, expect, it } from "vitest";
import { anatomicalRig, createRig, KinematicModel, PART_IDS } from "../../src/core/experimental/limbs";
import { ARTICULATED_POSES, articulatedFrame, FAR_SHADE, LIMB_PALETTE, PLACEHOLDER_LIMB_ART, poseNameFor, shade, unionBounds, type ArtRect } from "../../src/client/render/limbArt";
import { layerOrder, presentPose, type Facing } from "../../src/client/render/limbPresentation";
import { articulatedTree, UnverifiedRotationError } from "../../src/phoenix/articulatedTree";
import { VERIFIED_PROP_NAMES } from "../../src/phoenix/renderer";
import type { MountNode } from "../../src/phoenix/sunbird-api";

const S = 120;
const FLOOR = 400;
const FACINGS: Facing[] = ["right", "left"];
const model = new KinematicModel();

function frame(name: (typeof ARTICULATED_POSES)[number], facing: Facing, rig = model) {
  const items = presentPose(rig.rig, rig.pose(name), { facing, pxPerUnit: S, originX: 200, originY: FLOOR });
  return articulatedFrame(items, { facing, pxPerUnit: S, floorY: FLOOR });
}

/** Screen corners of a mounted child under the centre-pivot hypothesis. */
function corners(container: MountNode, child: MountNode): [number, number][] {
  const c = container.props as Record<string, number>;
  const p = child.props as Record<string, number>;
  const cx = c.translateX + p.translateX + p.width / 2;
  const cy = c.translateY + p.translateY + p.height / 2;
  const t = ((p.rotation ?? 0) * Math.PI) / 180;
  return [[-1, -1], [1, -1], [-1, 1], [1, 1]].map(([sx, sy]) => {
    const x = (sx * p.width) / 2;
    const y = (sy * p.height) / 2;
    return [cx + x * Math.cos(t) - y * Math.sin(t), cy + x * Math.sin(t) + y * Math.cos(t)];
  });
}

describe("articulated placeholder art (pure)", () => {
  it("has original art for every semantic part id and ~30 rectangles in total", () => {
    expect(Object.keys(PLACEHOLDER_LIMB_ART).sort()).toEqual([...PART_IDS].sort());
    const f = frame("stand", "right");
    expect(f.rects.filter((r) => r.key === r.part)).toHaveLength(16);
    expect(f.rects.length + 1).toBeGreaterThanOrEqual(25); // + container
    expect(f.rects.length + 1).toBeLessThanOrEqual(32);
    expect(new Set(f.rects.map((r) => r.key)).size).toBe(f.rects.length);
  });

  it("paints in the facing's layer order, each part followed by its own details", () => {
    for (const facing of FACINGS) {
      const f = frame("rest", facing);
      const bases = f.rects.filter((r) => r.key === r.part).map((r) => r.part);
      expect(bases).toEqual([...layerOrder(facing)]);
      f.rects.forEach((r, i) => {
        if (r.key !== r.part) expect(f.rects[i - 1].part).toBe(r.part);
      });
    }
  });

  it("shades far parts only, and the shade keeps alpha and stays above i32 like other ARGB props", () => {
    const f = frame("stand", "right");
    const thigh = (id: string) => f.rects.find((r) => r.key === id)!.color;
    expect(thigh("rightThigh")).toBe(LIMB_PALETTE.limb); // near when facing right
    expect(thigh("leftThigh")).toBe(shade(LIMB_PALETTE.limb, FAR_SHADE));
    expect(Math.floor(thigh("leftThigh") / 0x1000000)).toBe(0xff);
    expect(thigh("leftThigh")).toBeGreaterThan(2 ** 31 - 1);
  });

  it("places details with the part's transform: they mirror with facing and share its rotation", () => {
    for (const name of ARTICULATED_POSES) {
      const r = frame(name, "right");
      const l = frame(name, "left");
      const midR = (r.bounds.left + r.bounds.right) / 2;
      const midL = (l.bounds.left + l.bounds.right) / 2;
      for (const a of r.rects) {
        const b = l.rects.find((x) => x.key === a.key)!;
        expect(b.cx - midL).toBeCloseTo(-(a.cx - midR), 3);
        expect(b.cy).toBeCloseTo(a.cy, 3);
        expect(b.rotationDeg).toBeCloseTo(-a.rotationDeg, 4);
        const base = r.rects.find((x) => x.key === a.part)!;
        expect(a.rotationDeg).toBe(base.rotationDeg);
      }
    }
    // The eye is forward (towards the facing) of the head centre.
    for (const facing of FACINGS) {
      const f = frame("stand", facing);
      const dir = facing === "right" ? 1 : -1;
      expect(dir * (f.rects.find((r) => r.key === "head.eye")!.cx - f.rects.find((r) => r.key === "head")!.cx)).toBeGreaterThan(0);
    }
  });

  it("grounds every named pose: the union bottom is on the floor line; union bounds contain all corners", () => {
    for (const name of ARTICULATED_POSES) {
      for (const facing of FACINGS) {
        const f = frame(name, facing);
        expect(f.bounds.bottom).toBeCloseTo(FLOOR, 6);
        const again = unionBounds(f.rects);
        expect(again).toEqual(f.bounds);
      }
    }
    // Stand: details stay within one body height (≈ S points) of the floor.
    const st = frame("stand", "right");
    expect(st.bounds.bottom - st.bounds.top).toBeGreaterThan(S * 0.95);
    expect(st.bounds.bottom - st.bounds.top).toBeLessThan(S * 1.05);
  });

  it("lift-only keeps a dynamic pose's own ground reference: airborne stays airborne, poking details are lifted", () => {
    // Airborne: pelvis-centred raw forward() lifted 0.5 units above the grounded stand.
    const air = model.pose("stand");
    for (let k = 1; k < air.length; k += 3) air[k] += 0.5;
    const items = presentPose(model.rig, air, { facing: "right", pxPerUnit: S, originX: 200, originY: FLOOR });
    const asPresented = articulatedFrame(items, { facing: "right", pxPerUnit: S });
    const lifted = articulatedFrame(items, { facing: "right", pxPerUnit: S, floorY: FLOOR, ground: "lift-only" });
    expect(lifted.bounds.bottom).toBeCloseTo(FLOOR - 0.5 * S, 0); // not dropped to the floor
    expect(lifted.rects).toEqual(asPresented.rects);
    // Sunk 3 pt below the floor: lift-only raises it exactly onto the floor; align would too.
    const sunk = model.pose("stand");
    for (let k = 1; k < sunk.length; k += 3) sunk[k] -= 3 / S;
    const sItems = presentPose(model.rig, sunk, { facing: "left", pxPerUnit: S, originX: 200, originY: FLOOR });
    expect(articulatedFrame(sItems, { facing: "left", pxPerUnit: S, floorY: FLOOR, ground: "lift-only" }).bounds.bottom).toBeCloseTo(FLOOR, 6);
    // Default with floorY stays "align" for named poses.
    expect(articulatedFrame(items, { facing: "right", pxPerUnit: S, floorY: FLOOR }).bounds.bottom).toBeCloseTo(FLOOR, 6);
  });

  it("works without the optional tail", () => {
    const noTail = new KinematicModel(createRig(anatomicalRig.parts.filter((p) => p.id !== "tail")).parts);
    const f = frame("stand", "right", noTail);
    expect(f.rects.some((r) => r.part === "tail")).toBe(false);
    expect(f.rects.filter((r) => r.key === r.part)).toHaveLength(15);
  });

  it("maps presentation state to a named discrete pose", () => {
    const base = { sleeping: false, incapacitated: false, idleClip: "idle" as const };
    expect(poseNameFor(base)).toBe("stand");
    expect(poseNameFor({ ...base, idleClip: "sit" })).toBe("rest");
    expect(poseNameFor({ ...base, idleClip: "tired" })).toBe("rest");
    expect(poseNameFor({ ...base, sleeping: true })).toBe("sleep");
    expect(poseNameFor({ ...base, incapacitated: true })).toBe("sleep");
  });
});

describe("articulated Sunbird tree (pure; not mounted)", () => {
  function all(n: MountNode, out: MountNode[] = []) {
    out.push(n);
    for (const c of n.children ?? []) all(c, out);
    return out;
  }

  it("is one container with flat sibling views, verified prop names only, no zIndex, no scaleX, no images", () => {
    const t = articulatedTree(frame("stand", "left"), { idPrefix: "cdx.t.", rotation: "unverified" });
    const nodes = all(t);
    expect(nodes.length).toBeGreaterThanOrEqual(25);
    expect(nodes.length).toBeLessThanOrEqual(32);
    for (const c of t.children!) expect(c.children ?? []).toHaveLength(0); // flat
    for (const n of nodes) {
      expect(n.kind).toBe("view");
      for (const k of Object.keys(n.props ?? {})) expect(VERIFIED_PROP_NAMES.has(k), k).toBe(true);
      expect(n.props).not.toHaveProperty("zIndex");
      expect(n.props).not.toHaveProperty("scaleX");
      expect(n.props).not.toHaveProperty("uri");
    }
    expect(t.props).toMatchObject({ pointerEvents: "none", accessibilityId: "cdx.t.limbs" });
  });

  it("refuses rotated poses while native rotation is unverified; stand (no rotation) builds without a rotation prop", () => {
    expect(all(articulatedTree(frame("stand", "right"), { idPrefix: "p.", rotation: "unverified" })).some((n) => "rotation" in (n.props ?? {}))).toBe(false);
    for (const name of ["rest", "sleep"] as const) {
      expect(() => articulatedTree(frame(name, "right"), { idPrefix: "p.", rotation: "unverified" })).toThrow(UnverifiedRotationError);
    }
  });

  it("under the centre-pivot hypothesis, mounted children reproduce the frame and stay inside the container", () => {
    for (const name of ARTICULATED_POSES) {
      for (const facing of FACINGS) {
        const f = frame(name, facing);
        const t = articulatedTree(f, { idPrefix: "p.", rotation: "centre-cw-degrees" });
        const c = t.props as Record<string, number>;
        t.children!.forEach((child, i) => {
          const r: ArtRect = f.rects[i];
          const p = child.props as Record<string, number>;
          expect(c.translateX + p.translateX + p.width / 2).toBeCloseTo(r.cx, 1);
          expect(c.translateY + p.translateY + p.height / 2).toBeCloseTo(r.cy, 1);
          for (const [x, y] of corners(t, child)) {
            expect(x).toBeGreaterThanOrEqual(c.translateX - 0.05);
            expect(x).toBeLessThanOrEqual(c.translateX + c.width + 0.05);
            expect(y).toBeGreaterThanOrEqual(c.translateY - 0.05);
            expect(y).toBeLessThanOrEqual(c.translateY + c.height + 0.05);
          }
        });
        expect(c.translateY + c.height).toBeCloseTo(FLOOR, 1); // grounded
      }
    }
  });

  it("is deterministic: the same pose builds the same tree (one picture per discrete pose)", () => {
    const a = articulatedTree(frame("sleep", "left"), { idPrefix: "p.", rotation: "centre-cw-degrees" });
    const b = articulatedTree(frame("sleep", "left"), { idPrefix: "p.", rotation: "centre-cw-degrees" });
    expect(b).toEqual(a);
  });
});
