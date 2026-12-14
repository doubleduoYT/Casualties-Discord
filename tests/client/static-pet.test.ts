/**
 * CLIENT-003 static fallback, on the fake host's "sunbird" mode (mounts
 * applied later, find/onNode blind, ids never learned). Fake host only; NOT a
 * device test.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { MockSimulation, mockSave } from "../../src/client/dev-mocks/mockSimulation";
import { createPreviewProvider } from "../../src/client/dev-mocks/previewProvider";
import { present } from "../../src/client/presentation/mapper";
import { layoutStaticPose, RemountThrottle, staticPoseFor } from "../../src/client/render/staticPose";
import { SimulationHost } from "../../src/client/sim/simulationHost";
import { SpriteLibrary } from "../../src/client/sprites/library";
import { PREVIEW_SAVE_KEY } from "../../src/client/sim/persistence";
import { startPlugin } from "../../src/phoenix/plugin";
import { StaticPetView, type StaticPetConfig } from "../../src/phoenix/staticPet";
import { createFakePhoenix } from "./fakes/fakePhoenix";

const CFG: StaticPetConfig = { size: 72, opacity: 1, edgeOffset: 120, x: 16, visible: true, palette: "slate", placement: "bottom" };

function setup(over: Partial<StaticPetConfig> = {}, fakeOpts: Parameters<typeof createFakePhoenix>[0] = {}) {
  const fake = createFakePhoenix({ mirror: "sunbird", ...fakeOpts });
  const sim = new SimulationHost(new MockSimulation());
  let t = 1_000_000;
  let taps = 0;
  const view = new StaticPetView(fake.px, sim, new SpriteLibrary(2), { idPrefix: "cdx.t.", label: "pet.body", onTap: () => taps++, now: () => t }, { ...CFG, ...over });
  view.tick(); // the plugin's first tick, after the save is loaded
  return {
    fake,
    sim,
    view,
    advance(ms: number) {
      t += ms;
      view.tick();
      fake.flushMounts();
    },
    taps: () => taps,
    container: () => fake.mountedNodes().find((n) => n.props.accessibilityId === "cdx.t.static.pet"),
  };
}

describe("static pose selection (pure)", () => {
  const snap = (over: Parameters<typeof mockSave>[0]) => {
    const m = new MockSimulation();
    m.load(mockSave(over));
    return present(m.snapshot());
  };
  it("maps discrete conditions to distinct still poses", () => {
    expect(staticPoseFor(snap({ stats: { happiness: 50 } }), null)).toMatchObject({ clip: "idle", face: "normal", opacity: 1 });
    expect(staticPoseFor(snap({ stats: { happiness: 90 } }), null).face).toBe("happy");
    expect(staticPoseFor(snap({ condition: "sleeping" }), null)).toMatchObject({ clip: "sleep", face: "sleep" });
    expect(staticPoseFor(snap({ condition: "incapacitated" }), null)).toMatchObject({ clip: "sleep", face: "hurt", opacity: 0.8 });
    expect(staticPoseFor(snap({ condition: "dead" }), null)).toMatchObject({ face: "sleep", opacity: 0.55 });
    expect(staticPoseFor(snap({}), "eat")).toMatchObject({ clip: "eat", face: "eat" });
    // Reactions never override sleep or incapacitation.
    expect(staticPoseFor(snap({ condition: "sleeping" }), "pet").face).toBe("sleep");
  });

  it("lays out body and face inside the pet box with the renderer's frame offsets", () => {
    const set = new SpriteLibrary(2).get({ palette: "slate" });
    const L = layoutStaticPose(set, { clip: "sleep", frame: 0, face: "sleep", opacity: 1 }, 72);
    const f = set.clips.sleep.frames[0];
    expect(L.body.w).toBe(72);
    expect(L.body.offX).toBeCloseTo(-(f % set.body.cols) * 72);
    expect(L.face.x).toBeGreaterThanOrEqual(0);
    expect(L.face.x + L.face.w).toBeLessThanOrEqual(72 + 1e-9);
  });

  it("throttle: min interval and a per-minute cap", () => {
    const th = new RemountThrottle(1000, 3);
    expect(th.allowed(0)).toBe(true);
    th.record(0);
    expect(th.allowed(500)).toBe(false);
    th.record(1000);
    th.record(2000);
    expect(th.allowed(3000)).toBe(false); // 3 in the last minute
    expect(th.allowed(60_001)).toBe(true);
  });
});

describe("StaticPetView (fake host, sunbird mode)", () => {
  it("mounts one visible tree at the bottom, with no hidden prop, and never needs an id", () => {
    const s = setup();
    s.fake.flushMounts();
    const c = s.container()!;
    expect(c).toBeDefined();
    expect(c.props.gravity).toBe("bottom|start");
    expect(c.props.translateY).toBe(-120);
    expect(c.props.translateX).toBe(16);
    expect(s.fake.mountedNodes()).toHaveLength(5);
    expect(s.fake.mountedNodes().every((n) => n.props.hidden === undefined)).toBe(true);
    expect(s.fake.updates).toHaveLength(0);
    expect(s.fake.px.ui.find!({ prefix: "cdx.t." })).toEqual([]); // as on the device
  });

  it("top placement uses the verified top|start gravity with a positive offset", () => {
    const s = setup({ placement: "top" });
    s.fake.flushMounts();
    expect(s.container()!.props.gravity).toBe("top|start");
    expect(s.container()!.props.translateY).toBe(120);
  });

  it("a tap reaches the plugin through onPress", () => {
    const s = setup();
    s.fake.flushMounts();
    s.fake.pressMounted(s.container()!.id);
    expect(s.taps()).toBe(1);
    expect(s.view.stats.taps).toBe(1);
  });

  it("does not remount while nothing discrete changes", () => {
    const s = setup();
    for (let i = 0; i < 200; i++) {
      s.sim.tick(0.5);
      s.advance(100);
    }
    expect(s.view.stats.mounts).toBe(1);
  });

  it("remounts once on a state change and removes the old tree", () => {
    const s = setup();
    s.fake.flushMounts();
    const first = s.container()!.id;
    s.sim.dispatch({ type: "rest" });
    s.advance(1500);
    expect(s.view.stats.mounts).toBe(2);
    expect(s.view.stats.unmounts).toBe(1);
    expect(s.fake.mountedNodes()).toHaveLength(5);
    expect(s.container()!.id).not.toBe(first);
    expect(s.view.currentKey).toMatch(/^sleep\|/);
  });

  it("rate-limits bursts and still converges to the newest state", () => {
    const s = setup();
    for (let i = 0; i < 10; i++) {
      s.view.setConfig({ size: i % 2 ? 80 : 72 });
      s.advance(100);
    }
    expect(s.view.stats.mounts).toBeLessThanOrEqual(2);
    expect(s.view.stats.throttled).toBeGreaterThan(0);
    s.view.setConfig({ size: 96 });
    s.advance(1500);
    expect(s.container()!.props.width).toBe(96);
  });

  it("waits for the root with bounded backoff instead of losing the mount", () => {
    const s = setup({}, { rootReady: false });
    expect(s.view.isMounted).toBe(false);
    for (let i = 0; i < 100; i++) s.advance(100); // 10 s
    expect(s.view.isMounted).toBe(false);
    expect(s.view.stats.rootWaits).toBeGreaterThan(1);
    expect(s.view.stats.rootWaits).toBeLessThan(10); // backoff, not a poll every tick
    s.fake.setRootReady(true);
    for (let i = 0; i < 90; i++) s.advance(100);
    expect(s.view.isMounted).toBe(true);
    expect(s.container()).toBeDefined();
    expect(s.fake.hostLog).toEqual([]);
  });

  it("hiding unmounts and showing mounts again", () => {
    const s = setup();
    s.fake.flushMounts();
    s.view.setConfig({ visible: false });
    expect(s.fake.mountedNodes()).toHaveLength(0);
    s.view.setConfig({ visible: true });
    s.advance(1500);
    expect(s.fake.mountedNodes()).toHaveLength(5);
  });

  it("dispose is synchronous and idempotent", () => {
    const s = setup();
    s.fake.flushMounts();
    s.view.dispose();
    s.view.dispose();
    expect(s.fake.nodes.size).toBe(0);
    s.advance(5000);
    expect(s.fake.nodes.size).toBe(0);
  });
});

describe("plugin in the default static mode (fake host, sunbird mode)", () => {
  afterEach(() => vi.useRealTimers());
  /** Advances only Date (the plugin's clock), then lets one loop iteration run. */
  const later = async (fake: ReturnType<typeof createFakePhoenix>, ms: number) => {
    vi.setSystemTime(Date.now() + ms);
    await fake.wake();
    await fake.wake();
  };
  it("shows a still pet, opens the menu on tap, reacts to feeding, restores across reloads, and cleans up", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const fake = createFakePhoenix({ mirror: "sunbird" });
    const h = startPlugin(fake.px, createPreviewProvider());
    await h.debug.ready;
    await later(fake, 100);
    expect(h.debug.pet).toBeNull();
    const sp = h.debug.staticPet!;
    expect(sp.isMounted).toBe(true);
    const container = fake.mountedNodes().find((n) => String(n.props.accessibilityId).endsWith("static.pet"))!;
    expect(container.props.hidden).toBeUndefined();

    fake.chooseQueue.push(-1);
    fake.pressMounted(container.id);
    await fake.wake();
    expect(fake.chooseCalls).toHaveLength(1);

    await h.debug.menus.run({ kind: "dispatch", action: { type: "feed", itemId: "oat-bar" } });
    expect(sp.pendingKey).toMatch(/^eat\|/);
    await later(fake, 1100);
    expect(sp.currentKey).toMatch(/^eat\|/);
    await later(fake, 3000); // reaction over
    expect(sp.currentKey).not.toMatch(/^eat\|/);

    await h.debug.menus.run({ kind: "dispatch", action: { type: "rest" } });
    await later(fake, 1100);
    expect(sp.currentKey).toMatch(/^sleep\|/);
    const mounts = sp.stats.mounts;
    expect(mounts).toBeLessThanOrEqual(5);
    h.stop();
    expect(fake.nodes.size).toBe(0);

    const again = createFakePhoenix({ mirror: "sunbird" });
    for (const [k, v] of fake.store) again.px.storage.set(k, v);
    const h2 = startPlugin(again.px, createPreviewProvider());
    expect((await h2.debug.ready).kind).toBe("restored");
    await later(again, 100);
    // First mount happens after the load: the restored pose, not a fresh pet.
    expect(h2.debug.staticPet!.currentKey).toMatch(/^sleep\|/);
    expect(h2.debug.staticPet!.stats.mounts).toBe(1);
    h2.stop();
  });

  it("a save the mock rejected still leaves the pet visible (render is independent of persistence)", async () => {
    const fake = createFakePhoenix({ mirror: "sunbird" });
    fake.px.storage.set(PREVIEW_SAVE_KEY, '{"schemaVersion":99}');
    const h = startPlugin(fake.px, createPreviewProvider());
    expect((await h.debug.ready).kind).toBe("rejected");
    await fake.wake();
    expect(h.debug.staticPet!.isMounted).toBe(true);
    h.stop();
  });
});

