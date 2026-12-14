const assert = require("node:assert/strict");
const test = require("node:test");
const { KinematicModel, POSES } = require("../../src/core/experimental/limbs/index.ts");
const { CosmeticPhysics, MAX_SUBSTEPS } = require("../../src/core/experimental/limbs/physics.ts");

const model = new KinematicModel();
const near = (a, b, epsilon = 1e-5) => assert.ok(Math.abs(a - b) <= epsilon, `${a} ≉ ${b}`);

function bottom(pose) {
  return Math.min(...model.rig.parts.map(({ width, length }, part) => {
    const i = part * 3, angle = pose[i + 2];
    return pose[i + 1] - (Math.abs(Math.sin(angle)) * width + Math.abs(Math.cos(angle)) * length) / 2;
  }));
}

function airborne(sim, x = 0) {
  const pose = model.forward({}, { x, y: 1.28, angle: 0.4 });
  assert.equal(sim.setPosedPose(pose), true);
  assert.equal(sim.enterRagdoll({ x: 1, y: 0, angle: 2 }), true);
  assert.deepEqual(sim.readPose(), pose);
}

test("rational 60 Hz clock, bounded catch-up and pause discard fractional debt", () => {
  const sim = new CosmeticPhysics(model);
  assert.equal(sim.partCount, 16);
  assert.equal(sim.jointCount, 15);
  assert.equal(sim.advance(0.01), 0);
  assert.equal(sim.advance(0.006666), 0);
  assert.equal(sim.advance(0.000001), 1);
  assert.equal(sim.advance(1), MAX_SUBSTEPS);
  assert.equal(sim.droppedSteps, 56);
  const before = sim.readPose();
  assert.equal(sim.advance(Infinity), 0);
  assert.equal(sim.advance(NaN), 0);
  assert.equal(sim.advance(-1), 0);
  sim.advance(0.01);
  sim.pause();
  assert.equal(sim.advance(0.3), 0);
  sim.resume();
  assert.equal(sim.advance(0.01), 0);
  assert.deepEqual(sim.readPose(), before);
});

test("posed entry transfers per-part linear and shortest-arc angular velocity without snapping", () => {
  const sim = new CosmeticPhysics(model);
  const before = model.forward({}, { x: 0, y: 3, angle: Math.PI - 0.01 });
  const next = model.forward({}, { x: 0.1, y: 3, angle: -Math.PI + 0.01 });
  sim.setPosedPose(before);
  sim.setPosedPose(next, 0.05);
  sim.enterRagdoll({ x: -5, y: 0, angle: 0 });
  assert.deepEqual(sim.readPose(), next);
  near(sim.readVelocity()[0], 2);
  near(sim.readVelocity()[2], 0.4);
  assert.equal(sim.setPosedPose(before), false);
  const same = new CosmeticPhysics(model);
  same.setPosedPose(next);
  same.enterRagdoll({ x: 2, y: 1, angle: 3 });
  const velocity = same.readVelocity();
  near(velocity[3], 2 - 3 * (next[4] - next[1]));
  near(velocity[4], 1 + 3 * (next[3] - next[0]));
  near(velocity[5], 3);
});

test("fixed-step replay stays identical under equivalent partitioning including contact", () => {
  const a = new CosmeticPhysics(model), b = new CosmeticPhysics(model);
  airborne(a);
  airborne(b);
  for (let i = 0; i < 45; i++) {
    assert.equal(a.advance(0.05), 3);
    b.advance(0.025);
    b.advance(0.025);
    assert.deepEqual(a.readPose(), b.readPose());
    assert.deepEqual(a.readVelocity(), b.readVelocity());
    assert.equal(a.settlement, b.settlement);
  }
  assert.equal(a.settlement, "settled");
});

