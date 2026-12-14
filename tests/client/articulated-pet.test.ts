/**
 * LIMB-RENDER-003 experimental articulated pet. Pure pose checks plus the
 * fake host's "sunbird" mode (mounts applied later, find/onNode blind).
 * Fake host only; NOT a device test.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { MockSimulation, mockSave } from "../../src/client/dev-mocks/mockSimulation";
import { createPreviewProvider } from "../../src/client/dev-mocks/previewProvider";
import { present } from "../../src/client/presentation/mapper";
import { ARTICULATED_POSE_NAMES, ArticulatedPoseLibrary, articulatedPoseFor, FACE_ART, FACE_NAMES, lowestEdge } from "../../src/client/render/articulatedPoses";
import { articulatedFrame } from "../../src/client/render/limbArt";
import { SkeletalAnimator } from "../../src/core/experimental/limbs/animation";
import { presentPose } from "../../src/client/render/limbPresentation";
import { SimulationHost } from "../../src/client/sim/simulationHost";
import { SpriteLibrary } from "../../src/client/sprites/library";
import { ARTICULATED_SCALE, ArticulatedPicture, ASSUMED_MIN_WIDTH, STROLL } from "../../src/phoenix/articulatedPet";
import { startPlugin } from "../../src/phoenix/plugin";
import { StaticPetView, type StaticPetConfig } from "../../src/phoenix/staticPet";
import { createFakePhoenix } from "./fakes/fakePhoenix";

const CFG: StaticPetConfig = { size: 72, opacity: 1, edgeOffset: 120, x: 100, visible: true, palette: "slate", placement: "bottom" };

const snap = (over: Parameters<typeof mockSave>[0] = {}) => {
  const m = new MockSimulation();
  m.load(mockSave(over));
  return present(m.snapshot());
};

describe("articulated poses (pure)", () => {
  const lib = new ArticulatedPoseLibrary();

  it("builds every pose × face grounded on the floor, finite, and cached", () => {
    for (const p of ARTICULATED_POSE_NAMES)
      for (const f of FACE_NAMES) {
        const buf = lib.get(p, f);
        expect(buf.every(Number.isFinite)).toBe(true);
        expect(Math.abs(lowestEdge(lib.model, buf))).toBeLessThan(1e-5);
        expect(lib.get(p, f)).toBe(buf); // cached: same buffer, no allocation
      }
    expect(lib.cachedPoses).toBe(ARTICULATED_POSE_NAMES.length * FACE_NAMES.length);
  });

  it("every pose is distinct, and stand/rest/sleep match the core's canonical presets", () => {
    const keys = ARTICULATED_POSE_NAMES.map((p) => Array.from(lib.get(p), (v) => v.toFixed(3)).join(","));
    expect(new Set(keys).size).toBe(ARTICULATED_POSE_NAMES.length);
    for (const p of ["stand", "rest", "sleep"] as const) {
      const animator = new SkeletalAnimator(lib.model);
      animator.setHeldPose(true);
      animator.setStance(p);
      const core = animator.sample(new Float32Array(48));
      lib.get(p).forEach((v, i) => expect(v).toBeCloseTo(core[i], 5));
    }
  });

  it("expressions move the head and change the face art, nothing else", () => {
    const head = lib.model.rig.parts.findIndex((p) => p.id === "head");
    const torso = lib.model.rig.parts.findIndex((p) => p.id === "lowerTorso");
    const n = lib.get("stand", "normal"), happy = lib.get("stand", "happy"), sad = lib.get("stand", "sad");
    expect(happy[head * 3 + 2]).toBeGreaterThan(n[head * 3 + 2]); // looks up
    expect(sad[head * 3 + 2]).toBeLessThan(n[head * 3 + 2]); // looks down
    expect(happy[torso * 3 + 2]).toBe(n[torso * 3 + 2]);
    const faces = new Set(FACE_NAMES.map((f) => JSON.stringify(FACE_ART[f].head.details)));
    expect(faces.size).toBe(FACE_NAMES.length);
    for (const f of FACE_NAMES) expect(FACE_ART[f].leftShin).toBe(FACE_ART.normal.leftShin);
  });

  it("maps survival state and reactions to poses; conditions beat reactions", () => {
    expect(articulatedPoseFor(snap({ stats: { happiness: 50 } }), null)).toEqual({ pose: "stand", face: "normal", opacity: 1 });
    expect(articulatedPoseFor(snap({ stats: { happiness: 90 } }), null).face).toBe("happy");
    expect(articulatedPoseFor(snap({ stats: { energy: 10 } }), null)).toMatchObject({ pose: "rest", face: "tired" });
    expect(articulatedPoseFor(snap({ stats: { health: 10 } }), null)).toMatchObject({ pose: "sit", face: "hurt" });
    expect(articulatedPoseFor(snap({ condition: "sleeping" }), "eat")).toMatchObject({ pose: "sleep", face: "sleep" });
    expect(articulatedPoseFor(snap({ condition: "incapacitated" }), "pet")).toMatchObject({ pose: "incapacitated", face: "hurt" });
    expect(articulatedPoseFor(snap({ condition: "dead" }), null)).toMatchObject({ pose: "incapacitated", opacity: 0.55 });
    expect(articulatedPoseFor(snap(), "eat").pose).toBe("eat");
    expect(articulatedPoseFor(snap(), "drink").pose).toBe("drink");
    expect(articulatedPoseFor(snap(), "pet").pose).toBe("pet");
    expect(articulatedPoseFor(snap(), "recover").pose).toBe("recover");
    expect(articulatedPoseFor(snap(), "walk").pose).toBe("walk");
  });

  it("every pose, face and facing fits the legacy size × size box with its floor on the box bottom", () => {
    for (const size of [40, 72, 128]) {
      const px = size * ARTICULATED_SCALE;
      for (const p of ARTICULATED_POSE_NAMES)
        for (const f of FACE_NAMES)
          for (const facing of ["right", "left"] as const) {
            const items = presentPose(lib.model.rig, lib.get(p, f), { facing, pxPerUnit: px, originX: size / 2, originY: size });
            const b = articulatedFrame(items, { facing, pxPerUnit: px, floorY: size, ground: "align" }, FACE_ART[f]).bounds;
            expect(b.left).toBeGreaterThanOrEqual(-1e-6);
            expect(b.right).toBeLessThanOrEqual(size + 1e-6);
            expect(b.top).toBeGreaterThanOrEqual(-1e-6);
            expect(b.bottom).toBeCloseTo(size, 6);
          }
    }
  });
});

function setup(o: { stroll?: boolean; width?: number | null; random?: () => number; over?: Partial<StaticPetConfig>; save?: Parameters<typeof mockSave>[0] } = {}) {
  const fake = createFakePhoenix({ mirror: "sunbird" });
  const mock = new MockSimulation();
  if (o.save) mock.load(mockSave(o.save));
  const sim = new SimulationHost(mock);
  let t = 1_000_000;
  let taps = 0;
  let stroll = o.stroll ?? false;
  let width: number | null = o.width === undefined ? 412 : o.width;
  const picture = new ArticulatedPicture({ idPrefix: "cdx.t.", strollEnabled: () => stroll, viewportWidth: () => width, random: o.random ?? (() => 0) });
  const library = new SpriteLibrary(2);
  const view = new StaticPetView(fake.px, sim, library, { idPrefix: "cdx.t.", label: "pet.body", onTap: () => taps++, now: () => t, picture }, { ...CFG, ...o.over });
  view.tick();
  fake.flushMounts();
  return {
    fake, sim, view, picture, library,
    advance(ms: number) {
      t += ms;
      view.tick();
      fake.flushMounts();
    },
    setStroll: (v: boolean) => (stroll = v),
    setWidth: (v: number | null) => (width = v),
    taps: () => taps,
    container: () => fake.mountedNodes().find((n) => n.props.accessibilityId === "cdx.t.articulated.pet"),
    limbs: () => fake.mountedNodes().find((n) => n.props.accessibilityId === "cdx.t.limbs"),
  };
}

describe("ArticulatedPicture in the StaticPetView lifecycle (fake host)", () => {
  it("mounts one articulated character in the legacy box, never the sprite; software rotation emits no native rotation", () => {
    const s = setup();
    const c = s.container()!;
    expect(c).toBeDefined();
    expect(c.props).toMatchObject({ width: 72, height: 72, translateX: 100, translateY: -120, gravity: "bottom|start" });
    // only small part images (software-rotated parts), never sprite atlases or frames, never a rotation prop
    expect(s.fake.mountedNodes().some((n) => n.props.rotation !== undefined)).toBe(false);
    for (const n of s.fake.mountedNodes().filter((m) => m.kind === "image")) expect(Number(n.props.width)).toBeLessThan(72);
    expect(s.fake.mountedNodes().some((n) => String(n.props.accessibilityId).endsWith("static.pet"))).toBe(false);
    // container + limbs container + 16 parts + details: within the ≈ 35-node budget the #27 diagnostic covers
    const n = s.fake.mountedNodes().length;
    expect(n).toBeGreaterThan(18);
    expect(n).toBeLessThanOrEqual(36);
    expect(s.view.pictureId).toBe("articulated.pet");
    expect(s.view.currentKey).toMatch(/^art\|stand\|\w+\|1\|right\|0\|raster\|-\|72\|/);
    expect(s.picture.stats.renders).toBe(1);
  });

  it("taps reach the plugin through the container's onPress", () => {
    const s = setup();
    s.fake.pressMounted(s.container()!.id);
    expect(s.taps()).toBe(1);
  });

  it("state changes remount once each, through the same throttle; no remount while nothing discrete changes", () => {
    const s = setup();
    for (let i = 0; i < 10; i++) s.advance(500);
    expect(s.view.stats.mounts).toBe(1);
    s.view.react("eat");
    s.advance(1100);
    expect(s.view.currentKey).toMatch(/^art\|eat\|eat\|/);
    expect(s.fake.mountedNodes().filter((n) => n.props.accessibilityId === "cdx.t.articulated.pet")).toHaveLength(1);
    s.advance(3000);
    expect(s.view.currentKey).toMatch(/^art\|stand\|/);
    expect(s.view.stats.mounts).toBe(3);
  });

  it("a discrete stroll: one walk picture per step, then stand; turns at the range edge; never continuous", () => {
    const s = setup({ stroll: true });
    const steps = Math.round(STROLL.range / STROLL.step);
    const dxs: number[] = [];
    const facings: string[] = [];
    // setup() already armed the first gap; each iteration is one step or one turn.
    for (let i = 0; i < steps + 2; i++) {
      s.advance(STROLL.minGapMs);
      if (s.view.currentKey?.startsWith("art|walk|")) {
        dxs.push(Number(s.container()!.props.translateX) - 100);
        facings.push(s.picture.currentFacing);
        s.advance(STROLL.walkMs + 10);
        expect(s.view.currentKey).toMatch(/^art\|stand\|/);
      }
    }
    // steps out to the range edge, one turn (no step), then back
    expect(dxs).toEqual([25, 50, 76, 101, 76]);
    expect(facings).toEqual(["right", "right", "right", "right", "left"]);
    expect(s.picture.stats.turns).toBe(1);
    expect(s.picture.stats.steps).toBe(steps + 1);
    // ≤ 2 remounts per step plus one per turn: no per-frame or per-physics-step remount.
    expect(s.view.stats.mounts).toBeLessThanOrEqual(1 + 2 * (steps + 1) + 1);
  });

  it("stroll stays off when disabled, while asleep, and during reactions", () => {
    const off = setup({ stroll: false });
    for (let i = 0; i < 5; i++) off.advance(STROLL.minGapMs + STROLL.spanGapMs);
    expect(off.picture.stats.steps).toBe(0);
    const asleep = setup({ stroll: true, save: { condition: "sleeping" } });
    for (let i = 0; i < 5; i++) asleep.advance(STROLL.minGapMs + STROLL.spanGapMs);
    expect(asleep.picture.stats.steps).toBe(0);
    expect(asleep.view.currentKey).toMatch(/^art\|sleep\|sleep\|/);
  });

  it("autonomous movement is disabled while the viewport width is unknown", () => {
    const s = setup({ stroll: true, width: null });
    for (let i = 0; i < 10; i++) s.advance(STROLL.minGapMs + STROLL.spanGapMs);
    expect(s.picture.stats.steps + s.picture.stats.turns).toBe(0);
    expect(s.view.stats.mounts).toBe(1);
  });

  it("keeps the whole box inside the screen: unknown width uses the safe minimum; large sizes, edge placements, width changes", () => {
    const left = (s: ReturnType<typeof setup>) => Number(s.container()!.props.translateX);
    const right = (s: ReturnType<typeof setup>) => left(s) + Number(s.container()!.props.width);
    // unknown width: clamp into ASSUMED_MIN_WIDTH
    const a = setup({ width: null, over: { x: 300, size: 128 } });
    expect(right(a)).toBe(ASSUMED_MIN_WIDTH);
    expect(left(a)).toBe(ASSUMED_MIN_WIDTH - 128);
    // known narrow width
    const b = setup({ width: 360, over: { x: 320, size: 72 } });
    expect(right(b)).toBeLessThanOrEqual(360);
    // wider than the screen: pinned to the left edge, never negative
    const c = setup({ width: 100, over: { x: 50, size: 128 } });
    expect(left(c)).toBe(0);
    // a width change re-clamps with one remount
    const d = setup({ width: 412, over: { x: 300, size: 96 } });
    expect(right(d)).toBe(396);
    d.setWidth(360);
    d.advance(1100);
    expect(right(d)).toBe(360);
    expect(d.view.stats.mounts).toBe(2);
    // the stroll never carries it past the right edge
    const e = setup({ stroll: true, width: 260, over: { x: 100, size: 72 } });
    for (let i = 0; i < 12; i++) e.advance(STROLL.minGapMs + STROLL.walkMs + 10);
    for (const n of e.fake.mountedNodes().filter((m) => m.props.accessibilityId === "cdx.t.articulated.pet")) expect(Number(n.props.translateX) + 72).toBeLessThanOrEqual(260);
  });

  it("never moves left of the screen edge", () => {
    const s = setup({ stroll: true, over: { x: 0 } });
    s.picture["facing"] = "left";
    for (let i = 0; i < 8; i++) s.advance(STROLL.minGapMs);
    for (const n of s.fake.mountedNodes().filter((m) => m.props.accessibilityId === "cdx.t.articulated.pet")) expect(Number(n.props.translateX)).toBeGreaterThanOrEqual(0);
  });

  it("left facing mirrors the geometry", () => {
    const s = setup();
    const right = s.fake.mountedNodes().map((n) => n.props.translateX);
    s.picture["facing"] = "left";
    s.advance(1100);
    const left = s.fake.mountedNodes().map((n) => n.props.translateX);
    expect(s.view.currentKey).toMatch(/\|left\|/);
    expect(left).not.toEqual(right);
  });

  it("survives root loss and replacement, and dispose removes everything synchronously", () => {
    const s = setup();
    s.fake.setRootReady(false);
    s.advance(2100);
    expect(s.view.isMounted).toBe(false);
    s.fake.setRootReady(true);
    for (let i = 0; i < 6; i++) s.advance(1000);
    expect(s.view.isMounted).toBe(true);
    s.fake.replaceRoot(7);
    for (let i = 0; i < 4; i++) s.advance(1100);
    expect(s.view.mountedRoot).toBe(7);
    expect(s.fake.mountedNodes().filter((n) => n.props.accessibilityId === "cdx.t.articulated.pet")).toHaveLength(1);
    s.view.dispose();
    s.fake.flushMounts();
    expect(s.fake.mountedNodes()).toHaveLength(0);
  });
});

describe("plugin with renderMode=articulated (fake host, sunbird mode)", () => {
  afterEach(() => vi.useRealTimers());
  const later = async (fake: ReturnType<typeof createFakePhoenix>, ms: number) => {
    vi.setSystemTime(Date.now() + ms);
    await fake.wake();
    await fake.wake();
  };

  it("shows only the articulated character in normal use, reacts to eating, survives reloads and cleans up", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const fake = createFakePhoenix({ mirror: "sunbird", settings: { renderMode: "articulated" } });
    const h = startPlugin(fake.px, createPreviewProvider());
    await h.debug.ready;
    await later(fake, 100);
    const sp = h.debug.staticPet!;
    expect(sp.pictureId).toBe("articulated.pet");
    expect(sp.isMounted).toBe(true);
    const ids = fake.mountedNodes().map((n) => String(n.props.accessibilityId ?? ""));
    expect(ids.some((i) => i.endsWith("articulated.pet"))).toBe(true);
    expect(ids.some((i) => i.endsWith("static.pet"))).toBe(false);
    expect(fake.mountedNodes().some((n) => n.props.rotation !== undefined)).toBe(false);

    await h.debug.menus.run({ kind: "dispatch", action: { type: "feed", itemId: "oat-bar" } });
    await later(fake, 1100);
    expect(sp.currentKey).toMatch(/^art\|eat\|/);
    await later(fake, 3000);
    expect(sp.currentKey).not.toMatch(/^art\|eat\|/);

    await h.debug.menus.run({ kind: "dispatch", action: { type: "rest" } });
    await later(fake, 1100);
    expect(sp.currentKey).toMatch(/^art\|sleep\|/);
    h.stop();
    expect(fake.nodes.size).toBe(0);

    const again = createFakePhoenix({ mirror: "sunbird", settings: { renderMode: "articulated" } });
    for (const [k, v] of fake.store) again.px.storage.set(k, v);
    const h2 = startPlugin(again.px, createPreviewProvider());
    expect((await h2.debug.ready).kind).toBe("restored");
    await later(again, 100);
    expect(h2.debug.staticPet!.currentKey).toMatch(/^art\|sleep\|/);
    expect(h2.debug.staticPet!.stats.mounts).toBe(1);
    h2.stop();
  });

  it("mode switch / reload with a remover that throws on unload: unload never throws, the failure is logged, and the new instance draws one pet of its own", async () => {
    const fake = createFakePhoenix({ mirror: "sunbird", settings: { renderMode: "articulated" } });
    const realMount = fake.px.ui.mount!;
    let failRemoves = true;
    fake.px.ui.mount = ((p: number | "root", n: never) => {
      const r = realMount(p, n);
      return () => {
        if (failRemoves) throw new Error("remove failed");
        r();
      };
    }) as typeof realMount;
    const h = startPlugin(fake.px, createPreviewProvider());
    await h.debug.ready;
    await later(fake, 100);
    expect(() => h.stop()).not.toThrow();
    expect(h.debug.staticPet!.stats.droppedRemovers).toBeGreaterThan(0);
    expect(fake.logs.some((l) => /remover failed during dispose/.test(l))).toBe(true);
    // The host may still show the old tree; a new plugin instance cannot see it
    // (documented limitation). It draws exactly one tree of its own.
    failRemoves = false;
    const again = createFakePhoenix({ mirror: "sunbird", settings: { renderMode: "static" } });
    for (const [k, v] of fake.store) again.px.storage.set(k, v);
    const h2 = startPlugin(again.px, createPreviewProvider());
    await h2.debug.ready;
    await later(again, 100);
    expect(again.mountedNodes().filter((n) => /\.pet$/.test(String(n.props.accessibilityId)))).toHaveLength(1);
    h2.stop();
  });

  it("the default stays the legacy sprite", async () => {
    const fake = createFakePhoenix({ mirror: "sunbird" });
    const h = startPlugin(fake.px, createPreviewProvider());
    await h.debug.ready;
    await fake.wake();
    expect(h.debug.staticPet!.pictureId).toBe("static.pet");
    h.stop();
  });
});
