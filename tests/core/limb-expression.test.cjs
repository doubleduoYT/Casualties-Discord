const { test, before } = require("node:test");
const assert = require("node:assert/strict");
const { build } = require("esbuild");
const { resolve } = require("node:path");
let api;
before(async () => {
  const { outputFiles } = await build({
    stdin:{ resolveDir:resolve(__dirname,"../.."), contents:`
      export { KinematicModel } from "./src/core/experimental/limbs";
      export { SkeletalAnimator } from "./src/core/experimental/limbs/animation";
      export { ArticulatedCharacter } from "./src/core/experimental/limbs/character";
    ` },bundle:true,format:"esm",write:false,target:"es2023",
  });
  api = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString("base64")}`);
});

test("head aim layers over idle deterministically and is absent from held sleeping poses", () => {
  const rig = new api.KinematicModel();
  const a = new api.SkeletalAnimator(rig), b = new api.SkeletalAnimator(rig), baseline = new api.SkeletalAnimator(rig);
  a.setHeadTarget(99); b.setHeadTarget(0.32);
  a.advance(0.09);
  b.advance(0.04); b.advance(0.05);
  baseline.advance(0.09);
  const sample = animator => animator.sample(new Float32Array(48));
  assert.deepEqual(sample(a),sample(b));
  assert.notDeepEqual(sample(a),sample(baseline));
  for (const animator of [a,baseline]) { animator.setHeldPose(true); animator.setStance("sleep"); }
  assert.deepEqual(sample(a),sample(baseline));
});

test("pain interrupts care, stance overrides it, and facing stays locked during physics", () => {
  const actor = new api.ArticulatedCharacter(new api.KinematicModel());
  actor.advance(0);
  assert.equal(actor.react("eat"),true);
  assert.equal(actor.react("pain"),true);
  assert.equal(actor.clip,"pain");
  assert.equal(actor.react("drink"),false);
  actor.setStance("exhausted");
  assert.equal(actor.clip,"exhausted");
  assert.equal(actor.setFacing("left"),true);
  assert.equal(actor.clip,"turn");
  assert.equal(actor.facing,"left");
  actor.advance(0);
  actor.launch({x:1,y:2,angle:0});
  assert.equal(actor.setFacing("right"),false);
  assert.equal(actor.facing,"left");
});
