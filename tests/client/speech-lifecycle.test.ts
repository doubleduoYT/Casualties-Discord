/**
 * #57 review (2): speech bubble lifecycle next to the articulated pet.
 * Fake host only. Positions are the REQUESTED (queued) ones: Sunbird
 * acknowledges neither mount nor removal, so none of this shows what the
 * device actually drew; pointer pass-through is a prop check, not a touch test.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { createPreviewProvider } from "../../src/client/dev-mocks/previewProvider";
import { RemountThrottle } from "../../src/client/render/staticPose";
import { ASSUMED_MIN_WIDTH } from "../../src/phoenix/articulatedPet";
import { startPlugin } from "../../src/phoenix/plugin";
import { bubbleLeft, SpeechBubbleView, type BubbleAnchor } from "../../src/phoenix/speechBubble";
import { createFakePhoenix } from "./fakes/fakePhoenix";

const ANCHOR: BubbleAnchor = { visible: true, placement: "bottom", x: 16, size: 72, edgeOffset: 120 };

function bubbleSetup() {
  const fake = createFakePhoenix({ mirror: "sunbird" });
  let t = 1_000_000;
  const view = new SpeechBubbleView(fake.px, { idPrefix: "cdx.t.", now: () => t, throttle: new RemountThrottle(0, 1000) });
  const real = fake.px.ui.mount!;
  let mounts = 0;
  let failing = 0;
  fake.px.ui.mount = ((p: number | "root", n: never) => {
    mounts++;
    const r = real(p, n);
    return () => {
      if (failing !== 0) {
        if (failing > 0) failing--;
        throw new Error("remove failed");
      }
      r();
    };
  }) as typeof real;
  return {
    fake,
    view,
    mounts: () => mounts,
    /** n > 0: the next n removals throw; -1: every removal throws. */
    failRemovals: (n: number) => (failing = n),
    advance(ms: number) {
      t += ms;
      view.tick();
      fake.flushMounts();
    },
    bubbles: () => fake.mountedNodes().filter((n) => n.props.accessibilityId === "cdx.t.speech"),
  };
}

describe("speech bubble: fail-closed replacement (DiscreteMount)", () => {
  it("a new line never mounts while the previous bubble's removal is failing; it mounts once removal succeeds", () => {
    const s = bubbleSetup();
    s.view.show("One", ANCHOR);
    s.fake.flushMounts();
    expect(s.mounts()).toBe(1);
    s.failRemovals(2);
    s.advance(1500);
    s.view.show("Two", ANCHOR); // remove "One" throws -> nothing new
    s.fake.flushMounts();
    expect(s.mounts()).toBe(1);
    expect(s.view.stats.unmounts).toBe(0);
    s.advance(1500); // retry throws: still blocked
    expect(s.mounts()).toBe(1);
    expect(s.view.stats.blockedByRemoval).toBeGreaterThan(0);
    s.advance(1500); // retry succeeds -> the new line mounts
    expect(s.mounts()).toBe(2);
    expect(s.bubbles()).toHaveLength(1);
    expect(s.fake.mountedNodes().find((n) => n.kind === "text")!.props.text).toBe("Two");
  });

  it("removal is queued before the new mount (never two bubbles in the queue order)", () => {
    const s = bubbleSetup();
    const order: string[] = [];
    const real = s.fake.px.ui.mount!;
    s.fake.px.ui.mount = ((p: number | "root", n: never) => {
      order.push("mount");
      const r = real(p, n);
      return () => {
        order.push("remove");
        r();
      };
    }) as typeof real;
    s.view.show("One", ANCHOR);
    s.advance(1500);
    s.view.show("Two", ANCHOR);
    expect(order).toEqual(["mount", "remove", "mount"]);
  });

  it("a dropped remover halts the bubble for this plugin instance; later lines and root changes mount nothing", () => {
    const s = bubbleSetup();
    s.view.show("One", ANCHOR);
    s.fake.flushMounts();
    s.failRemovals(-1);
    s.advance(1500);
    s.view.show("Two", ANCHOR);
    for (let i = 0; i < 6; i++) s.advance(1500);
    expect(s.view.stats.droppedRemovers).toBe(1);
    expect((s.view as unknown as { slot: { isHalted: boolean } }).slot.isHalted).toBe(true);
    const before = s.mounts();
    s.view.show("Three", ANCHOR);
    s.fake.replaceRoot(7);
    for (let i = 0; i < 6; i++) s.advance(2500);
    expect(s.mounts()).toBe(before);
    expect(s.fake.logs.some((l) => /stops drawing/.test(l))).toBe(true);
    expect(() => s.view.dispose()).not.toThrow();
  });
});

