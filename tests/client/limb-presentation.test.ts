/**
 * LIMB-001 presentation adapter (pure). Uses the headless rig from PR #25 and
 * checks the client-side conversion only; no host, no renderer, NOT a device test.
 */
import { describe, expect, it } from "vitest";
import { anatomicalRig, createRig, KinematicModel, PART_IDS, POSE_STRIDE as CORE_STRIDE, type PartId, type PoseName } from "../../src/core/experimental/limbs";
import { layerOf, layerOrder, lowestPoint, POSE_STRIDE, presentPose, screenPointOf, type DrawItem, type Facing, type RigView } from "../../src/client/render/limbPresentation";

const S = 120; // points per body height
const O = { originX: 200, originY: 300 };
const POSES: PoseName[] = ["stand", "rest", "sleep"];
const FACINGS: Facing[] = ["right", "left"];

function byId(items: DrawItem[]) {
  return new Map(items.map((it) => [it.id, it]));
}

describe("limb presentation adapter (pure)", () => {
  it("accepts the real PR #25 rig structurally and agrees on the buffer stride", () => {
    const view: RigView = anatomicalRig; // compile-time structural check (vitest transpiles; tsc checks src only)
    expect(view.parts).toHaveLength(16);
    expect(POSE_STRIDE).toBe(CORE_STRIDE);
  });

  it("keeps every joint connected on screen for all poses and both facings (≤0.5 pt)", () => {
    const model = new KinematicModel();
    for (const name of POSES) {
      for (const facing of FACINGS) {
        const items = byId(presentPose(model.rig, model.pose(name), { facing, pxPerUnit: S, ...O }));
        for (const part of model.rig.parts) {
          if (!part.joint) continue;
          const child = items.get(part.id)!;
          const parent = items.get(part.joint.parent)!;
          const [cx, cy] = screenPointOf(child, part.joint.childAnchor[0], part.joint.childAnchor[1], S);
          const [px, py] = screenPointOf(parent, part.joint.parentAnchor[0], part.joint.parentAnchor[1], S);
          expect(Math.hypot(cx - px, cy - py), `${name}/${facing}/${part.id}`).toBeLessThanOrEqual(0.5);
        }
      }
    }
  });

  it("puts each sprite pivot on its joint (unrotated box, both facings)", () => {
    const model = new KinematicModel();
    for (const facing of FACINGS) {
      const items = byId(presentPose(model.rig, model.pose("stand"), { facing, pxPerUnit: S, ...O }));
      for (const part of model.rig.parts) {
        if (!part.joint) continue;
        const it = items.get(part.id)!;
        expect(it.rotationDeg).toBeCloseTo(0, 6); // stand: every joint at rest
        const [jx, jy] = screenPointOf(it, part.joint.childAnchor[0], part.joint.childAnchor[1], S);
        expect(it.cx - it.w / 2 + it.pivotX).toBeCloseTo(jx, 3);
        expect(it.cy - it.h / 2 + it.pivotY).toBeCloseTo(jy, 3);
      }
    }
  });

  it("flips Y and scales: the head is above the pelvis, sizes are in points", () => {
    const model = new KinematicModel();
    const items = byId(presentPose(model.rig, model.pose("stand"), { facing: "right", pxPerUnit: S, ...O }));
    const pelvis = items.get("lowerTorso")!;
    expect(pelvis.cx).toBe(O.originX);
    expect(pelvis.cy).toBe(O.originY);
    expect(items.get("head")!.cy).toBeLessThan(pelvis.cy);
    expect(items.get("leftFoot")!.cy).toBeGreaterThan(pelvis.cy);
    const head = anatomicalRig.parts.find((p) => p.id === "head")!;
    expect(items.get("head")!.h).toBeCloseTo(head.length * S, 4);
    expect(items.get("head")!.w).toBeCloseTo(head.width * S, 4);
  });

  it("mirrors facing left around the origin and reverses rotation", () => {
    const model = new KinematicModel();
    const pose = model.pose("rest");
    const r = byId(presentPose(model.rig, pose, { facing: "right", pxPerUnit: S, ...O }));
    const l = byId(presentPose(model.rig, pose, { facing: "left", pxPerUnit: S, ...O }));
    for (const id of PART_IDS) {
      const a = r.get(id)!;
      const b = l.get(id)!;
      expect(b.cx - O.originX).toBeCloseTo(-(a.cx - O.originX), 4);
      expect(b.cy).toBeCloseTo(a.cy, 4);
      expect(b.rotationDeg).toBeCloseTo(-a.rotationDeg, 4);
      expect(a.mirror).toBe(false);
      expect(b.mirror).toBe(true);
    }
  });

  it("orders layers far limbs → tail → torso → head → near limbs, swapping sides with facing", () => {
    for (const facing of FACINGS) {
      const order = layerOrder(facing);
      expect([...order].sort()).toEqual([...PART_IDS].sort()); // every part exactly once
      const near = facing === "right" ? "right" : "left";
      const far = near === "right" ? "left" : "right";
      const at = (id: PartId) => order.indexOf(id);
      for (const seg of ["UpperArm", "Forearm", "Hand", "Thigh", "Shin", "Foot"]) {
        expect(at(`${far}${seg}` as PartId)).toBeLessThan(at("lowerTorso"));
        expect(at(`${near}${seg}` as PartId)).toBeGreaterThan(at("head"));
      }
      expect(at("tail")).toBeLessThan(at("lowerTorso"));
      const model = new KinematicModel();
      const items = presentPose(model.rig, model.pose("stand"), { facing, pxPerUnit: S, ...O });
      expect(items.filter((it) => it.far).every((it) => it.id.startsWith(far))).toBe(true);
      expect(items.filter((it) => it.far)).toHaveLength(6);
    }
  });

  it("caches frozen layer tables (no per-call allocation) and agrees with layerOf", () => {
    for (const facing of FACINGS) {
      const t = layerOrder(facing);
      expect(layerOrder(facing)).toBe(t);
      expect(Object.isFrozen(t)).toBe(true);
      t.forEach((id, i) => expect(layerOf(id, facing)).toBe(i));
      expect(layerOf("unknownPart", facing)).toBe(t.length);
    }
  });

  it("reuses the previous result (no per-frame allocation of draw items)", () => {
    const model = new KinematicModel();
    const buf = new Float32Array(model.rig.parts.length * 3);
    const first = presentPose(model.rig, model.pose("stand", buf), { facing: "right", pxPerUnit: S, ...O });
    const objects = [...first];
    const second = presentPose(model.rig, model.pose("sleep", buf), { facing: "left", pxPerUnit: S, ...O }, first);
    expect(second).toBe(first);
    second.forEach((it, i) => expect(it).toBe(objects[i]));
  });

  it("works without the optional tail and rejects mismatched buffers or scales", () => {
    const model = new KinematicModel(createRig(anatomicalRig.parts.filter((p) => p.id !== "tail")).parts);
    const items = presentPose(model.rig, model.pose("stand"), { facing: "right", pxPerUnit: S, ...O });
    expect(items).toHaveLength(15);
    expect(items.some((it) => it.id === "tail")).toBe(false);
    expect(() => presentPose(model.rig, new Float32Array(3), { facing: "right", pxPerUnit: S, ...O })).toThrow(RangeError);
    expect(() => presentPose(model.rig, model.pose("stand"), { facing: "right", pxPerUnit: 0, ...O })).toThrow(RangeError);
  });

  it("finds the lowest painted point so a pose can stand on the floor line", () => {
    const model = new KinematicModel();
    for (const name of POSES) {
      const items = presentPose(model.rig, model.pose(name), { facing: "right", pxPerUnit: S, originX: 0, originY: 0 });
      const low = lowestPoint(items, S);
      expect(Number.isFinite(low)).toBe(true);
      expect(low).toBeGreaterThan(0); // below the pelvis origin
    }
  });
});
