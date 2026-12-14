const assert = require("node:assert/strict");
const test = require("node:test");
const { build } = require("esbuild");
const { resolve } = require("node:path");

let model, CosmeticInteraction, CosmeticPhysics, airborne;
const pose = () => new Float32Array(model.rig.parts.length * 3);
const read = interaction => interaction.readPose(pose());
const seed = { x: 1, y: 0, angle: 2 };

test.before(async () => {
  const { outputFiles } = await build({
    stdin: {
      resolveDir: resolve(__dirname, "../.."),
      contents: `
        export { KinematicModel } from "./src/core/experimental/limbs";
        export { CosmeticPhysics } from "./src/core/experimental/limbs/physics";
        export { CosmeticInteraction } from "./src/core/experimental/limbs/interaction";
      `,
    },
    bundle: true, format: "esm", write: false, target: "es2023",
  });
  const url = `data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString("base64")}`;
  const api = await import(url);
  CosmeticInteraction = api.CosmeticInteraction;
  CosmeticPhysics = api.CosmeticPhysics;
  model = new api.KinematicModel();
  airborne = model.forward({}, { x: 0, y: 1.28, angle: 0.4 });
});

test("grab translates all parts rigidly, blocks downward ground drag and cancels transactionally", () => {
  const interaction = new CosmeticInteraction(model);
  const initial = read(interaction);
  assert.equal(interaction.beginGrab(1), true);
  assert.equal(interaction.beginGrab(1), false);
  assert.equal(interaction.moveGrab(0.125, -1, 1.02), true);
  const moved = read(interaction);
  for (let i = 0; i < moved.length; i += 3) {
    assert.ok(Math.abs(moved[i] - initial[i] - 0.125) < 1e-6);
    assert.ok(Math.abs(moved[i + 1] - initial[i + 1]) < 1e-6);
    assert.equal(moved[i + 2], initial[i + 2]);
  }
  assert.equal(interaction.moveGrab(Infinity, 2, 1.03), false);
  assert.equal(interaction.moveGrab(1, 2, 1.01), false);
  assert.equal(interaction.releaseGrab(0), false);
  assert.equal(interaction.advance(10), null);
  assert.deepEqual(read(interaction), moved);
  assert.equal(interaction.cancelGrab(), true);
  assert.deepEqual(read(interaction), initial);
});

test("recent movement transfers velocity and stale release preserves the pose but drops momentum", () => {
  const recent = new CosmeticInteraction(model), stale = new CosmeticInteraction(model);
  for (const interaction of [recent, stale]) {
    assert.equal(interaction.beginGrab(0), true);
    assert.equal(interaction.moveGrab(0.12, 0.6, 0.03), true);
    assert.equal(interaction.needsStep, false);
  }
  const released = read(recent);
  assert.equal(recent.releaseGrab(0.04), true);
  assert.equal(stale.releaseGrab(0.5), true);
  assert.deepEqual(read(recent), released);
  assert.deepEqual(read(stale), released);
  recent.advance(0.016667);
  stale.advance(0.016667);
  assert.ok(read(recent)[0] > read(stale)[0] + 0.03);
  assert.ok(read(recent)[1] > read(stale)[1] + 0.1);
});

function drain(interaction) {
  let transition = null;
  let calls = 0;
  while (interaction.needsStep && calls++ < 245) {
    const next = interaction.advance(0.05);
    if (!next) continue;
    assert.equal(transition, null);
    transition = next;
  }
  assert.equal(interaction.needsStep, false);
  return transition;
}

test("discrete publication accepts exactly one settled and one recovered transition", () => {
  const interaction = new CosmeticInteraction(model);
  assert.equal(interaction.setPose(airborne), true);
  const buffer = pose();
  assert.equal(interaction.readPose(buffer), buffer);
  assert.equal(interaction.launch(seed), true);
  assert.equal(drain(interaction), "settled");
  for (let i = 0; i < 100; i++) assert.equal(interaction.advance(0.05), null);
  assert.equal(interaction.recover(), true);
  assert.equal(drain(interaction), "recovered");
  assert.equal(interaction.advance(0.05), null);
});