describe("plugin: articulated pet + speech (fake host, sunbird mode)", () => {
  afterEach(() => vi.useRealTimers());
  const later = async (fake: ReturnType<typeof createFakePhoenix>, ms: number) => {
    vi.setSystemTime(Date.now() + ms);
    await fake.wake();
    await fake.wake();
  };
  const pets = (fake: ReturnType<typeof createFakePhoenix>) => fake.mountedNodes().filter((n) => String(n.props.accessibilityId).endsWith("articulated.pet"));
  const bubbles = (fake: ReturnType<typeof createFakePhoenix>) => fake.mountedNodes().filter((n) => String(n.props.accessibilityId).endsWith("speech"));

  it("root replacement: pet and bubble both move to the new root, exactly one of each, under the numeric id", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const fake = createFakePhoenix({ mirror: "sunbird", settings: { renderMode: "articulated" } });
    const h = startPlugin(fake.px, createPreviewProvider());
    await h.debug.ready;
    await later(fake, 100);
    await later(fake, 2000);
    expect(pets(fake)).toHaveLength(1);
    expect(bubbles(fake)).toHaveLength(1);
    fake.replaceRoot(42);
    for (let i = 0; i < 4; i++) await later(fake, 2500);
    expect(pets(fake)).toHaveLength(1);
    expect(pets(fake)[0].parent).toBe(42);
    const b = bubbles(fake);
    if (b.length) {
      expect(b).toHaveLength(1);
      expect(b[0].parent).toBe(42);
    }
    expect(fake.updates).toHaveLength(0);
    h.stop();
    expect(fake.nodes.size).toBe(0);
  });

  it("pointer pass-through: only the pet container takes taps; the bubble and the limb layer declare pointerEvents none", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const fake = createFakePhoenix({ mirror: "sunbird", settings: { renderMode: "articulated", skin: "patchwork" } });
    const h = startPlugin(fake.px, createPreviewProvider());
    await h.debug.ready;
    await later(fake, 100);
    await later(fake, 2000);
    const pressable = fake.mountedNodes().filter((n) => n.onPress);
    expect(pressable).toHaveLength(1);
    expect(String(pressable[0].props.accessibilityId)).toMatch(/articulated\.pet$/);
    expect(bubbles(fake)[0].props.pointerEvents).toBe("none");
    expect(fake.mountedNodes().find((n) => String(n.props.accessibilityId).endsWith("limbs"))!.props.pointerEvents).toBe("none");
    h.stop();
  });

  it("the bubble follows the pet's clamped (requested) position, and its left edge stays within the width estimate", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const fake = createFakePhoenix({ mirror: "sunbird", settings: { renderMode: "articulated", size: 128 } });
    const h = startPlugin(fake.px, createPreviewProvider());
    await h.debug.ready;
    await later(fake, 100);
    h.debug.staticPet!.setConfig({ x: 300 }); // a saved position near the right edge
    for (let i = 0; i < 8; i++) await later(fake, 2000); // the greeting ends
    await h.debug.menus.run({ kind: "dispatch", action: { type: "feed", itemId: "oat-bar" } });
    await later(fake, 2000); // a new line, positioned after the move
    const pet = pets(fake)[0];
    const x = Number(pet.props.translateX);
    expect(pet.props.width).toBe(128);
    expect(x).toBe(ASSUMED_MIN_WIDTH - 128); // clamped into the width ESTIMATE, not x = 300
    const anchor = h.debug.staticPet!.speechAnchor!;
    expect(anchor.x).toBe(x);
    const b = bubbles(fake)[0];
    expect(b.props.translateX).toBe(bubbleLeft({ x, size: anchor.size }));
    expect(Number(b.props.translateX)).toBeGreaterThanOrEqual(0);
    h.stop();
  });
});
