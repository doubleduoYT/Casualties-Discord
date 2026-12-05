import { describe, expect, it } from "vitest";
import { articulatedFrame } from "../../src/client/render/limbArt";
import { layerOrder, presentPose, screenPointOf, type Facing } from "../../src/client/render/limbPresentation";
import { KinematicModel } from "../../src/core/experimental/limbs";
import { CosmeticPhysics } from "../../src/core/experimental/limbs/physics";
import { articulatedTree, UnverifiedRotationError } from "../../src/phoenix/articulatedTree";

const scale = 120;
const screenFloor = 400;
const screenOriginX = 200;
const worldFloor = 0.15;
const model = new KinematicModel();
const idPrefix = "pure-";

function fixture(settleTimeoutSteps?: number) {
  const physics = new CosmeticPhysics(model, { floorY: worldFloor, settleTimeoutSteps });
  const buffer = physics.readPose();
  function frame(facing: Facing) {
    const items = presentPose(model.rig, physics.readPose(buffer), {
      facing, pxPerUnit: scale, originX: screenOriginX, originY: screenFloor + worldFloor * scale,
    });
    return articulatedFrame(items, { facing, pxPerUnit: scale, floorY: screenFloor, ground: "lift-only" });
  }
  function launch() {
    physics.setPosedPose(model.forward({}, { x: 0, y: 1.28, angle: 0.4 }));
    physics.enterRagdoll({ x: 1, y: 0, angle: 2 });
  }
  return { physics, frame, launch };
}

describe("cosmetic physics through the pure articulated tree", () => {
  it("preserves airborne height and rejects rotation with the unverified default", () => {
    const { frame, launch } = fixture();
    const stand = frame("right");
    expect(stand.bounds.bottom).toBeCloseTo(screenFloor, 4);
    expect(articulatedTree(stand, { idPrefix, rotation: "unverified" }).children).toHaveLength(27);
    launch();
    const airborne = frame("right");
    expect(airborne.bounds.bottom).toBeLessThan(screenFloor - 10);
    expect(() => articulatedTree(airborne, { idPrefix, rotation: "unverified" }))
      .toThrow(UnverifiedRotationError);
  });

  it.each(["right", "left"] as const)("projects settled and recovered poses facing %s", facing => {
    const { physics, frame, launch } = fixture();
    launch();
    for (let i = 0; i < 180 && physics.settlement === "moving"; i++) physics.advance(4 / 60);
    expect(physics.settlement).toBe("settled");
    const settled = frame(facing);
    const mirrored = frame(facing === "right" ? "left" : "right");
    expect(settled.bounds.bottom).toBeCloseTo(screenFloor, 3);
    expect(settled.rects.filter(r => r.key === r.part).map(r => r.part)).toEqual(layerOrder(facing));
    for (const rect of settled.rects) {
      const other = mirrored.rects.find(r => r.key === rect.key)!;
      expect(other.cx + rect.cx).toBeCloseTo(2 * screenOriginX, 4);
      expect(other.rotationDeg).toBeCloseTo(-rect.rotationDeg, 4);
    }

    // Exercises the pure centre-pivot hypothesis without calling a host.
    const tree = articulatedTree(settled, { idPrefix, rotation: "centre-cw-degrees" });
    expect(tree.children).toHaveLength(27);
    expect(tree.children?.some(child => child.props?.rotation !== undefined)).toBe(true);
    expect(physics.recover()).toBe(true);
    expect(frame(facing)).toEqual(settled);
    for (let i = 0; i < 10; i++) physics.advance(4 / 60);
    expect(physics.lastHandoff).toBe("recovered");
    const standing = frame(facing);
    expect(standing.bounds.bottom).toBeCloseTo(screenFloor, 4);
    const recovered = articulatedTree(standing, { idPrefix, rotation: "unverified" });
    expect(recovered.children).toHaveLength(27);
    expect(recovered.children?.every(child => child.props?.rotation === undefined)).toBe(true);
  });

  it("holds the visible timeout pose until explicit recovery", () => {
    const { physics, frame, launch } = fixture(1);
    launch();
    physics.advance(4 / 60);
    expect(physics.settlement).toBe("timed-out");
    const held = frame("right");
    expect(held.bounds.bottom).toBeLessThan(screenFloor);
    expect(physics.recover()).toBe(false);
    physics.advance(1);
    expect(frame("right")).toEqual(held);
    expect(physics.recover(true)).toBe(true);
    expect(frame("right")).toEqual(held);
  });
});