test("gravity, contact, damping and friction converge within measured fixture bounds", () => {
  const sim = new CosmeticPhysics(model, { floorY: 0.15 });
  airborne(sim);
  const previous = sim.readPose();
  sim.advance(0.05);
  assert.ok(sim.readPose()[1] < previous[1]);
  assert.ok(sim.readVelocity()[0] < 1);
  let maxAnchor = 0, maxAngle = 0;
  for (let i = 0; i < 240 && sim.settlement === "moving"; i++) {
    sim.advance(0.05);
    assert.ok(bottom(sim.readPose()) >= 0.15 - 1e-5);
    maxAnchor = Math.max(maxAnchor, sim.jointError);
    maxAngle = Math.max(maxAngle, sim.angleError);
  }
  assert.equal(sim.settlement, "settled");
  assert.ok(maxAnchor < 0.025 && maxAngle < 0.22);
  assert.ok(sim.jointError < 0.018 && sim.angleError < 0.045);
  const settled = sim.readPose();
  near(bottom(settled), 0.15);
  assert.ok(sim.readVelocity().every(value => value === 0));
  sim.advance(1);
  assert.deepEqual(sim.readPose(), settled);
});

test("timeout is explicit, holds the last pose, and needs opt-in recovery", () => {
  const sim = new CosmeticPhysics(model, { settleTimeoutSteps: 1 });
  airborne(sim);
  assert.equal(sim.recover(), false);
  sim.advance(0.017);
  assert.equal(sim.settlement, "timed-out");
  assert.ok(bottom(sim.readPose()) > 0.1);
  assert.equal(sim.recover(), false);
  const held = sim.readPose();
  sim.advance(0.05);
  assert.deepEqual(sim.readPose(), held);
  assert.equal(sim.recover(true), true);
  assert.equal(sim.mode, "recovering");
  assert.deepEqual(sim.readPose(), held);
});

test("grounded recovery starts at the capture and ends at exact translated stand, with safe interruption", () => {
  const sim = new CosmeticPhysics(model);
  airborne(sim, 2);
  for (let i = 0; i < 240 && sim.settlement === "moving"; i++) sim.advance(0.05);
  assert.equal(sim.settlement, "settled");
  assert.equal(sim.recover(), true);
  const start = sim.readPose();
  const out = new Float32Array(48);
  assert.equal(sim.readPose(out), out);
  assert.deepEqual(out, start);
  sim.advance(0.017);
  assert.ok(Math.abs(sim.readPose()[1] - start[1]) < 0.02);
  assert.ok(bottom(sim.readPose()) >= -1e-5);
  for (let i = 0; i < 12; i++) {
    sim.advance(0.05);
    assert.ok(bottom(sim.readPose()) >= -1e-5);
  }
  assert.equal(sim.mode, "recovering");
  sim.advance(0.05);
  assert.equal(sim.mode, "posed");
  assert.equal(sim.lastHandoff, "recovered");
  const expected = model.forward(POSES.stand.angles, { ...POSES.stand.root, x: start[0] });
  sim.readPose().forEach((value, index) => near(value, expected[index]));
  assert.ok(sim.readVelocity().every(value => value === 0));

  airborne(sim);
  for (let i = 0; i < 240 && sim.settlement === "moving"; i++) sim.advance(0.05);
  assert.equal(sim.recover(), true);
  sim.advance(0.05);
  const interruptedPose = sim.readPose(), interruptedVelocity = sim.readVelocity();
  assert.equal(sim.enterRagdoll(), true);
  assert.deepEqual(sim.readPose(), interruptedPose);
  assert.deepEqual(sim.readVelocity(), interruptedVelocity);
  assert.equal(sim.settlement, "moving");
});

test("malformed samples are transactional and extreme drift resets the transient state", () => {
  const sim = new CosmeticPhysics(model);
  const initial = sim.readPose(), invalid = initial.slice();
  invalid[10] = NaN;
  assert.throws(() => sim.setPosedPose(invalid), RangeError);
  assert.throws(() => sim.setPosedPose(initial, 0), RangeError);
  assert.throws(() => sim.readPose(new Float32Array(3)), RangeError);
  assert.deepEqual(sim.readPose(), initial);
  const edge = initial.map((value, i) => i % 3 === 0 ? value + 511.7 : value);
  sim.setPosedPose(edge);
  sim.enterRagdoll({ x: 10, y: 0, angle: 0 });
  sim.advance(0.05);
  assert.equal(sim.numericalResets, 1);
  assert.equal(sim.lastHandoff, "numerical-reset");
  assert.equal(sim.mode, "posed");
  assert.deepEqual(sim.readPose(), initial);
});

