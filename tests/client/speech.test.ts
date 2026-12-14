/**
 * DIALOGUE-001 speech bubble on the static renderer. Pure presenter tests plus
 * the native bubble on the fake host's "sunbird" mode (mounts applied later,
 * ids never learned, unknown props throw). Fake host only; NOT a device test.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_POOLS } from "../../src/client/dialogue/engine";
import { SpeechPresenter } from "../../src/client/render/speechPresenter";
import { createPreviewProvider } from "../../src/client/dev-mocks/previewProvider";
import { RemountThrottle } from "../../src/client/render/staticPose";
import { startPlugin } from "../../src/phoenix/plugin";
import { BUBBLE, bubbleLeft, clampLine, SpeechBubbleView, type BubbleAnchor } from "../../src/phoenix/speechBubble";
import { createFakePhoenix } from "./fakes/fakePhoenix";

const ANCHOR: BubbleAnchor = { visible: true, placement: "bottom", x: 16, size: 72, edgeOffset: 120 };
const POOLS = { pet: ["Hehe, that tickles!"], EatOk: ["Thanks!"], Passive: ["Quiet."], HappyPassive: ["Nice day."], start: ["Hi!"] };

/** Every distinct value current() took while ticking in small steps. */
function observe(p: SpeechPresenter, seconds: number, step = 0.05) {
  const seen: (string | null)[] = [];
  for (let t = 0; t < seconds; t += step) {
    p.tick(step);
    const c = p.current();
    if (seen[seen.length - 1] !== c) seen.push(c);
  }
  return seen;
}

describe("SpeechPresenter (pure)", () => {
  it("presents a line only once complete: null while typing, the whole line, then null", () => {
    const p = new SpeechPresenter(POOLS, {}, { random: () => 0 });
    expect(p.say("pet", true)).toBe(true);
    expect(p.current()).toBeNull(); // typing has not finished
    expect(observe(p, 12)).toEqual([null, "Hehe, that tickles!", null]); // never a prefix
  });

  it("rate-limits alternating priority triggers and bounds lines per minute", () => {
    const p = new SpeechPresenter(POOLS, {}, { random: () => 0, priorityGapSeconds: 4, maxPerMinute: 2 });
    expect(p.say("pet", true)).toBe(true);
    p.tick(1);
    expect(p.say("EatOk", true)).toBe(false); // inside the priority gap
    p.tick(1);
    expect(p.say("pet", true)).toBe(false);
    p.tick(3);
    expect(p.say("EatOk", true)).toBe(true); // gap passed
    p.tick(5);
    expect(p.say("pet", true)).toBe(false); // 2 lines already in this minute
    expect(p.stats.limited).toBe(3);
    for (let i = 0; i < 60; i++) p.tick(1);
    expect(p.say("pet", true)).toBe(true);
  });

  it("ordinary triggers wait for the longer gap and never interrupt", () => {
    const p = new SpeechPresenter(POOLS, {}, { random: () => 0, minGapSeconds: 12 });
    expect(p.say("Passive")).toBe(true);
    p.tick(1);
    expect(p.say("HappyPassive")).toBe(false);
  });

  it("is quiet while sleeping or muted, and clears the current line", () => {
    const p = new SpeechPresenter(POOLS, {}, { random: () => 0 });
    p.say("pet", true);
    p.tick(3);
    expect(p.current()).not.toBeNull();
    p.setSleeping(true);
    expect(p.current()).toBeNull();
    expect(p.say("pet", true)).toBe(false);
    p.setSleeping(false);
    p.setMuted(true);
    for (let i = 0; i < 30; i++) p.tick(1);
    expect(p.say("pet", true)).toBe(false);
    p.setMuted(false);
    expect(p.say("pet", true)).toBe(true);
  });

  it("starts passive mood lines on a bounded random interval, only when silent", () => {
    const p = new SpeechPresenter(POOLS, {}, { random: () => 0, passiveMinSeconds: 30, passiveMaxSeconds: 60 });
    const mood = { satiety: 80, hydration: 80, energy: 80, happiness: 50 };
    for (let i = 0; i < 29; i++) p.tick(1, mood);
    expect(p.stats.passive).toBe(0);
    p.tick(1, mood);
    expect(p.stats.passive).toBe(1);
    p.tick(1, mood); // typed; the engine holds a line at least 2 s
    expect(p.current()).toBe("Quiet.");
  });

  it("caps catch-up after a long suspension and ignores invalid steps", () => {
    const p = new SpeechPresenter(POOLS, {}, { random: () => 0 });
    p.say("pet", true);
    p.tick(Number.NaN);
    p.tick(-5);
    expect(p.current()).toBeNull();
    p.tick(3600); // bounded loop; the line runs its course
    expect(p.current()).toBeNull();
  });

  it("uses the localized default pools", () => {
    const p = new SpeechPresenter(DEFAULT_POOLS.ko, {}, { random: () => 0 });
    p.say("pet", true);
    p.tick(1.5);
    expect(p.current()).toBe("헤헤, 간지러워!");
  });
});

