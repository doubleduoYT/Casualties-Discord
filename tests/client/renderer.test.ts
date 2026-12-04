import { describe, expect, it, vi } from "vitest";
import { PhoenixRenderer, PROP } from "../../src/phoenix/renderer";
import { SpriteLibrary } from "../../src/client/sprites/library";
import type { TouchInput } from "../../src/client/render/backend";
import { createFakePhoenix } from "./fakes/fakePhoenix";

function setup(opts: { onNode?: boolean } = {}) {
  const fake = createFakePhoenix({ onNode: opts.onNode });
  let clock = 1000;
  const r = new PhoenixRenderer(fake.px, {
    idPrefix: "cdx.t.",
    pixelate: true,
    fallbackBounds: { width: 360, height: 740 },
    now: () => clock,
  });
  const sprites = new SpriteLibrary(2).get({ palette: "slate" });
  return { fake, r, sprites, tick: (ms: number) => (clock += ms) };
}

describe("PhoenixRenderer", () => {
  it("mounts each sprite as a sprite-sized absolute clip container with an atlas image", () => {
    const { fake, r, sprites } = setup();
    r.createSprite({ atlas: sprites.body, layer: 20, interactive: true, label: "pet.body", width: 60, height: 60 });
    const c = fake.nodeByAid("cdx.t.s1")!;
    expect(c.kind).toBe("view");
    expect(c.parent).toBe("root");
    expect(c.props).toMatchObject({ absolute: true, clip: true, width: 60, height: 60, zIndex: 20, hidden: true });
    expect(c.props.on).toEqual(["press", "longPress", "pan", "drag"]);
    const img = fake.nodeByAid("cdx.t.s1.img")!;
    expect(img.kind).toBe("image");
    expect(String(img.props.uri)).toMatch(/^data:image\/png;base64,/);
    const ratio = 60 / sprites.body.frameWidth;
    expect(img.props.width).toBeCloseTo(sprites.body.width * ratio);
  });

  it("never covers the screen: probes are 1pt strips and non-interactive nodes opt out of touches", () => {
    const { fake, r, sprites } = setup();
    r.createSprite({ atlas: sprites.face, layer: 21, interactive: false, label: "pet.face" });
    const probes = [...fake.nodes.values()].filter((n) => String(n.props.accessibilityId).includes("probe"));
    expect(probes).toHaveLength(2);
    for (const p of probes) expect(p.props.width === 1 || p.props.height === 1).toBe(true);
    const face = fake.nodeByAid("cdx.t.s1")!;
    expect(face.props.on).toBeUndefined();
    expect(face.props.pointerEvents).toBe("none");
  });

  it("sends only changed props, and frames move the atlas instead of reloading it", () => {
    const { fake, r, sprites } = setup();
    const id = r.createSprite({ atlas: sprites.body, layer: 20, interactive: true, label: "b" });
    r.update(id, { x: 10, y: 20, frame: 0, visible: true });
    r.commit();
    const first = fake.updates.length;
    expect(first).toBeGreaterThan(0);
    r.update(id, { x: 10, y: 20, frame: 0, visible: true });
    r.commit();
    expect(fake.updates.length).toBe(first);
    r.update(id, { frame: 9 });
    r.commit();
    const last = fake.updates[fake.updates.length - 1];
    const img = fake.nodeByAid("cdx.t.s1.img")!;
    expect(last.node).toBe(img.id);
    expect(last.props).not.toHaveProperty("uri");
    expect(img.props.translateX).toBeCloseTo(-(9 % sprites.body.cols) * sprites.body.frameWidth);
    expect(img.props.translateY).toBeCloseTo(-Math.floor(9 / sprites.body.cols) * sprites.body.frameHeight);
    for (const u of fake.updates) for (const k of Object.keys(u.props)) expect(Object.values(PROP)).toContain(k);
  });

  it("finds node ids with find() when onNode is unavailable, queueing updates until then", () => {
    const { fake, r, sprites, tick } = setup({ onNode: false });
    const id = r.createSprite({ atlas: sprites.body, layer: 20, interactive: true, label: "b" });
    r.update(id, { x: 42, visible: true });
    tick(500);
    r.commit();
    expect(fake.nodeByAid("cdx.t.s1")!.props.translateX).toBe(42);
  });

  it("swaps the atlas uri on appearance change", () => {
    const { fake, r } = setup();
    const lib = new SpriteLibrary(2);
    const a = lib.get({ palette: "slate" });
    const b = lib.get({ palette: "moss" });
    const id = r.createSprite({ atlas: a.body, layer: 1, interactive: false, label: "b" });
    r.setAtlas(id, b.body);
    r.update(id, { visible: true });
    r.commit();
    expect(fake.nodeByAid("cdx.t.s1.img")!.props.uri).toBe(b.body.uri);
  });

  it("maps press, long press and pan gestures; drag becomes available once positions arrive", () => {
    const { fake, r, sprites, tick } = setup();
    const id = r.createSprite({ atlas: sprites.body, layer: 20, interactive: true, label: "b", width: 60, height: 60 });
    r.update(id, { x: 100, y: 500, visible: true });
    r.commit();
    const got: TouchInput[] = [];
    r.onTouch((t) => got.push(t));
    const node = fake.nodeByAid("cdx.t.s1")!.id;
    fake.emitView("press", node);
    fake.emitView("longPress", node);
    expect(got.map((g) => g.kind)).toEqual(["tap", "longPress"]);
    expect(r.capabilities.drag).toBe("none");
    fake.emitView("pan", node, { dx: 0, dy: 0 });
    expect(r.capabilities.drag).toBe("pointer");
    tick(16);
    fake.emitView("pan", node, { dx: 30, dy: -50 });
    tick(16);
    fake.emitView("pan", node, { dx: 40, dy: -60, state: "ended" });
    expect(got.slice(2).map((g) => g.kind)).toEqual(["dragStart", "dragMove", "dragMove", "dragEnd"]);
    expect(got[3]).toMatchObject({ x: 160, y: 480 });
    // unrelated nodes are ignored
    fake.emitView("press", 99999);
    expect(got.length).toBe(6);
  });

  it("ends a drag the platform never closed", () => {
    const { fake, r, sprites, tick } = setup();
    const id = r.createSprite({ atlas: sprites.body, layer: 20, interactive: true, label: "b" });
    const got: string[] = [];
    r.onTouch((t) => got.push(t.kind));
    fake.emitView("pan", fake.nodeByAid("cdx.t.s1")!.id, { touchX: 10, touchY: 10 });
    tick(400);
    r.commit();
    expect(got).toEqual(["dragStart", "dragEnd"]);
    void id;
  });

  it("reads screen bounds from layout probes and reports orientation changes", () => {
    const { fake, r } = setup();
    const seen: number[] = [];
    r.onBounds((b) => seen.push(b.width, b.height));
    expect(r.getBounds()).toEqual({ width: 360, height: 740 });
    fake.emitView("layout", fake.nodeByAid("cdx.t.probe.w")!.id, { width: 411, height: 1 });
    fake.emitView("layout", fake.nodeByAid("cdx.t.probe.h")!.id, { width: 1, height: 891 });
    expect(r.getBounds()).toEqual({ width: 411, height: 891 });
    fake.emitView("layout", fake.nodeByAid("cdx.t.probe.w")!.id, { width: 891 });
    fake.emitView("layout", fake.nodeByAid("cdx.t.probe.h")!.id, { height: 411 });
    expect(r.getBounds()).toEqual({ width: 891, height: 411 });
    expect(seen.length).toBeGreaterThanOrEqual(4);
  });

  it("dispose unmounts every node it created", () => {
    const { fake, r, sprites } = setup();
    for (let i = 0; i < 5; i++) r.createSprite({ atlas: sprites.fx, layer: 30, interactive: false, label: `fx${i}` });
    expect(fake.nodes.size).toBe(12);
    r.dispose();
    expect(fake.nodes.size).toBe(0);
    r.dispose();
  });

  it("refuses to start without the hooks permission", () => {
    const fake = createFakePhoenix({ hooks: false });
    expect(() => new PhoenixRenderer(fake.px, { idPrefix: "x.", pixelate: false, fallbackBounds: { width: 1, height: 1 } })).toThrow(/hooks/);
  });

  it("review R1: a failed update loses nothing; desired props and atlas reach the node after rebind", () => {
    const { fake, r, sprites, tick } = setup();
    const ember = new SpriteLibrary(2).get({ palette: "ember" });
    const id = r.createSprite({ atlas: sprites.body, layer: 20, interactive: true, label: "b", width: 60, height: 60 });
    r.update(id, { x: 10, y: 20, frame: 0, visible: true });
    r.commit();
    const img = fake.nodeByAid("cdx.t.s1.img")!;
    const realUpdate = fake.px.ui.update!;
    let failNext = true;
    const spy = vi.spyOn(fake.px.ui, "update").mockImplementation((node, props) => {
      if (failNext && node === img.id) {
        failNext = false;
        throw new Error("node gone");
      }
      realUpdate(node, props);
    });
    r.setAtlas(id, ember.body);
    r.update(id, { x: 50, opacity: 0.5 });
    r.commit(); // image update throws
    expect(img.props.uri).not.toBe(ember.body.uri);
    r.commit(); // unchanged desired state, id unknown: nothing sent yet
    tick(250);
    r.commit(); // id looked up again via find(); everything resent
    expect(fake.nodeByAid("cdx.t.s1.img")!.props.uri).toBe(ember.body.uri);
    const c = fake.nodeByAid("cdx.t.s1")!;
    expect(c.props.translateX).toBe(50);
    expect(c.props.opacity).toBe(0.5);
    spy.mockRestore();
  });

  it("review R2: rebinding drops the old node id; events for it are ignored", () => {
    const { fake, r, sprites } = setup();
    const touches: TouchInput[] = [];
    r.onTouch((t) => touches.push(t));
    const id = r.createSprite({ atlas: sprites.body, layer: 20, interactive: true, label: "b" });
    r.update(id, { x: 5, visible: true });
    r.commit();
    const oldId = fake.nodeByAid("cdx.t.s1")!.id;
    const newId = fake.recreateNode(oldId);
    fake.emitView("press", oldId, {}, null);
    expect(touches).toHaveLength(0);
    fake.emitView("press", newId);
    expect(touches).toHaveLength(1);
    // the replacement node receives the full desired state
    r.update(id, { x: 5 });
    r.commit();
    expect(fake.nodes.get(newId)!.props.translateX).toBe(5);
    expect(fake.nodes.get(newId)!.props.hidden).toBe(false);
  });
});
