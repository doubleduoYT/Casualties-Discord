const assert = require("node:assert/strict");
const { test, before } = require("node:test");
const { build } = require("esbuild");
const { resolve } = require("node:path");
const { getQuickJS } = require("quickjs-emscripten");

let api, contents;
before(async () => {
  contents = `
    export { KinematicModel } from "./src/core/experimental/limbs";
    export { SkeletalAnimator } from "./src/core/experimental/limbs/animation";
    export { ArticulatedCharacter } from "./src/core/experimental/limbs/character";
  `;
  const { outputFiles } = await build({ stdin: { contents, resolveDir: resolve(__dirname, "../..") },
    bundle: true, format: "esm", write: false, target: "es2023" });
  api = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString("base64")}`);
});

test("authored clips advance deterministically and keep the rotated body grounded", () => {
  const rig = new api.KinematicModel();
  for (const stance of ["stand", "sit", "rest", "sleep", "walk", "incapacitated"]) {
    const a = new api.SkeletalAnimator(rig), b = new api.SkeletalAnimator(rig);
    a.setStance(stance); b.setStance(stance);
    a.advance(0.4);
    for (let i = 0; i < 4; i++) b.advance(0.1);
    const pose = new Float32Array(48);
    assert.equal(a.sample(pose), pose);
    assert.deepEqual(pose, b.sample(new Float32Array(48)));
    const bottom = Math.min(...rig.rig.parts.map(({width,length}, i) => {
      const j = i * 3, angle = pose[j + 2];
      return pose[j + 1] - (Math.abs(Math.cos(angle)) * length + Math.abs(Math.sin(angle)) * width) * 0.5;
    }));
    assert.ok(Math.abs(bottom) < 1e-6);
  }
});

test("wake and reaction states finish while incapacitation overrides cosmetic reactions", () => {
  const actor = new api.ArticulatedCharacter(new api.KinematicModel());
  assert.equal(actor.advance(0), "pose");
  assert.equal(actor.needsTime, false);
  assert.equal(actor.setStance("sleep"), true);
  assert.equal(actor.advance(0), "pose");
  assert.equal(actor.react("eat"), false);
  actor.setStance("stand");
  assert.equal(actor.clip, "wake");
  assert.equal(actor.advance(0), "pose");
  assert.equal(actor.advance(0.65), "pose");
  for (const action of ["eat", "drink", "pet"]) {
    assert.equal(actor.react(action), true);
    assert.equal(actor.advance(0), "pose");
    assert.equal(actor.advance(0.1), null);
    assert.equal(actor.advance(1), action === "eat" ? null : "pose");
    actor.advance(0.2);
    assert.equal(actor.clip, "stand");
  }
  actor.setStance("incapacitated");
  assert.equal(actor.react("pet"), false);
  assert.equal(actor.advance(0), "pose");
  assert.equal(actor.needsTime, false);
});

test("continuous samples are paced; battery and reduced motion limit presentation", () => {
  const make = policy => new api.ArticulatedCharacter(new api.KinematicModel(), {}, policy);
  const counts = ["regular", "battery", "reduced"].map(kind => {
    const actor = make({mode:"continuous", hz:30, batterySaving:kind === "battery", reducedMotion:kind === "reduced"});
    actor.setStance("walk");
    let count = 0;
    for (let i = 0; i < 120; i++) if (actor.advance(1 / 120)) count++;
    return count;
  });
  assert.ok(counts[0] >= 29 && counts[0] <= 31);
  assert.ok(counts[1] >= 14 && counts[1] <= 16);
  assert.equal(counts[2], 1);
});

test("QuickJS discrete physics emits one timeout and one recovery with a continuous starting pose", async () => {
  const code = contents.replaceAll(/^    export /gm, "    import ") + `
    const actor = new ArticulatedCharacter(new KinematicModel(), { settleTimeoutSteps: 1 });
    actor.advance(0);
    const before = actor.readPose(new Float32Array(48));
    actor.launch({x:1,y:2,angle:0});
    const after = actor.readPose(new Float32Array(48));
    if (before.some((n,i)=>!Object.is(n,after[i]))) throw Error("launch snapped");
    const events = [];
    for(let i=0;i<4;i++){const e=actor.advance(1/60);if(e)events.push(e);}
    actor.recover(true);
    while(actor.needsTime){const e=actor.advance(1/60);if(e)events.push(e);}
    globalThis.output = events.join(",");
  `;
  const {outputFiles} = await build({stdin:{contents:code,resolveDir:resolve(__dirname,"../..")},bundle:true,write:false,format:"iife"});
  const vm = (await getQuickJS()).newContext();
  try {
    const h = vm.unwrapResult(vm.evalCode(outputFiles[0].text + "\noutput"));
    try { assert.equal(vm.dump(h), "timed-out,recovered"); } finally { h.dispose(); }
  } finally { vm.dispose(); }
});

test("viewport changes defer during a throw and reject invalid bounds before replacing state", () => {
  const actor = new api.ArticulatedCharacter(new api.KinematicModel());
  actor.advance(0);
  const before = actor.readPose(new Float32Array(48));
  assert.throws(() => actor.setViewportBounds([1, 1]), RangeError);
  assert.deepEqual(actor.readPose(new Float32Array(48)), before);
  assert.equal(actor.setViewportBounds([2, 5]), true);
  assert.equal(actor.advance(0), "pose");
  const positioned = actor.readPose(new Float32Array(48));
  assert.ok(positioned[0] > 2);
  assert.equal(actor.launch({x:1,y:2,angle:0}), true);
  assert.equal(actor.setViewportBounds([-2, 2]), false);
  assert.deepEqual(actor.readPose(new Float32Array(48)), positioned);
});

test("a finishing incapacitation blend publishes the final hold even below a presentation period", () => {
  const model = new api.KinematicModel();
  const actor = new api.ArticulatedCharacter(model, {}, { mode: "continuous", hz: 1 });
  actor.advance(0);
  actor.setStance("incapacitated");
  assert.equal(actor.advance(0), "pose");
  assert.equal(actor.advance(0.18), "pose");
  const held = new api.SkeletalAnimator(model);
  held.setHeldPose(true);
  held.setStance("incapacitated");
  assert.deepEqual(actor.readPose(new Float32Array(48)), held.sample(new Float32Array(48)));
  assert.equal(actor.needsTime, false);
});

test("ragdoll handback publishes exactly once and then reconciles the latest held stance", () => {
  const model = new api.KinematicModel();
  for (const target of ["sleep", "rest", "incapacitated"]) {
    const actor = new api.ArticulatedCharacter(model, { settleTimeoutSteps: 1 });
    actor.setStance("rest");
    actor.advance(0);
    actor.launch({x:0,y:2,angle:0});
    actor.setStance(target);
    assert.equal(actor.advance(0.017), "timed-out");
    actor.recover(true);
    const publications = [];
    for (let i = 0; i < 60 && actor.needsTime; i++) {
      const event = actor.advance(0.017);
      if (event) publications.push(event);
    }
    assert.deepEqual(publications, ["recovered", "pose"]);
    const expected = new api.SkeletalAnimator(model);
    expected.setHeldPose(true);
    expected.setStance(target);
    const actual = actor.readPose(new Float32Array(48));
    assert.deepEqual(actual, expected.sample(new Float32Array(48), actual[0]));
    assert.equal(actor.advance(1), null);
  }
});

test("narrow viewports publish a grounded fallback once and resume when geometry fits", () => {
  const model = new api.KinematicModel();
  const actor = new api.ArticulatedCharacter(model, {boundsX:[-0.3,0.3]});
  actor.advance(0);
  const stand = actor.readPose(new Float32Array(48));
  actor.setStance("sleep");
  assert.equal(actor.advance(0), "pose");
  assert.equal(actor.usingViewportFallback, true);
  assert.ok(actor.readPose(new Float32Array(48)).every((v, i) => Math.abs(v - stand[i]) < 1e-6));
  assert.equal(actor.advance(1), null);
  assert.equal(actor.setViewportBounds([-2,2]), true);
  assert.equal(actor.advance(0), "pose");
  assert.equal(actor.usingViewportFallback, false);
  assert.notDeepEqual(actor.readPose(new Float32Array(48)), stand);
});

test("incapacitation has its own recovery clip and a different silhouette from sleep", () => {
  const model = new api.KinematicModel();
  const actor = new api.ArticulatedCharacter(model);
  const sample = () => actor.readPose(new Float32Array(48));
  actor.setStance("sleep"); actor.advance(0);
  const sleep = sample();
  actor.setStance("incapacitated"); actor.advance(0);
  assert.notDeepEqual(sample(), sleep);
  actor.setStance("stand");
  assert.equal(actor.clip, "rise");
  assert.equal(actor.advance(0), "pose");
  assert.equal(actor.advance(0.9), "pose");
  assert.equal(actor.clip, "stand");
  assert.equal(actor.advance(1), null);
});

test("a wall-triggered numerical reset is emitted once before stance reconciliation", () => {
  const actor = new api.ArticulatedCharacter(new api.KinematicModel(), { boundsX: [-0.22, 0.22] });
  actor.advance(0);
  actor.launch({x:0,y:2,angle:18});
  actor.setStance("sleep");
  const events = [];
  for (let i = 0; actor.needsTime && i < 725; i++) {
    const event = actor.advance(0.017);
    if (event) events.push(event);
  }
  assert.deepEqual(events, ["numerical-reset", "pose"]);
  assert.equal(actor.usingViewportFallback, true);
  assert.equal(actor.advance(0.1), null);
});