test("tail-free profile uses 15 bodies, 14 joints and a stable reusable buffer", () => {
  const tailless = new KinematicModel(model.rig.parts.filter(part => part.id !== "tail"));
  const sim = new CosmeticPhysics(tailless);
  assert.equal(sim.partCount, 15);
  assert.equal(sim.jointCount, 14);
  const out = new Float32Array(45);
  sim.enterRagdoll();
  sim.advance(0.05);
  assert.equal(sim.readPose(out), out);
  assert.ok(out.every(Number.isFinite));
});

test("first timed sample and the first sample after a pause use the root fallback", () => {
  const first = model.forward({}, { x: 8, y: 3, angle: 0 });
  const second = model.forward({}, { x: -8, y: 3, angle: 0 });
  for (const pause of [false, true]) {
    const sim = new CosmeticPhysics(model);
    if (pause) {
      sim.setPosedPose(second);
      sim.setPosedPose(first, 0.05);
      sim.pause();
      sim.resume();
    }
    sim.setPosedPose(second, 0.05);
    assert.deepEqual(sim.readPose(), second);
    assert.ok(sim.readVelocity().every(value => value === 0));
    sim.enterRagdoll({ x: 1.25, y: 0, angle: 0 });
    near(sim.readVelocity()[0], 1.25);
  }
});

test("supported quiet seed settles without waiting out its timeout", () => {
  const sim = new CosmeticPhysics(model);
  sim.setPosedPose(model.pose("stand"));
  sim.enterRagdoll({ x: 1, y: 0.5, angle: 2 });
  for (let step = 0; step < 420 && sim.settlement === "moving"; step++) sim.advance(1 / 60);
  assert.equal(sim.settlement, "settled");
  near(bottom(sim.readPose()), 0);
  assert.ok(sim.jointError <= 0.018 && sim.angleError <= 0.06);
  assert.equal(sim.recover(), true);
});

test("45 launch cases settle and replay exactly across elapsed partitions", () => {
  for (const y of [0.8, 1.6, 3]) {
    for (const angle of [-2, -1, 0, 1, 2]) {
      for (const spin of [-4, 0, 4]) {
        const label = `y=${y} angle=${angle} spin=${spin}`;
        const launch = model.forward({}, { x: 0, y, angle });
        const create = () => {
          const engine = new CosmeticPhysics(model);
          engine.setPosedPose(launch);
          engine.enterRagdoll({ x: 1.5, y: 0, angle: spin });
          return engine;
        };
        const whole = create(), split = create();
        const wholePose = whole.readPose(), splitPose = split.readPose();
        for (let batch = 0; batch < 240 && whole.settlement === "moving"; batch++) {
          whole.advance(0.05);
          split.advance(0.025);
          split.advance(0.025);
          assert.deepEqual(whole.readPose(wholePose), split.readPose(splitPose), label);
          assert.equal(whole.settlement, split.settlement, label);
          assert.ok(whole.jointError < 0.06, label);
        }
        assert.equal(whole.numericalResets, 0, label);
        assert.equal(split.numericalResets, 0, label);
        assert.equal(whole.settlement, "settled", label);
      }
    }
  }
});

test("side-wall queries can reuse caller buffers without exposing solver scratch", () => {
  const bounds = [-2, 2];
  const sim = new CosmeticPhysics(model, { boundsX: bounds });
  const pose = sim.readPose();
  const buffer = [0, 0];
  assert.equal(sim.horizontalOffsetRange(pose, buffer), buffer);
  const own = sim.horizontalOffsetRange(pose);
  assert.deepEqual(own, buffer);
  const captured = [...own];
  const translated = pose.map((value, index) => index % 3 === 0 ? value + 0.5 : value);
  assert.equal(sim.setPosedPose(translated), true);
  assert.deepEqual(own, captured);
  assert.equal(sim.horizontalOffsetRange(translated, buffer), buffer);
  assert.notDeepEqual(buffer, captured);
  assert.equal(new CosmeticPhysics(model).horizontalOffsetRange(pose, buffer), null);
});
