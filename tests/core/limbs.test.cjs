const assert = require("node:assert/strict");
const test = require("node:test");
const {
  anatomicalRig, createRig, KinematicModel, PART_IDS, POSES, POSE_STRIDE,
} = require("../../src/core/experimental/limbs/index.ts");

const root = { id: "lowerTorso", length: 0.2, width: 0.2, joint: null };
const joint = (id, parent, overrides = {}) => ({
  id, length: 0.2, width: 0.1,
  joint: {
    parent, parentAnchor: [0.5, 0], childAnchor: [0.25, 0],
    restAngle: 0, minAngle: -Math.PI / 2, maxAngle: Math.PI / 2,
    ...overrides,
  },
});
const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-5, `${actual} ≉ ${expected}`);
function transform(model, pose, id) {
  const i = model.rig.parts.findIndex(part => part.id === id) * POSE_STRIDE;
  return pose.subarray(i, i + POSE_STRIDE);
}
function worldAnchor([x, y, angle], [ax, ay]) {
  return [x + ax * Math.cos(angle) - ay * Math.sin(angle), y + ax * Math.sin(angle) + ay * Math.cos(angle)];
}

test("default rig has exactly 16 anatomical parts and 15 parent-first joints", () => {
  assert.equal(PART_IDS.length, 16);
  assert.equal(anatomicalRig.parts.length, 16);
  assert.equal(anatomicalRig.parts.filter(part => part.joint).length, 15);
  const seen = new Set();
  for (const part of anatomicalRig.parts) {
    if (part.joint) assert.ok(seen.has(part.joint.parent));
    seen.add(part.id);
  }
  assert.deepEqual(createRig([...anatomicalRig.parts].reverse()).parts, anatomicalRig.parts);
  assert.equal(createRig(anatomicalRig.parts.filter(part => part.id !== "tail")).parts.length, 15);
});

test("forward kinematics rotates parent and child anchors and propagates down the chain", () => {
  const model = new KinematicModel([joint("head", "upperTorso"), root, joint("upperTorso", "lowerTorso")]);
  const pose = model.forward({ upperTorso: Math.PI / 2 }, { x: 1, y: 2, angle: Math.PI / 2 });
  const torso = transform(model, pose, "upperTorso");
  const head = transform(model, pose, "head");
  near(torso[0], 1.25);
  near(torso[1], 2.5);
  near(torso[2], Math.PI);
  near(head[0], 1);
  near(head[1], 2.5);
  near(head[2], Math.PI);
});

test("local offsets clamp at asymmetric bounds without affecting siblings", () => {
  const model = new KinematicModel([
    root,
    joint("leftThigh", "lowerTorso", { restAngle: 0.25, minAngle: -0.2, maxAngle: 0.5 }),
    joint("rightThigh", "lowerTorso"),
  ]);
  const high = model.forward({ leftThigh: 8 });
  const low = model.forward({ leftThigh: -8 });
  near(transform(model, high, "leftThigh")[2], 0.75);
  near(transform(model, low, "leftThigh")[2], 0.05);
  assert.deepEqual(transform(model, high, "rightThigh"), transform(model, low, "rightThigh"));
});

test("stand, rest, and sleep solve deterministically and preserve connected anchors", () => {
  const model = new KinematicModel();
  const other = new KinematicModel([...anatomicalRig.parts].reverse());
  const out = new Float32Array(16 * POSE_STRIDE);
  const poses = Object.keys(POSES).map(name => {
    assert.equal(model.pose(name, out), out);
    assert.deepEqual(out, other.pose(name));
    assert.ok(out.every(Number.isFinite));
    for (const { id, joint: j } of model.rig.parts) {
      if (!j) continue;
      const a = worldAnchor(transform(model, out, j.parent), j.parentAnchor);
      const b = worldAnchor(transform(model, out, id), j.childAnchor);
      near(a[0], b[0]);
      near(a[1], b[1]);
    }
    return out.slice();
  });
  assert.notDeepEqual(poses[0], poses[1]);
  assert.notDeepEqual(poses[1], poses[2]);
  assert.deepEqual(model.pose("stand"), poses[0]);
});

test("rig construction rejects missing parents, cycles, extra roots and malformed joints", () => {
  const bad = [
    [],
    [root, root],
    [root, { id: "head", joint: null }],
    [root, { id: "head" }],
    [root, joint("head", "upperTorso")],
    [root, joint("head", "upperTorso"), joint("upperTorso", "head")],
    [root, joint("head", "head")],
    [root, joint("alien", "lowerTorso")],
    [root, joint("head", "lowerTorso", { minAngle: 0.5, maxAngle: -0.5 })],
    [root, joint("head", "lowerTorso", { parentAnchor: [Infinity, 0] })],
    [{ ...root, length: 0 }],
    [{ ...root, width: 1.01 }],
    [{ ...root, width: NaN }],
  ];
  for (const rig of bad) assert.throws(() => createRig(rig), RangeError);
});

