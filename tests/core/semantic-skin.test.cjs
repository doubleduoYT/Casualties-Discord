const { test, before } = require("node:test");
const assert = require("node:assert/strict");
const { build } = require("esbuild");
const { resolve } = require("node:path");
const fixture = require("../../experiments/skin-mapping/example/skin.json");
let api;

before(async () => {
  const { outputFiles } = await build({
    stdin: { resolveDir: resolve(__dirname, "../.."), contents: `
      export * from "./src/core/experimental/skins/manifest";
      export { PART_IDS } from "./src/core/experimental/limbs";
    ` },
    bundle: true, format: "esm", write: false, target: "es2023",
  });
  api = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString("base64")}`);
});

test("the original pack maps every semantic ID and detaches its data", () => {
  const source = structuredClone(fixture);
  const skin = api.validateSkin(source);
  assert.deepEqual(Object.keys(skin.parts), [...api.PART_IDS]);
  for (const id of api.PART_IDS) {
    const transform = {};
    assert.equal(api.mapTexture(skin.parts[id].base, "right", 0, 0, 0, transform), transform);
    assert.ok(transform.left < 0 && transform.top > 0);
  }
  source.parts.head.base.right.width = 1;
  assert.notEqual(skin.parts.head.base.right.width, 1);
  assert.ok(Object.isFrozen(skin.parts.head.base.right));
});

test("pack-relative paths reject traversal, absolute paths and encoded or Windows paths", () => {
  for (const path of ["../x.png", "a/../x.png", "/x.png", "a//x.png", "./x.png", "a\\x.png", "a/%2e%2e/x.png", "C:x.png", "x.svg"]) {
    assert.throws(() => api.texturePath(path), RangeError);
  }
  assert.equal(api.texturePath("body/part_1.png"), "body/part_1.png");
});

test("resource limits and invalid references preserve the previous selection", () => {
  const active = new api.SkinSelection();
  const first = active.selectPack(fixture, p => fixture.textures.find(t => t.path === p));
  for (const change of [
    next => { next.version = 2; },
    next => { next.textures[0].pixelWidth = 1025; },
    next => { next.textures[0].byteLength = 2_000_001; },
    next => { next.textures = Array.from({length: 3}, (_, i) => ({path:`${i}.png`, pixelWidth:1024, pixelHeight:1024, byteLength:100})); },
    next => { next.parts.head.base.right.texture = "unknown.png"; },
    next => { next.parts.head.base.right.pivotY = NaN; },
    next => { next.parts.unknown = next.parts.head; },
    next => { next.textures.push({...next.textures[0],path:"TEAL.png"}); },
    next => { next.parts.head.decorations = Array(8).fill({}); },
  ]) {
    const next = structuredClone(fixture);
    change(next);
    assert.throws(() => active.select(next), RangeError);
    assert.equal(active.current, first);
  }
  assert.throws(() => active.selectPack(fixture, () => null), RangeError);
  assert.throws(() => active.selectPack(fixture, () => ({...fixture.textures[0], byteLength:1})), RangeError);
  assert.equal(active.current, first);
});

test("variant fallback, deterministic decoration ordering and authored left pivot", () => {
  const next = structuredClone(fixture);
  const head = next.parts.head;
  const image = head.base.right;
  head.expressions = { happy: { right: {...image,pivotX:0.25} } };
  head.conditions = { bruised: { right: {...image,pivotX:0.75}, left:{...image,pivotX:0.4} } };
  head.decorations = ["z","a"].map(id => ({ id, layer:1, x:0.1, y:0.2, appearance:head.base }));
  const data = api.validateSkin(next).parts.head;
  assert.deepEqual(data.decorations.map(d => d.id), ["a","z"]);
  assert.equal(api.resolveAppearance(data, "unknown", "unknown"), data.base);
  const happy = api.resolveAppearance(data, "happy", "unknown");
  const right = api.mapTexture(happy, "right", 1, 2, 0.37, {}, 0.1, 0.15);
  const left = api.mapTexture(happy, "left", 1, 2, 0.37, {}, 0.1, 0.15);
  assert.ok(Math.abs(left.x + right.x) < 1e-12);
  assert.ok(Math.abs(left.y - right.y) < 1e-12);
  assert.ok(Math.abs(left.left + right.right) < 1e-12);
  assert.equal(left.mirror, true);
  const bruised = api.resolveAppearance(data, "happy", "bruised");
  const authored = api.mapTexture(bruised, "left", 0, 0, 0, {});
  assert.equal(authored.mirror, false);
  assert.ok(Math.abs(authored.x - 0.1 * image.width) < 1e-12);
});
