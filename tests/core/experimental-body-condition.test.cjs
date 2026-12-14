const { test, before } = require("node:test");
const assert = require("node:assert/strict");
const { build } = require("esbuild");
const { resolve } = require("node:path");
let api;
before(async () => {
  const { outputFiles } = await build({ stdin: {
    contents: 'export * from "./src/core/experimental/limbs/condition"; export { PART_IDS } from "./src/core/experimental/limbs";',
    resolveDir: resolve(__dirname, "../.."),
  }, bundle: true, write: false, format:"esm", target:"es2023" });
  api = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString("base64")}`);
});

test("synthetic per-part state validates atomically and does not leak mutable references", () => {
  const body = new api.ExperimentalBodyCondition();
  for (const id of api.PART_IDS) assert.equal(body.readPart(id).integrity, 1);
  body.setPart("leftShin",{integrity:0.4,pain:0.8,bleed:0.7,impairment:0.5});
  const old = body.readPart("leftShin");
  assert.throws(() => body.setPart("leftShin",{integrity:0.9,pain:Infinity}),RangeError);
  assert.throws(() => body.setPart("unknown",{}),RangeError);
  assert.deepEqual(old,body.readPart("leftShin"));
  old.pain = 1;
  assert.equal(body.readPart("leftShin").pain,0.8);
  assert.ok(body.summarize().legMobility < 1);
  assert.equal(body.readPart("leftHand").integrity,1);
});

test("recovery is deterministic across partitions and remains bounded over long runs", () => {
  const a = new api.ExperimentalBodyCondition(), b = new api.ExperimentalBodyCondition();
  for (const model of [a,b]) model.setPart("head",{integrity:0,pain:1,bleed:1,impairment:1});
  for (let i=0;i<40;i++) {
    a.advance(300);
    for (let j=0;j<3;j++) b.advance(100);
  }
  assert.deepEqual(a.summarize(), b.summarize());
  assert.deepEqual(a.readPart("head"),{id:"head",integrity:1,pain:0,bleed:0,impairment:0,mobility:1});
  assert.throws(() => a.advance(301),RangeError);
  assert.throws(() => a.advance(0.5),RangeError);
});