test("timeout and reset are distinct, and held timeout requires explicit recovery", () => {
  const timeout = new CosmeticInteraction(model, { settleTimeoutSteps: 1 });
  timeout.setPose(airborne);
  timeout.launch(seed);
  assert.equal(drain(timeout), "timed-out");
  assert.equal(timeout.recover(), false);
  assert.equal(timeout.advance(1), null);
  assert.equal(timeout.recover(true), true);
  assert.equal(drain(timeout), "recovered");
  const reset = new CosmeticInteraction(model);
  reset.setPose(read(reset).map((value, i) => i % 3 === 0 ? value + 511.7 : value));
  reset.launch({ x: 10, y: 0, angle: 0 });
  assert.equal(drain(reset), "numerical-reset");
  assert.equal(reset.advance(1), null);
  assert.equal(reset.recover(), false);
});

test("two launches and recoveries start fresh clocks across irregular frame intervals", () => {
  const interaction = new CosmeticInteraction(model, { settleTimeoutSteps: 1 });
  for (let episode = 0; episode < 2; episode++) {
    assert.equal(interaction.setPose(airborne), true);
    assert.equal(interaction.launch(seed), true);
    assert.equal(interaction.advance(0.008), null);
    assert.deepEqual(read(interaction), airborne);
    assert.equal(interaction.advance(0.017), "timed-out");
    const held = read(interaction);
    assert.equal(interaction.advance(0.041), null);
    assert.equal(interaction.recover(true), true);
    assert.equal(interaction.advance(0.0085), null);
    assert.deepEqual(read(interaction), held);
    assert.equal(interaction.advance(0.009), null);
    assert.notDeepEqual(read(interaction), held);
    for (let i = 0; i < 38; i++) {
      assert.equal(interaction.advance(i % 2 === 0 ? 0.02 : 0.0135), i === 37 ? "recovered" : null);
    }
    assert.equal(interaction.advance(2), null);
  }
});

test("a below-floor posed fixture is left intact until the solver takes ownership", () => {
  const interaction = new CosmeticInteraction(model);
  const below = model.pose("stand").map((value, i) => i % 3 === 1 ? value - 0.25 : value);
  assert.equal(interaction.setPose(below), true);
  assert.equal(interaction.beginGrab(0), true);
  assert.equal(interaction.moveGrab(0, -1, 0.02), true);
  assert.deepEqual(read(interaction), below);
  assert.equal(interaction.cancelGrab(), true);
  assert.deepEqual(read(interaction), below);
});

function horizontalEdges(values) {
  let left = Infinity, right = -Infinity;
  for (const [i, part] of model.rig.parts.entries()) {
    const [x, , angle] = values.subarray(i * 3, i * 3 + 3);
    const extent = (Math.abs(Math.cos(angle)) * part.width + Math.abs(Math.sin(angle)) * part.length) / 2;
    left = Math.min(left, x - extent);
    right = Math.max(right, x + extent);
  }
  return [left, right];
}

test("high-speed throws stay inside both walls through recovery", () => {
  const walls = [-1.75, 2.25];
  for (const direction of [-1, 1]) {
    const interaction = new CosmeticInteraction(model, { boundsX: walls });
    const check = () => {
      const [left, right] = horizontalEdges(read(interaction));
      assert.ok(left >= walls[0] - 1e-5 && right <= walls[1] + 1e-5);
    };
    assert.equal(interaction.launch({ x: direction * 10, y: 3, angle: direction * 5 }), true);
    let transition;
    let hitWall = false;
    for (let i = 0; interaction.needsStep && i < 725; i++) {
      transition = interaction.advance(0.016667) ?? transition;
      check();
      const edge = horizontalEdges(read(interaction))[direction === -1 ? 0 : 1];
      hitWall ||= Math.abs(edge - walls[direction === -1 ? 0 : 1]) < 1e-5;
    }
    assert.equal(hitWall, true);
    assert.ok(transition === "settled" || transition === "timed-out");
    assert.equal(interaction.recover(true), true);
    for (let i = 0; i < 39; i++) {
      assert.equal(interaction.advance(0.016667), i === 38 ? "recovered" : null);
      check();
    }
  }
});

