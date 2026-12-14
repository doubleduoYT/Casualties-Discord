import { describe, expect, it } from "vitest";
import { frameIntervalMs, LifecycleHeuristic } from "../../src/client/perf/adaptive";
import { SpriteLibrary } from "../../src/client/sprites/library";
import { DebouncedStore } from "../../src/phoenix/storage";
import { createFakePhoenix } from "./fakes/fakePhoenix";

describe("adaptive frame rate", () => {
  const s = { batterySaver: false, maxFps: 24 };
  it("spends frames only when something moves", () => {
    expect(frameIntervalMs("busy", s, false)).toBe(42);
    expect(frameIntervalMs("idle", s, false)).toBe(125);
    expect(frameIntervalMs("sleeping", s, false)).toBe(333);
    expect(frameIntervalMs("hidden", s, false)).toBe(2000);
    expect(frameIntervalMs("busy", s, true)).toBe(1000);
  });
  it("battery saver halves the rate and caps are respected", () => {
    expect(frameIntervalMs("busy", { ...s, batterySaver: true }, false)).toBe(83);
    expect(frameIntervalMs("busy", { batterySaver: false, maxFps: 99 }, false)).toBe(33);
  });
});

describe("lifecycle heuristic", () => {
  it("flags background after long UI silence and foreground on the next UI event", () => {
    const l = new LifecycleHeuristic(0, 1000, 30_000);
    expect(l.tick(500, 100, 100)).toBeNull();
    expect(l.tick(1500, 100, 100)).toBe("background");
    expect(l.isBackground).toBe(true);
    expect(l.uiEvent(2000)).toBe("foreground");
  });
  it("treats a long sleep overshoot as a return from suspension", () => {
    const l = new LifecycleHeuristic(0, 10 * 60_000, 30_000);
    expect(l.tick(60_000, 125, 60_000)).toBe("foreground");
  });
});

describe("DebouncedStore", () => {
  it("batches writes and skips unchanged values", () => {
    const fake = createFakePhoenix();
    const st = new DebouncedStore(fake.px.storage, 30);
    for (let i = 0; i < 100; i++) st.write("k", { n: i });
    expect(fake.diskWrites).toBe(0);
    expect(st.read<{ n: number }>("k")!.n).toBe(99);
    st.update(31);
    expect(fake.diskWrites).toBe(1);
    st.write("k", { n: 99 });
    st.flush();
    expect(fake.diskWrites).toBe(1);
    expect(fake.px.storage.get("k")).toEqual({ n: 99 });
  });
});

describe("DebouncedStore retry (review: codex)", () => {
  it("keeps a failed write pending and retries it on the next flush", () => {
    const fake = createFakePhoenix();
    const realSet = fake.px.storage.set;
    let fail = true;
    fake.px.storage.set = (k, v) => {
      if (fail) {
        fail = false;
        throw new Error("disk busy");
      }
      realSet(k, v);
    };
    const st = new DebouncedStore(fake.px.storage, 30);
    st.write("client.v1", { v: 1, petX: 10 });
    st.flush();
    expect(fake.px.storage.get("client.v1")).toBeUndefined();
    expect(st.lastError).toMatch(/disk busy/);
    st.flush();
    expect(fake.px.storage.get("client.v1")).toEqual({ v: 1, petX: 10 });
    expect(st.writes).toBe(1);
  });
});

describe("SpriteLibrary cache", () => {
  it("encodes once per palette (on first uri read) and evicts least recently used", () => {
    const lib = new SpriteLibrary(2, 2);
    const use = (p: string) => {
      const s = lib.get({ palette: p });
      void s.body.uri, s.face.uri, s.fx.uri; // the animated renderer reads all three
      return s;
    };
    const a = lib.get({ palette: "slate" });
    expect(lib.encodeCount).toBe(0); // lazy: geometry only until a uri is read
    use("slate");
    expect(lib.get({ palette: "slate" })).toBe(a);
    expect(lib.encodeCount).toBe(3);
    use("slate");
    expect(lib.encodeCount).toBe(3); // read again: cached
    use("moss");
    use("slate");
    use("ember"); // evicts moss
    use("slate");
    expect(lib.encodeCount).toBe(9);
    use("moss");
    expect(lib.encodeCount).toBe(12);
  });
  it("the static path needs no atlas encode: only two single-frame encodes", () => {
    const lib = new SpriteLibrary();
    const set = lib.get({ palette: "slate" });
    lib.frameUri({ palette: "slate" }, "body", set.clips.idle.frames[0]);
    lib.frameUri({ palette: "slate" }, "face", set.faceIndex("normal"));
    expect(lib.encodeCount).toBe(0);
    expect(lib.frameEncodeCount).toBe(2);
  });
  it("custom colours produce a distinct sheet with identical geometry", () => {
    const lib = new SpriteLibrary(2);
    const a = lib.get({ palette: "slate" });
    const b = lib.get({ palette: "slate", customColors: { body: 0xff00ff00 } });
    expect(b.body.uri).not.toBe(a.body.uri);
    expect(b.body.width).toBe(a.body.width);
    expect(Object.keys(b.clips)).toEqual(Object.keys(a.clips));
    for (const name of ["idle", "walk", "run", "jump", "fall", "sleep", "dragged", "tumble", "limp", "tired", "eat", "sit", "land"]) expect(a.clips[name], name).toBeDefined();
  });
});

describe("lifecycle start-up", () => {
  it("is in the foreground at start-up with a real clock", () => {
    const now = Date.now();
    const l = new LifecycleHeuristic(now);
    expect(l.tick(now + 50, 42, 50)).toBeNull();
    expect(l.isBackground).toBe(false);
  });
});