test("rig detaches from caller mutations and bad pose input leaves an owned buffer intact", () => {
  const child = joint("head", "lowerTorso");
  const model = new KinematicModel([root, child]);
  const before = model.forward();
  child.joint.parentAnchor[0] = 0;
  assert.deepEqual(model.forward(), before);
  assert.ok(Object.isFrozen(model.rig.parts[1].joint.parentAnchor));
  const out = before.slice();
  assert.throws(() => model.forward({ head: NaN }, undefined, out), RangeError);
  assert.throws(() => model.forward({}, { x: Infinity, y: 0, angle: 0 }, out), RangeError);
  assert.throws(() => model.forward({}, undefined, new Float32Array(1)), RangeError);
  assert.throws(() => model.pose("__proto__"), RangeError);
  assert.deepEqual(out, before);
});

test("both wrists have independent bounds and align the hand anchors to their forearms", () => {
  const model = new KinematicModel();
  const standing = model.pose("stand");
  const out = new Float32Array(48);
  for (const [hand, arm, otherHand] of [
    ["leftHand", "leftForearm", "rightHand"],
    ["rightHand", "rightForearm", "leftHand"],
  ]) {
    const part = model.rig.parts.find(part => part.id === hand);
    const wrist = part.joint;
    assert.equal(wrist.parent, arm);
    assert.ok(wrist.minAngle < 0 && wrist.maxAngle > 0);
    for (const [requested, clamped] of [[99, wrist.maxAngle], [-99, wrist.minAngle]]) {
      assert.equal(model.forward({ [hand]: requested }, POSES.stand.root, out), out);
      const palm = transform(model, out, hand);
      const forearm = transform(model, out, arm);
      near(palm[2] - forearm[2], clamped);
      assert.notDeepEqual(palm, transform(model, standing, hand));
      assert.deepEqual(forearm, transform(model, standing, arm));
      assert.deepEqual(transform(model, out, otherHand), transform(model, standing, otherHand));
      const a = worldAnchor(forearm, wrist.parentAnchor);
      const b = worldAnchor(palm, wrist.childAnchor);
      near(a[0], b[0]);
      near(a[1], b[1]);
    }
  }
  assert.equal(model.pose("stand", out), out);
  assert.deepEqual(out, standing);
});

test("dimensions are immutable and the optional-tail rig uses its own reusable pose size", () => {
  const model = new KinematicModel(anatomicalRig.parts.filter(part => part.id !== "tail"));
  const buffer = new Float32Array(45);
  assert.equal(model.rig.parts.length, 15);
  assert.equal(model.rig.parts.filter(part => part.joint).length, 14);
  for (const part of model.rig.parts) {
    assert.ok(Object.isFrozen(part));
    assert.ok(part.length > 0 && part.length <= 1);
    assert.ok(part.width > 0 && part.width <= 1);
  }
  assert.equal(model.pose("sleep", buffer), buffer);
  assert.deepEqual(buffer, model.pose("sleep"));
  assert.throws(() => model.pose("sleep", new Float32Array(48)), RangeError);
});

test("side-view shoulders and hips coincide, and both elbows and knees flex anatomically", () => {
  const model = new KinematicModel();
  const stand = model.pose("stand");
  for (const segment of ["UpperArm", "Thigh"]) {
    const left = model.rig.parts.find(part => part.id === `left${segment}`);
    const right = model.rig.parts.find(part => part.id === `right${segment}`);
    assert.equal(left.joint.parent, right.joint.parent);
    assert.deepEqual(left.joint.parentAnchor, right.joint.parentAnchor);
    assert.deepEqual(transform(model, stand, left.id), transform(model, stand, right.id));
  }
  for (const side of ["left", "right"]) {
    const allowed = model.forward({ [`${side}Forearm`]: 0.7, [`${side}Shin`]: -0.7 });
    const reversed = model.forward({ [`${side}Forearm`]: -0.7, [`${side}Shin`]: 0.7 });
    const neutral = model.forward();
    assert.ok(transform(model, allowed, `${side}Hand`)[0] > transform(model, neutral, `${side}Hand`)[0]);
    assert.ok(transform(model, allowed, `${side}Foot`)[0] < transform(model, neutral, `${side}Foot`)[0]);
    assert.deepEqual(reversed, neutral);
  }
});

test("canonical poses contact y=0 and the standing geometry is one body height", () => {
  const model = new KinematicModel();
  const heights = {};
  for (const name of Object.keys(POSES)) {
    const pose = model.pose(name);
    const corners = model.rig.parts.flatMap(({ id, length, width }) => {
      const t = transform(model, pose, id);
      return [-width / 2, width / 2].flatMap(x =>
        [-length / 2, length / 2].map(y => worldAnchor(t, [x, y])[1]));
    });
    near(Math.min(...corners), 0);
    heights[name] = Math.max(...corners);
    for (const pair of [["leftForearm", "rightForearm"], ["leftShin", "rightShin"]]) {
      near(transform(model, pose, pair[0])[2], transform(model, pose, pair[1])[2]);
    }
  }
  near(heights.stand, 1);
  assert.ok(heights.sleep < heights.rest && heights.rest < heights.stand);
  const standing = model.pose("stand");
  const foot = transform(model, standing, "leftFoot");
  assert.ok(foot[0] > transform(model, standing, "leftShin")[0]);
  near(foot[1] - model.rig.parts.find(part => part.id === "leftFoot").length / 2, 0);
});
