import { describe, expect, it } from "vitest";
import { easings } from "../../src/client/anim/easing";
import { SpriteAnimator } from "../../src/client/anim/spriteAnimator";
import { Tweener, type MotionSettings } from "../../src/client/anim/tween";

const motion = (m: Partial<MotionSettings> = {}) => () => ({ speed: 1, reducedMotion: false, ...m });

describe("easings", () => {
  it("start at 0 and end at 1", () => {
    for (const [name, f] of Object.entries(easings)) {
      expect(f(0), name).toBeCloseTo(0, 5);
      expect(f(1), name).toBeCloseTo(1, 5);
    }
  });
  it("backOut and elasticOut overshoot like their Godot counterparts", () => {
    expect(Math.max(...Array.from({ length: 50 }, (_, i) => easings.backOut(i / 49)))).toBeGreaterThan(1);
    expect(Math.max(...Array.from({ length: 200 }, (_, i) => easings.elasticOut(i / 199)))).toBeGreaterThan(1);
  });
});

describe("Tweener", () => {
  it("runs sequences step by step", () => {
    const t = new Tweener(motion());
    t.sequence("s", [
      { to: 2, duration: 1, ease: "linear" },
      { to: 0, duration: 1, ease: "linear" },
    ], { from: 0 });
    t.update(0.5);
    expect(t.value("s")).toBeCloseTo(1);
    t.update(1);
    expect(t.value("s")).toBeCloseTo(1);
    t.update(0.6);
    expect(t.value("s")).toBe(0);
    expect(t.isRunning("s")).toBe(false);
  });

  it("honours the global speed multiplier", () => {
    const t = new Tweener(motion({ speed: 2 }));
    t.sequence("s", [{ to: 1, duration: 1, ease: "linear" }], { from: 0 });
    t.update(0.25);
    expect(t.value("s")).toBeCloseTo(0.5);
  });

  it("skips decorative tweens under reduced motion but keeps functional ones", () => {
    let done = false;
    const t = new Tweener(motion({ reducedMotion: true }));
    t.sequence("squash", [{ to: 0.9, duration: 0.1, ease: "quadOut" }, { to: 1, duration: 0.2, ease: "elasticOut" }], { onDone: () => (done = true) });
    expect(t.value("squash")).toBe(1);
    expect(done).toBe(true);
    t.sequence("angle", [{ to: 0, duration: 1, ease: "linear" }], { from: 90, decorative: false });
    expect(t.isRunning("angle")).toBe(true);
    t.update(0.5);
    expect(t.value("angle")).toBeCloseTo(45);
  });
});

describe("SpriteAnimator", () => {
  const clips = {
    idle: { frames: [0, 1, 2], fps: 10, loop: true },
    hop: { frames: [5, 6], fps: 10, loop: false },
    walk: { frames: [7, 8], fps: 10, loop: true },
  };

  it("loops and plays one-shots with a follow-up clip", () => {
    const a = new SpriteAnimator(() => clips, motion());
    a.play("idle");
    a.update(0.25);
    expect(a.frame).toBe(2);
    a.update(0.1);
    expect(a.frame).toBe(0);
    a.play("hop", { then: "idle" });
    expect(a.frame).toBe(5);
    a.update(0.1);
    expect(a.frame).toBe(6);
    a.update(0.1);
    expect(a.current).toBe("idle");
  });

  it("waits for a frame boundary on 'frame' transitions", () => {
    const a = new SpriteAnimator(() => clips, motion());
    a.play("idle");
    a.update(0.05);
    a.play("walk", { transition: "frame" });
    expect(a.current).toBe("idle");
    a.update(0.06);
    expect(a.current).toBe("walk");
  });

  it("ignores unknown clips and scales with speed", () => {
    const a = new SpriteAnimator(() => clips, motion({ speed: 2 }));
    a.play("nope");
    expect(a.current).toBe("");
    a.play("idle");
    a.update(0.05);
    expect(a.frame).toBe(1);
  });
});
