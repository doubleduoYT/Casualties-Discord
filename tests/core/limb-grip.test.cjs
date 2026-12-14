const assert = require("node:assert/strict");
const { test, before } = require("node:test");
const { build } = require("esbuild");
const { resolve } = require("node:path");
let api;
before(async () => {
  const { outputFiles } = await build({
    stdin: { resolveDir:resolve(__dirname,"../.."), contents:`
      export { CosmeticInteraction } from "./src/core/experimental/limbs/interaction";
      export { KinematicModel } from "./src/core/experimental/limbs";
    ` },bundle:true,write:false,format:"esm",target:"es2023",
  });
  api = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString("base64")}`);
});
const pose = actor => actor.readPose(new Float32Array(48));

test("off-center grip adds bounded spin while whole-body input keeps its legacy velocity", () => {
  const model = new api.KinematicModel();
  const root = new api.CosmeticInteraction(model), head = new api.CosmeticInteraction(model);
  assert.equal(head.beginGrab(0,"missing"),false);
  assert.equal(root.beginGrab(0),true);
  assert.equal(head.beginGrab(0,"head"),true);
  for (const actor of [root,head]) {
    assert.equal(actor.moveGrab(0.5,0.8,0.05),true);
    assert.equal(actor.releaseGrab(0.05),true);
  }
  assert.deepEqual(pose(root),pose(head));
  root.advance(0.017); head.advance(0.017);
  assert.ok(pose(head)[2]<pose(root)[2]-0.03);
  assert.ok(pose(head).every(Number.isFinite));
});

test("an explicit interruption preserves the recovery pose and never publishes a spurious handback", () => {
  const actor = new api.CosmeticInteraction(new api.KinematicModel(), {settleTimeoutSteps:1});
  actor.launch({x:1,y:2,angle:0});
  assert.equal(actor.advance(0.017),"timed-out");
  actor.recover(true);
  actor.advance(0.04);
  const before = pose(actor);
  assert.equal(actor.interruptRecovery(),true);
  assert.deepEqual(pose(actor),before);
  assert.equal(actor.interruptRecovery(),false);
  assert.equal(actor.advance(0.017),"timed-out");
  assert.equal(actor.advance(1),null);
});
