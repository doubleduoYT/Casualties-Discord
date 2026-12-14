const { test, before } = require("node:test");
const assert = require("node:assert/strict");
const { build } = require("esbuild");
const { resolve } = require("node:path");
let api;
before(async () => {
  const { outputFiles } = await build({
    stdin: { resolveDir:resolve(__dirname,"../.."), contents:`
      export { CharacterTimeline } from "./src/core/experimental/limbs/timeline";
      export { ArticulatedCharacter } from "./src/core/experimental/limbs/character";
      export { KinematicModel } from "./src/core/experimental/limbs";
    ` }, bundle:true, write:false, format:"esm", target:"es2023",
  });
  api = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString("base64")}`);
});

test("idle publishes once, survival uses whole seconds, and background time is discarded", () => {
  const actor = new api.ArticulatedCharacter(new api.KinematicModel());
  const calls = [];
  const timeline = new api.CharacterTimeline(actor, seconds => calls.push(seconds));
  assert.equal(timeline.advance(0), "pose");
  assert.equal(timeline.needsCosmeticFrame, false);
  for (let i=0;i<4;i++) assert.equal(timeline.advance(0.25),null);
  assert.deepEqual(calls,[1]);
  actor.beginGrab(0); actor.moveGrab(1,0.5,0.05);
  timeline.advance(0.9);
  timeline.setSuspended(true);
  assert.equal(timeline.advance(60),null);
  assert.equal(actor.releaseGrab(0.1),false);
  timeline.setSuspended(false);
  assert.equal(timeline.advance(0.1),"pose");
  assert.deepEqual(calls,[1]);
  timeline.advance(0.9);
  assert.deepEqual(calls,[1,1]);
});

test("suspend clears substep carry without changing the active physics pose", () => {
  const actor = new api.ArticulatedCharacter(new api.KinematicModel(), {settleTimeoutSteps:1});
  const timeline = new api.CharacterTimeline(actor, () => {});
  timeline.advance(0);
  actor.launch({x:1,y:2,angle:0});
  const before = actor.readPose(new Float32Array(48));
  assert.equal(timeline.advance(0.01),null);
  timeline.setSuspended(true);
  timeline.advance(12);
  timeline.setSuspended(false);
  assert.equal(timeline.advance(0.01),null);
  assert.deepEqual(actor.readPose(new Float32Array(48)),before);
  assert.equal(timeline.advance(0.008),"timed-out");
});