test("wall-clamped drag preserves the pose and rejects outside posed input transactionally", () => {
  const interaction = new CosmeticInteraction(model, { boundsX: [-1, 1.5] });
  const initial = read(interaction);
  assert.equal(interaction.setPose(initial.map((value, i) => i % 3 === 0 ? value + 4 : value)), false);
  assert.deepEqual(read(interaction), initial);
  assert.equal(interaction.beginGrab(0), true);
  assert.equal(interaction.moveGrab(16, 0, 0.05), true);
  const moved = read(interaction);
  assert.ok(Math.abs(horizontalEdges(moved)[1] - 1.5) < 1e-5);
  for (let i = 0; i < moved.length; i += 3) {
    assert.ok(Math.abs((moved[i] - initial[i]) - (moved[0] - initial[0])) < 1e-5);
    assert.equal(moved[i + 1], initial[i + 1]);
    assert.equal(moved[i + 2], initial[i + 2]);
  }
  assert.equal(interaction.cancelGrab(), true);
  assert.deepEqual(read(interaction), initial);
});

test("walls reject invalid spans and can start the standing pose away from zero", () => {
  for (const walls of [[1, 1], [0, Infinity], [0, 0.001]]) {
    assert.throws(() => new CosmeticInteraction(model, { boundsX: walls }), RangeError);
  }
  const interaction = new CosmeticInteraction(model, { boundsX: [2, 4] });
  const [left, right] = horizontalEdges(read(interaction));
  assert.ok(left >= 2 - 1e-5 && right <= 4 + 1e-5);
});

test("alternating throws reuse one bounded interaction and reject inputs during recovery", t => {
  const walls = [-2.5, 2.5];
  const interaction = new CosmeticInteraction(model, { boundsX: walls });
  const buffer = pose();
  const check = () => {
    const [left, right] = horizontalEdges(interaction.readPose(buffer));
    assert.ok(left >= walls[0] - 1e-5 && right <= walls[1] + 1e-5);
  };
  const advance = t.mock.method(CosmeticPhysics.prototype, "advance");
  let clock = 0;
  for (const direction of [1, -1, 1, -1]) {
    const before = advance.mock.callCount();
    assert.equal(interaction.beginGrab(clock), true);
    assert.equal(interaction.moveGrab(direction * 16, 0.6, clock + 0.05), true);
    check();
    assert.equal(interaction.advance(1), null);
    assert.equal(advance.mock.callCount(), before);
    assert.equal(interaction.releaseGrab(clock + 0.05), true);
    let stop = null;
    while (interaction.needsStep) {
      assert.ok(advance.mock.callCount() - before < 725, "ragdoll must terminate");
      stop = interaction.advance(0.016667) ?? stop;
      check();
    }
    assert.ok(stop === "settled" || stop === "timed-out");
    const held = advance.mock.callCount();
    for (let i = 0; i < 100; i++) assert.equal(interaction.advance(0.1), null);
    assert.equal(advance.mock.callCount(), held);

    assert.equal(interaction.recover(stop === "timed-out"), true);
    assert.equal(interaction.advance(0.02), null);
    const recovering = interaction.readPose(buffer).slice();
    assert.equal(interaction.beginGrab(clock + 1), false);
    assert.equal(interaction.setPose(airborne), false);
    assert.equal(interaction.launch(seed), false);
    assert.equal(interaction.cancelGrab(), false);
    assert.equal(interaction.recover(true), false);
    assert.deepEqual(interaction.readPose(buffer), recovering);
    let handoff = null;
    while (interaction.needsStep) {
      assert.ok(advance.mock.callCount() - held < 40, "recovery must terminate");
      handoff = interaction.advance(0.016667) ?? handoff;
      check();
    }
    assert.equal(handoff, "recovered");
    assert.equal(interaction.advance(0.05), null);
    clock += 2;
  }
});