describe("SpeechBubbleView (fake host, sunbird mode)", () => {
  function setup(fakeOpts: Parameters<typeof createFakePhoenix>[0] = {}) {
    const fake = createFakePhoenix({ mirror: "sunbird", ...fakeOpts });
    let t = 1_000_000;
    const view = new SpeechBubbleView(fake.px, { idPrefix: "cdx.t.", now: () => t, throttle: new RemountThrottle(0, 1000) });
    return {
      fake,
      view,
      advance(ms: number) {
        t += ms;
        view.tick();
        fake.flushMounts();
      },
      bubble: () => fake.mountedNodes().find((n) => n.props.accessibilityId === "cdx.t.speech"),
      text: () => fake.mountedNodes().find((n) => n.kind === "text"),
    };
  }

  it("mounts view > text once per line with plain-text props, and removes it on null", () => {
    const s = setup();
    s.view.show("Hello!", ANCHOR);
    s.fake.flushMounts();
    const b = s.bubble()!;
    const t = s.text()!;
    expect(b.props).toMatchObject({ absolute: true, gravity: "bottom|start", translateX: 0, translateY: -(120 + 72 + BUBBLE.gap), pointerEvents: "none", width: BUBBLE.width });
    expect(b.props.background).toBeGreaterThan(2 ** 31 - 1); // I64 ARGB like Sunbird's cards
    expect(t.parent).toBe(b.id);
    expect(t.props).toMatchObject({ text: "Hello!", maxLines: BUBBLE.maxLines, ellipsize: "end" });
    expect(t.props.color).toBeGreaterThan(2 ** 31 - 1);
    expect(b.parent).toBe(1); // mounted under the numeric root id, not the "root" alias

    // Same line, many ticks: no remount.
    for (let i = 0; i < 20; i++) {
      s.view.show("Hello!", ANCHOR);
      s.advance(100);
    }
    expect(s.view.stats.mounts).toBe(1);
    expect(s.fake.updates).toHaveLength(0);

    s.view.show(null, ANCHOR);
    s.fake.flushMounts();
    expect(s.bubble()).toBeUndefined();
    expect(s.fake.nodes.size).toBe(0);
  });

  it("sits below the pet at the top placement and hides with the pet", () => {
    const s = setup();
    s.view.show("Hi", { ...ANCHOR, placement: "top" });
    s.fake.flushMounts();
    expect(s.bubble()!.props).toMatchObject({ gravity: "top|start", translateY: 120 + 72 + BUBBLE.gap });
    s.view.show("Hi", { ...ANCHOR, visible: false });
    s.fake.flushMounts();
    expect(s.fake.nodes.size).toBe(0);
  });

  it("follows root loss and restore like the pet (shared DiscreteMount)", () => {
    const s = setup();
    s.view.show("Hi", ANCHOR);
    s.fake.flushMounts();
    s.fake.setRootReady(false);
    s.advance(2500);
    expect(s.view.isMounted).toBe(false);
    s.fake.setRootReady(true);
    s.advance(1000);
    expect(s.view.isMounted).toBe(true);
    expect(s.bubble()).toBeDefined();
    s.view.dispose();
    s.fake.flushMounts();
    expect(s.fake.nodes.size).toBe(0);
  });

  it("never reaches further right than the pet's right edge (no viewport query; codex review #22)", () => {
    for (const size of [40, 72, 128]) {
      for (const x of [0, 16, 100, 200, 320]) {
        const left = bubbleLeft({ x, size });
        expect(left).toBeGreaterThanOrEqual(0);
        expect(left + BUBBLE.width).toBeLessThanOrEqual(Math.max(BUBBLE.width, x + size)); // right edge
        if (x + size >= BUBBLE.width) expect(left + BUBBLE.width).toBe(x + size); // flush with the pet
      }
    }
    // Pet persisted at the right edge (x clamps to 320 in the plugin): bubble ends with the pet, not 180 pt past it.
    const s = setup();
    s.view.show("Hi", { ...ANCHOR, x: 320, size: 72 });
    s.fake.flushMounts();
    expect(s.bubble()!.props.translateX).toBe(320 + 72 - BUBBLE.width);
    expect(s.bubble()!.props.pointerEvents).toBe("none"); // taps still pass through
  });

  it("clamps text to one bounded plain paragraph", () => {
    expect(clampLine("a\nb\u0007c")).toBe("a b c");
    const long = clampLine("가".repeat(500));
    expect(Array.from(long)).toHaveLength(BUBBLE.maxChars);
    expect(long.endsWith("…")).toBe(true);
  });
});