describe("semantic publication policy (test harness)", () => {
  function publisher(physics: CosmeticPhysics, render: () => ReturnType<typeof articulatedFrame>) {
    const published: string[] = [];
    let handoff = physics.lastHandoff;
    let settlement = physics.settlement;
    let stepped = 0;
    function advance(seconds: number) {
      stepped += physics.advance(seconds);
      const nextHandoff = physics.lastHandoff;
      const nextSettlement = physics.settlement;
      const signal = nextHandoff && nextHandoff !== handoff
        ? nextHandoff
        : nextSettlement === "settled" && nextSettlement !== settlement ? "settled" : null;
      handoff = nextHandoff;
      settlement = nextSettlement;
      if (signal) {
        articulatedTree(render(), { idPrefix, rotation: "centre-cw-degrees" });
        published.push(signal);
      }
    }
    return { advance, published, get stepped() { return stepped; } };
  }

  it("publishes only at settlement and successful handback across two complete cycles", () => {
    const { physics, frame, launch } = fixture();
    const publication = publisher(physics, () => frame("right"));
    for (let cycle = 0; cycle < 2; cycle++) {
      launch();
      publication.advance(4 / 60);
      expect(publication.published).toHaveLength(cycle * 2);
      for (let i = 0; i < 200; i++) publication.advance(4 / 60);
      expect(publication.published).toHaveLength(cycle * 2 + 1);
      expect(physics.recover()).toBe(true);
      for (let i = 0; i < 20; i++) publication.advance(4 / 60);
      expect(publication.published).toHaveLength(cycle * 2 + 2);
    }
    expect(publication.stepped).toBeGreaterThan(1000);
    expect(publication.published).toEqual(["settled", "recovered", "settled", "recovered"]);
  });

  it("publishes a numerical reset once, with a distinct reason from recovery", () => {
    const { physics, frame } = fixture();
    const publication = publisher(physics, () => frame("right"));
    const edge = physics.readPose().map((v, i) => i % 3 === 0 ? v + 511.7 : v);
    physics.setPosedPose(edge);
    physics.enterRagdoll({ x: 10, y: 0, angle: 0 });
    for (let i = 0; i < 10; i++) publication.advance(4 / 60);
    expect(physics.numericalResets).toBe(1);
    expect(publication.published).toEqual(["numerical-reset"]);
    expect(frame("right").bounds.bottom).toBeCloseTo(screenFloor, 4);
  });

  it("does not publish during or after timeout while the pose is held", () => {
    const { physics, frame, launch } = fixture(1);
    const publication = publisher(physics, () => frame("right"));
    launch();
    for (let i = 0; i < 100; i++) publication.advance(4 / 60);
    expect(physics.settlement).toBe("timed-out");
    expect(publication.published).toEqual([]);
  });
});

it.each(["right", "left"] as const)("measures actual projected joint-anchor residuals facing %s", facing => {
  const { physics, launch } = fixture();
  launch();
  physics.advance(4 / 60);
  function maxGap() {
    const items = presentPose(model.rig, physics.readPose(), {
      facing, pxPerUnit: scale, originX: screenOriginX, originY: screenFloor + worldFloor * scale,
    });
    const byId = new Map(items.map(item => [item.id, item]));
    const gaps = model.rig.parts.flatMap(part => {
      const joint = part.joint;
      if (!joint) return [];
      const [px, py] = screenPointOf(byId.get(joint.parent)!, ...joint.parentAnchor, scale);
      const [cx, cy] = screenPointOf(byId.get(part.id)!, ...joint.childAnchor, scale);
      return [Math.hypot(cx - px, cy - py)];
    });
    expect(gaps).toHaveLength(15);
    const max = Math.max(...gaps);
    expect(max / scale).toBeCloseTo(physics.jointError, 6);
    return max;
  }
  expect(maxGap()).toBeGreaterThan(0.01);
  for (let i = 0; i < 180 && physics.settlement === "moving"; i++) physics.advance(4 / 60);
  expect(physics.settlement).toBe("settled");
  expect(maxGap()).toBeLessThanOrEqual(0.018 * scale + 0.0001);
});
