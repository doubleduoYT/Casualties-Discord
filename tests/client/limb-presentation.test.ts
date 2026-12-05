/**
 * LIMB-001 presentation adapter (pure). Uses the headless rig from PR #25 and
 * checks the client-side conversion only; no host, no renderer, NOT a device test.
 */
import { describe, expect, it } from "vitest";
import { anatomicalRig, createRig, KinematicModel, PART_IDS, POSE_STRIDE as CORE_STRIDE, type PartId, type PoseName } from "../../src/core/experimental/limbs";
import { layerOf, PRESENT_LIMITS, layerOrder, lowestPoint, POSE_STRIDE, presentPose, screenPointOf, type DrawItem, type Facing, type RigView } from "../../src/client/render/limbPresentation";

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

  it("flips Y and scales: origin is the floor point, the head is above the pelvis, sizes are in points", () => {
    const model = new KinematicModel();
    const pose = model.pose("stand");
    const items = byId(presentPose(model.rig, pose, { facing: "right", pxPerUnit: S, ...O }));
    const pelvis = items.get("lowerTorso")!;
    const pelvisY = pose[model.rig.parts.findIndex((p) => p.id === "lowerTorso") * 3 + 1];
    expect(pelvisY).toBeGreaterThan(0); // b3bb9ea: grounded presets, model origin on the floor
    expect(pelvis.cx).toBeCloseTo(O.originX, 4);
    expect(pelvis.cy).toBeCloseTo(O.originY - pelvisY * S, 3);
    expect(items.get("head")!.cy).toBeLessThan(pelvis.cy);
    expect(items.get("leftFoot")!.cy).toBeGreaterThan(pelvis.cy);
    const head = anatomicalRig.parts.find((p) => p.id === "head")!;
    expect(items.get("head")!.h).toBeCloseTo(head.length * S, 4);
    expect(items.get("head")!.w).toBeCloseTo(head.width * S, 4);
  });

  it("side view: paired limbs share x at stand; toes point and the tail trails along the facing", () => {
    const model = new KinematicModel();
    for (const facing of FACINGS) {
      const it = byId(presentPose(model.rig, model.pose("stand"), { facing, pxPerUnit: S, ...O }));
      for (const seg of ["UpperArm", "Forearm", "Hand", "Thigh", "Shin", "Foot"]) {
        expect(it.get(`left${seg}` as PartId)!.cx).toBeCloseTo(it.get(`right${seg}` as PartId)!.cx, 3);
      }
      const dir = facing === "right" ? 1 : -1;
      const pelvis = it.get("lowerTorso")!.cx;
      expect(dir * (it.get("leftFoot")!.cx - it.get("leftShin")!.cx)).toBeGreaterThan(0); // toes forward
      expect(dir * (it.get("tail")!.cx - pelvis)).toBeLessThan(0); // tail behind
    }
  });

  it("has both wrists: hands are independent parts jointed to their forearms", () => {
    const joints = anatomicalRig.parts.filter((p) => p.joint);
    expect(anatomicalRig.parts).toHaveLength(16);
    expect(joints).toHaveLength(15);
    for (const side of ["left", "right"]) {
      expect(anatomicalRig.parts.find((p) => p.id === `${side}Hand`)!.joint!.parent).toBe(`${side}Forearm`);
    }
    const model = new KinematicModel();
    const bent = byId(presentPose(model.rig, model.forward({ leftHand: 0.5 }), { facing: "right", pxPerUnit: S, ...O }));
    const rest = byId(presentPose(model.rig, model.forward({}), { facing: "right", pxPerUnit: S, ...O }));
    expect(bent.get("leftHand")!.rotationDeg).not.toBeCloseTo(rest.get("leftHand")!.rotationDeg, 1);
    expect(bent.get("leftForearm")!.rotationDeg).toBeCloseTo(rest.get("leftForearm")!.rotationDeg, 6); // wrist only
    expect(bent.get("rightHand")!.rotationDeg).toBeCloseTo(rest.get("rightHand")!.rotationDeg, 6);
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
    expect(() => presentPose(model.rig, model.pose("stand"), { facing: "right", pxPerUnit: S, originX: NaN, originY: 0 })).toThrow(RangeError);
    expect(() => presentPose(model.rig, model.pose("stand"), { facing: "up" as Facing, pxPerUnit: S, ...O })).toThrow(RangeError);
    const good = presentPose(model.rig, model.pose("stand"), { facing: "right", pxPerUnit: S, ...O });
    const before = good.map((it) => ({ ...it }));
    const bad = model.pose("stand");
    bad[7] = Number.POSITIVE_INFINITY;
    expect(() => presentPose(model.rig, bad, { facing: "right", pxPerUnit: S, ...O }, good)).toThrow(RangeError);
    expect(good.map((it) => ({ ...it }))).toEqual(before); // nothing half-written
  });

  it("rejects finite inputs that would overflow on projection, leaving a valid previous result untouched", () => {
    const model = new KinematicModel();
    const opts = { facing: "right" as Facing, pxPerUnit: S, ...O };
    const good = presentPose(model.rig, model.pose("stand"), opts);
    const before = good.map((it) => ({ ...it }));
    const poke = (p: Float32Array, k: number, v: number) => ((p[k] = v), p); // core forward() bounds its own root
    // Codex repro at 74618a2: root x = 2, origin 0, pxPerUnit = MAX_VALUE gave cx = Infinity.
    const far = model.forward({}, { x: 2, y: 0, angle: 0 });
    const cases: [Float32Array, Partial<typeof opts>][] = [
      [far, { pxPerUnit: Number.MAX_VALUE, originX: 0, originY: 0 }],
      [far, { pxPerUnit: PRESENT_LIMITS.maxPxPerUnit + 1 }],
      [far, { originX: -(PRESENT_LIMITS.maxAbsOrigin * 2) }],
      [poke(model.pose("stand"), 0, PRESENT_LIMITS.maxAbsPoseCoord * 2), {}],
      [poke(model.pose("stand"), 2, PRESENT_LIMITS.maxAbsAngle * 2), {}],
    ];
    for (const [pose, o] of cases) {
      expect(() => presentPose(model.rig, pose, { ...opts, ...o }, good)).toThrow(RangeError);
      expect(good.map((it) => ({ ...it }))).toEqual(before);
    }
    // At the limits every projected field stays finite.
    const edge = presentPose(model.rig, far, { facing: "left", pxPerUnit: PRESENT_LIMITS.maxPxPerUnit, originX: PRESENT_LIMITS.maxAbsOrigin, originY: -PRESENT_LIMITS.maxAbsOrigin });
    for (const it of edge) for (const v of [it.cx, it.cy, it.w, it.h, it.rotationDeg, it.pivotX, it.pivotY]) expect(Number.isFinite(v)).toBe(true);
  });

  it("grounds every canonical pose on the floor line and normalises standing height to 1 unit", () => {
    const model = new KinematicModel();
    for (const name of POSES) {
      for (const facing of FACINGS) {
        const items = presentPose(model.rig, model.pose(name), { facing, pxPerUnit: S, ...O });
        expect(Math.abs(lowestPoint(items, S) - O.originY), `${name}/${facing}`).toBeLessThanOrEqual(0.5);
      }
    }
    // Highest painted point at stand: exactly one body height (S points) above the floor.
    const items = presentPose(model.rig, model.pose("stand"), { facing: "right", pxPerUnit: S, ...O });
    const top = Math.min(...items.map((it) => it.cy - it.h / 2)); // stand: no rotation
    expect(O.originY - top).toBeCloseTo(S, 1);
  });
});