describe("plugin speech integration (static mode, fake host)", () => {
  afterEach(() => vi.useRealTimers());
  const later = async (fake: ReturnType<typeof createFakePhoenix>, ms: number) => {
    vi.setSystemTime(Date.now() + ms);
    await fake.wake();
    await fake.wake();
  };
  const bubbleTexts = (fake: ReturnType<typeof createFakePhoenix>) => fake.mountedNodes().filter((n) => n.kind === "text").map((n) => n.props.text);

  it("anchors a whole line to the skinned articulated pet and tears both down", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const fake = createFakePhoenix({ mirror: "sunbird", settings: { renderMode: "articulated", skin: "frost" } });
    const h = startPlugin(fake.px, createPreviewProvider());
    await h.debug.ready;
    await later(fake, 100);
    await later(fake, 2000);
    const body = fake.mountedNodes().find(n => String(n.props.accessibilityId).endsWith("articulated.pet"));
    expect(body).toBeDefined();
    expect(fake.mountedNodes().filter(n => n.kind === "image").length).toBeGreaterThanOrEqual(16);
    expect(bubbleTexts(fake)).toEqual(["Oh, hello there!"]);
    expect(h.debug.staticPet?.speechAnchor?.x).toBe(body?.props.translateX);
    expect(fake.updates).toHaveLength(0);
    h.stop();
    expect(fake.nodes.size).toBe(0);
  });

  it("greets once, shows a feeding line as one mount, never per character, and cleans up", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const fake = createFakePhoenix({ mirror: "sunbird" });
    const h = startPlugin(fake.px, createPreviewProvider());
    await h.debug.ready;
    await later(fake, 100);
    await later(fake, 2000);
    expect(bubbleTexts(fake)).toEqual(["Oh, hello there!"]);
    const bubble = h.debug.bubble!;
    expect(bubble.stats.mounts).toBe(1);
    for (let i = 0; i < 6; i++) await later(fake, 2000); // the greeting ends
    expect(bubbleTexts(fake)).toEqual([]);

    await h.debug.menus.run({ kind: "dispatch", action: { type: "feed", itemId: "oat-bar" } });
    expect(bubbleTexts(fake)).toEqual([]); // typing: nothing shown yet
    await later(fake, 2000);
    expect(bubbleTexts(fake)).toEqual(["Thanks for the snack!"]);
    expect(bubble.stats.mounts).toBe(2); // one per line
    expect(fake.updates).toHaveLength(0);

    h.stop();
    expect(fake.nodes.size).toBe(0);
  });

  it("hiding the pet from the menu removes the bubble in the same call, without a loop tick (codex review #22)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const fake = createFakePhoenix({ mirror: "sunbird" });
    const h = startPlugin(fake.px, createPreviewProvider());
    await h.debug.ready;
    await later(fake, 100);
    await later(fake, 1300); // greeting fully "typed" (~1.2 s) and shown; it is held until ~3.2 s of speech time
    expect(bubbleTexts(fake)).toEqual(["Oh, hello there!"]);
    const frames = h.debug.frames;

    await h.debug.menus.run({ kind: "toggleVisible" }); // hide: no wake(), no loop iteration
    expect(h.debug.frames).toBe(frames);
    expect(h.debug.staticPet!.isMounted).toBe(false);
    expect(h.debug.bubble!.isMounted).toBe(false);
    fake.flushMounts(); // host worker only; the plugin loop still has not run
    expect(bubbleTexts(fake)).toEqual([]);
    expect(fake.nodes.size).toBe(0);

    await h.debug.menus.run({ kind: "toggleVisible" }); // show again
    fake.flushMounts();
    expect(h.debug.staticPet!.isMounted).toBe(true);
    // The bubble's own remount throttle (1 s) keeps its replacement pending; it comes back on the next allowed tick.
    expect(h.debug.bubble!.isMounted).toBe(false);
    await later(fake, 1100);
    expect(bubbleTexts(fake)).toEqual(["Oh, hello there!"]);
    h.stop();
    expect(fake.nodes.size).toBe(0);
  });

  it("stays quiet while the pet sleeps, and with the speech setting off", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const fake = createFakePhoenix({ mirror: "sunbird" });
    const h = startPlugin(fake.px, createPreviewProvider());
    await h.debug.ready;
    await later(fake, 100);
    await h.debug.menus.run({ kind: "dispatch", action: { type: "rest" } });
    expect(bubbleTexts(fake)).toEqual([]); // greeting cleared when the pet fell asleep
    for (let i = 0; i < 5; i++) await later(fake, 2000);
    expect(h.debug.speech!.say("pet", true)).toBe(false); // asleep: refused
    await later(fake, 2000);
    expect(bubbleTexts(fake)).toEqual([]);
    h.stop();

    const muted = createFakePhoenix({ mirror: "sunbird", settings: { speech: false } });
    const h2 = startPlugin(muted.px, createPreviewProvider());
    await h2.debug.ready;
    for (let i = 0; i < 5; i++) await later(muted, 2000);
    expect(h2.debug.bubble!.stats.mounts).toBe(0);
    expect(bubbleTexts(muted)).toEqual([]);
    h2.stop();
  });

  it("animated mode has no bubble (it cannot be positioned without node ids)", async () => {
    const fake = createFakePhoenix({ mirror: "sunbird", settings: { renderMode: "animated" } });
    const h = startPlugin(fake.px, createPreviewProvider());
    await h.debug.ready;
    expect(h.debug.speech).toBeNull();
    expect(h.debug.bubble).toBeNull();
    h.stop();
  });
});