describe("StaticPetView lifecycle (codex review on PR #20, ChatGPT acceptance)", () => {
  it("a tap callback captured before hide is inert afterwards", () => {
    const s = setup();
    s.fake.flushMounts();
    const before = s.fake.pressHandlers.at(-1)!;
    s.view.setConfig({ visible: false });
    before();
    expect(s.taps()).toBe(0);
    expect(s.view.stats.staleTaps).toBe(1);
  });

  it("the previous tree's callback is inert after a replacement; the new one works", () => {
    const s = setup();
    s.fake.flushMounts();
    const old = s.fake.pressHandlers.at(-1)!;
    s.sim.dispatch({ type: "rest" });
    s.advance(1500);
    expect(s.view.stats.mounts).toBe(2);
    old();
    expect(s.taps()).toBe(0);
    s.fake.pressHandlers.at(-1)!();
    expect(s.taps()).toBe(1);
  });

  it("callbacks are inert after dispose", () => {
    const s = setup();
    s.fake.flushMounts();
    const h = s.fake.pressHandlers.at(-1)!;
    s.view.dispose();
    h();
    expect(s.taps()).toBe(0);
  });

  it("mounts under the observed numeric root id, never the alias, when ui.root exists", () => {
    const s = setup();
    const parents: unknown[] = [];
    const real = s.fake.px.ui.mount!;
    s.fake.px.ui.mount = ((parent: number | "root", node: never) => {
      parents.push(parent);
      return real(parent, node);
    }) as typeof real;
    s.view.setConfig({ size: 90 });
    s.advance(1500);
    expect(parents).toEqual([1]);
    expect(s.view.mountedRoot).toBe(1);
  });

  it("root loss retires the tree and makes its taps inert; null -> the same root id mounts again", () => {
    const s = setup();
    s.fake.flushMounts();
    const h = s.fake.pressHandlers.at(-1)!;
    s.fake.setRootReady(false);
    s.advance(2100); // next root poll observes null
    expect(s.view.stats.rootLosses).toBe(1);
    expect(s.view.isMounted).toBe(false);
    expect(s.fake.mountedNodes()).toHaveLength(0);
    h();
    expect(s.taps()).toBe(0);
    for (let i = 0; i < 30; i++) s.advance(500);
    expect(s.view.isMounted).toBe(false); // still no root: waits, does not mount blindly
    s.fake.setRootReady(true); // same id (1) comes back
    for (let i = 0; i < 20; i++) s.advance(500);
    expect(s.view.isMounted).toBe(true);
    expect(s.view.mountedRoot).toBe(1);
    expect(s.fake.mountedNodes()).toHaveLength(5);
    s.fake.pressHandlers.at(-1)!();
    expect(s.taps()).toBe(1);
  });

  it("a root switch between the check and the worker job is repaired by the next poll", () => {
    const s = setup({}, { rootReady: true });
    // view.tick() in setup already queued a mount under root 1; the host switches before the worker runs it.
    s.fake.replaceRoot(2);
    s.fake.flushMounts();
    expect(s.fake.hostLog).toEqual([expect.stringMatching(/parent 1 not found/)]);
    expect(s.fake.mountedNodes()).toHaveLength(0);
    s.advance(2100);
    expect(s.view.stats.rootChanges).toBe(1);
    expect(s.view.mountedRoot).toBe(2);
    expect(s.fake.mountedNodes()).toHaveLength(5);
  });

  it("a changed-root replacement stays pending through throttling and is applied later", () => {
    const fake = createFakePhoenix({ mirror: "sunbird" });
    let t = 0;
    let taps = 0;
    const view = new StaticPetView(fake.px, new SimulationHost(new MockSimulation()), new SpriteLibrary(2), { idPrefix: "cdx.t.", label: "pet.body", onTap: () => taps++, now: () => t, throttle: new RemountThrottle(1000, 1) }, CFG);
    view.tick();
    fake.flushMounts();
    const old = fake.pressHandlers.at(-1)!;
    fake.replaceRoot(2);
    for (let i = 0; i < 50; i++) {
      t += 1000; // 50 s: the one-per-minute budget is spent
      view.tick();
      fake.flushMounts();
    }
    expect(view.stats.throttled).toBeGreaterThan(0);
    expect(view.hasPendingReplacement).toBe(true);
    expect(view.mountedRoot).toBe(1);
    old();
    expect(taps).toBe(0); // old tree already inert while the replacement waits
    t += 11_000;
    view.tick();
    fake.flushMounts();
    expect(view.mountedRoot).toBe(2);
    expect(view.hasPendingReplacement).toBe(false);
    expect(fake.mountedNodes()).toHaveLength(5);
    expect(view.stats.rootChanges).toBe(1);
  });

  it("ui.mount exceptions back off and stop after a bound, then recover on a new state", () => {
    const s = setup({ visible: false });
    const real = s.fake.px.ui.mount!;
    let fail = true;
    let calls = 0;
    s.fake.px.ui.mount = ((p: number | "root", n: never) => {
      calls++;
      if (fail) throw new Error("boom");
      return real(p, n);
    }) as typeof real;
    s.view.setConfig({ visible: true });
    for (let i = 0; i < 300; i++) s.advance(1000); // 5 min
    expect(calls).toBe(5);
    expect(s.view.isMounted).toBe(false);
    fail = false;
    s.sim.dispatch({ type: "rest" }); // new key
    s.advance(1500);
    expect(s.view.isMounted).toBe(true);
  });

  it("fail-closed replacement: the old tree is removed before the new one is mounted", () => {
    const s = setup();
    s.fake.flushMounts();
    const real = s.fake.px.ui.mount!;
    const calls: string[] = [];
    s.fake.px.ui.mount = ((p: number | "root", n: never) => {
      calls.push("mount");
      const r = real(p, n);
      return () => {
        calls.push("remove");
        r();
      };
    }) as typeof real;
    s.sim.dispatch({ type: "rest" });
    s.advance(1500);
    s.sim.dispatch({ type: "wake" } as never);
    s.view.react("eat");
    s.advance(1500);
    expect(calls).toEqual(["mount", "remove", "mount"]);
  });

  it("fail-closed replacement: while an old remover keeps throwing, no second tree is ever mounted", () => {
    const s = setup();
    s.fake.flushMounts();
    const real = s.fake.px.ui.mount!;
    let failing = 2;
    let mounts = 0;
    s.fake.px.ui.mount = ((p: number | "root", n: never) => {
      mounts++;
      const r = real(p, n);
      return () => {
        if (failing > 0) {
          failing--;
          throw new Error("remove failed");
        }
        r();
      };
    }) as typeof real;
    s.view.setConfig({ size: 80 });
    s.advance(1500); // mount A (its remover will throw twice)
    expect(mounts).toBe(1);
    s.view.setConfig({ size: 90 }); // new key: replacement needed
    s.advance(1500); // remove A throws -> retired; nothing new mounted
    expect(s.view.retiredCount).toBe(1);
    expect(mounts).toBe(1);
    expect(s.view.hasPendingReplacement).toBe(true);
    s.advance(1500); // retry throws again: still blocked
    expect(mounts).toBe(1);
    expect(s.view.stats.blockedByRemoval).toBeGreaterThan(0);
    s.advance(1500); // third attempt succeeds -> now the replacement mounts
    expect(s.view.retiredCount).toBe(0);
    expect(mounts).toBe(2);
    expect(s.view.isHalted).toBe(false);
    expect(s.fake.mountedNodes().filter((n) => n.props.accessibilityId === "cdx.t.static.pet")).toHaveLength(1);
  });

  it("fail-closed: a dropped remover halts the view; it never mounts again, even on state or root changes", () => {
    const s = setup();
    s.fake.flushMounts();
    const real = s.fake.px.ui.mount!;
    let mounts = 0;
    s.fake.px.ui.mount = ((p: number | "root", n: never) => {
      mounts++;
      real(p, n);
      return () => {
        throw new Error("remove failed");
      };
    }) as typeof real;
    s.view.setConfig({ size: 80 });
    s.advance(1500); // mount A with a permanently failing remover
    s.view.setConfig({ size: 90 });
    for (let i = 0; i < 6; i++) s.advance(1500);
    expect(s.view.stats.droppedRemovers).toBe(1);
    expect(s.view.isHalted).toBe(true);
    const before = mounts;
    s.view.setConfig({ size: 100 });
    s.fake.replaceRoot(9);
    for (let i = 0; i < 10; i++) s.advance(2500);
    expect(mounts).toBe(before);
    expect(s.fake.logs.some((l) => /stops drawing/.test(l))).toBe(true);
    expect(() => s.view.dispose()).not.toThrow();
  });

  it("a remover that throws is retried a bounded number of times, then dropped; dispose never throws", () => {
    const s = setup();
    s.fake.flushMounts();
    const real = s.fake.px.ui.mount!;
    let throwing = 0;
    s.fake.px.ui.mount = ((p: number | "root", n: never) => {
      const r = real(p, n);
      return Object.assign(() => {
        throwing++;
        throw new Error("remove failed");
      }, { r });
    }) as typeof real;
    s.sim.dispatch({ type: "rest" });
    s.advance(1500); // mounts a tree with a throwing remover
    s.view.setConfig({ visible: false }); // its removal throws -> retired
    expect(s.view.retiredCount).toBe(1);
    for (let i = 0; i < 5; i++) s.advance(1000);
    expect(s.view.retiredCount).toBe(0);
    expect(s.view.stats.droppedRemovers).toBe(1);
    expect(throwing).toBe(3);
    expect(s.view.isHalted).toBe(true); // fail closed: a tree may still linger natively
    s.view.setConfig({ visible: true });
    for (let i = 0; i < 5; i++) s.advance(1000);
    expect(s.view.isMounted).toBe(false);
    expect(() => s.view.dispose()).not.toThrow();
  });
});
