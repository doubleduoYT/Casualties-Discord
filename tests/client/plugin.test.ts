import { describe, expect, it } from "vitest";
import { MockSimulation, mockSave } from "../../src/client/dev-mocks/mockSimulation";
import { createPreviewProvider } from "../../src/client/dev-mocks/previewProvider";
import { PREVIEW_SAVE_KEY, SIM_SAVE_KEY } from "../../src/client/sim/persistence";
import { startPlugin } from "../../src/phoenix/plugin";
import { STORAGE_KEYS } from "../../src/phoenix/storage";
import { createFakePhoenix } from "./fakes/fakePhoenix";

const tick = () => new Promise((r) => setTimeout(r, 0));
/** Main menu indices (src/client/ui/viewModels.ts "main"). */
const MAIN = { status: 0, inventory: 1, feed: 2, drink: 3, restOrWake: 4 } as const;

describe("plugin entry (fake Sunbird host, not a device)", () => {
  it("[animated mode] starts, draws the pet, runs frames, opens menus, and unloads cleanly", async () => {
    const fake = createFakePhoenix({ settings: { renderMode: "animated" } });
    const h = startPlugin(fake.px, createPreviewProvider());
    expect(await h.debug.ready).toEqual({ kind: "fresh" });
    expect(h.debug.pet).not.toBeNull();
    expect(fake.nodesWithLabel("pet.body")).toHaveLength(1);
    for (let i = 0; i < 20; i++) await fake.wake();
    expect(h.debug.frames).toBeGreaterThan(5);
    expect(fake.updates.length).toBeGreaterThan(0);

    // long press on the pet opens the native menu; pick "Status"
    fake.chooseQueue.push(MAIN.status);
    fake.emitView("longPress", fake.nodesWithLabel("pet.body")[0].id);
    await tick();
    expect(fake.chooseCalls.length).toBe(1);
    expect(fake.pages.at(-1)?.title).toMatch(/status/);

    h.stop();
    await tick();
    expect(fake.nodes.size).toBe(0);
    expect(typeof fake.store.get(PREVIEW_SAVE_KEY)).toBe("string"); // opaque core string
    expect(fake.store.has(STORAGE_KEYS.client)).toBe(true);
    const frames = h.debug.frames;
    await fake.wake();
    expect(h.debug.frames).toBe(frames);
  });

  it("[animated mode] dispatches through the core and restores the saved state on the next load", async () => {
    const fake = createFakePhoenix({ settings: { renderMode: "animated" } });
    const h = startPlugin(fake.px, createPreviewProvider());
    await h.debug.ready;
    fake.chooseQueue.push(MAIN.restOrWake);
    fake.emitView("longPress", fake.nodesWithLabel("pet.body")[0].id);
    await tick();
    expect(fake.toasts.at(-1)).toBe("Done");
    h.stop();
    await tick();

    const again = createFakePhoenix({ settings: { renderMode: "animated" } });
    for (const [k, v] of fake.store) again.px.storage.set(k, v);
    const h2 = startPlugin(again.px, createPreviewProvider());
    expect((await h2.debug.ready).kind).toBe("restored");
    expect(h2.debug.sim.snapshot().condition).toBe("sleeping");
    expect(h2.debug.pet!.presentation.sleeping).toBe(true);
    h2.stop();
  });

  it("shows the core's refusal reason, localized", async () => {
    const fake = createFakePhoenix();
    fake.px.storage.set(PREVIEW_SAVE_KEY, mockSave({ condition: "sleeping" }));
    const h = startPlugin(fake.px, createPreviewProvider());
    await h.debug.ready;
    await h.debug.menus.run({ kind: "dispatch", action: { type: "feed", itemId: "oat-bar" } });
    expect(fake.toasts.at(-1)).toMatch(/asleep/i);
    h.stop();
  });

  it("never overwrites a save the core rejected, until the user discards it", async () => {
    const fake = createFakePhoenix();
    fake.px.storage.set(PREVIEW_SAVE_KEY, '{"schemaVersion":99}');
    const writesBefore = fake.diskWrites;
    const h = startPlugin(fake.px, createPreviewProvider());
    expect((await h.debug.ready).kind).toBe("rejected");
    expect(fake.toasts.some((t) => /couldn't be loaded/.test(t))).toBe(true);
    for (let i = 0; i < 5; i++) await fake.wake();
    h.stop();
    await tick();
    expect(fake.store.get(PREVIEW_SAVE_KEY)).toBe('{"schemaVersion":99}');
    expect(h.debug.persistence.writesBlocked).toBe(true);
    void writesBefore;

    // Second run: the user presses "Discard unreadable save".
    const h2 = startPlugin(fake.px, createPreviewProvider());
    await h2.debug.ready;
    fake.settingsButton("discardSave");
    await tick();
    const saved = fake.store.get(PREVIEW_SAVE_KEY) as string;
    expect(new MockSimulation().load(saved).ok).toBe(true);
    h2.stop();
  });

  it("reports discard failure truthfully and retries the replacement on the next save", async () => {
    const fake = createFakePhoenix();
    const original = '{"schemaVersion":99}';
    fake.px.storage.set(PREVIEW_SAVE_KEY, original);
    const h = startPlugin(fake.px, createPreviewProvider());
    expect((await h.debug.ready).kind).toBe("rejected");
    const realSet = fake.px.storage.set;
    let fail = true;
    fake.px.storage.set = ((key: string, value: unknown) => {
      if (key === PREVIEW_SAVE_KEY && fail) {
        fail = false;
        throw new Error("disk write failed");
      }
      return realSet(key, value);
    }) as typeof realSet;
    fake.settingsButton("discardSave");
    await tick();
    expect(fake.toasts.at(-1)).toMatch(/Could not replace the old save/);
    expect(fake.store.get(PREVIEW_SAVE_KEY)).toBe(original);
    expect(h.debug.persistence.hasUnsavedChanges).toBe(true);
    expect((await h.debug.persistence.save()).ok).toBe(true);
    expect(new MockSimulation().load(fake.store.get(PREVIEW_SAVE_KEY) as string).ok).toBe(true);
    h.stop();
  });

  it("a failed initial read blocks periodic and unload saves of the simulation (review R3)", async () => {
    const fake = createFakePhoenix();
    fake.px.storage.set(PREVIEW_SAVE_KEY, mockSave({ condition: "sleeping" }));
    const realGet = fake.px.storage.get;
    fake.px.storage.get = ((k: string) => {
      if (k === PREVIEW_SAVE_KEY) throw new Error("io error");
      return realGet(k);
    }) as typeof realGet;
    const h = startPlugin(fake.px, createPreviewProvider());
    expect((await h.debug.ready).kind).toBe("unavailable");
    for (let i = 0; i < 40; i++) {
      await fake.wake();
    }
    h.stop();
    await tick();
    expect(fake.store.get(PREVIEW_SAVE_KEY)).toBe(mockSave({ condition: "sleeping" }));
  });

  it("rejects oversized saves without parsing them", async () => {
    const fake = createFakePhoenix();
    fake.px.storage.set(PREVIEW_SAVE_KEY, "x".repeat(70_000));
    const h = startPlugin(fake.px, createPreviewProvider());
    expect(await h.debug.ready).toEqual({ kind: "rejected", reason: "save-too-large" });
    h.stop();
  });

  it("caps offline catch-up to one core tick (300 s)", async () => {
    const fake = createFakePhoenix();
    fake.px.storage.set(PREVIEW_SAVE_KEY, mockSave());
    fake.px.storage.set(STORAGE_KEYS.client, { v: 1, lastSeenAt: Date.now() - 10 * 3600_000 });
    const h = startPlugin(fake.px, createPreviewProvider());
    await h.debug.ready;
    // Mock advances revision once per simulated second.
    expect(h.debug.sim.snapshot().revision).toBe(300);
    h.stop();
  });

  it("repeated start/stop leaves no nodes or view listeners, and nothing runs after stop (gate B)", async () => {
    const fake = createFakePhoenix();
    for (let round = 0; round < 3; round++) {
      const h = startPlugin(fake.px, createPreviewProvider());
      await h.debug.ready;
      for (let i = 0; i < 5; i++) await fake.wake();
      h.stop();
      await tick();
      expect(fake.nodes.size).toBe(0);
      for (const e of ["press", "longPress", "pan", "drag", "layout"] as const) expect(fake.hasEventHandlers(e), e).toBe(false);
      const writes = fake.diskWrites;
      const updates = fake.updates.length;
      // Gateway listeners cannot be removed (phoenix.on returns nothing); they must be inert.
      fake.emitGateway("messageCreate", { author: { id: "x" }, mentions: [] });
      await fake.wake();
      await tick();
      expect(fake.diskWrites).toBe(writes); // no post-unload saves
      expect(fake.updates.length).toBe(updates);
    }
  });

  it("a preview (mock) build never reads or overwrites a real core save (review item 3)", async () => {
    const fake = createFakePhoenix();
    const realSave = '{"schemaVersion":1,"revision":7,"petId":"pet-1","pendingMicros":5}';
    fake.px.storage.set(SIM_SAVE_KEY, realSave);
    const h = startPlugin(fake.px, createPreviewProvider());
    expect((await h.debug.ready).kind).toBe("fresh"); // looked only at the preview key
    for (let i = 0; i < 5; i++) await fake.wake();
    h.stop();
    await tick();
    expect(fake.store.get(SIM_SAVE_KEY)).toBe(realSave);
    expect(typeof fake.store.get(PREVIEW_SAVE_KEY)).toBe("string");
  });

  it("the unload save reaches storage before stop() returns, even with a write in flight", async () => {
    const fake = createFakePhoenix();
    const h = startPlugin(fake.px, createPreviewProvider());
    await h.debug.ready;
    void h.debug.persistence.save(); // in flight
    h.debug.sim.dispatch({ type: "rest" });
    h.stop(); // no awaiting: queued promises may never run after unload
    const saved = fake.store.get(PREVIEW_SAVE_KEY) as string;
    expect(JSON.parse(saved).condition).toBe("sleeping");
  });

  it("falls back to menus only when the raw view tree is unavailable", async () => {
    const fake = createFakePhoenix({ hooks: false });
    const h = startPlugin(fake.px, createPreviewProvider());
    await h.debug.ready;
    expect(h.debug.pet).toBeNull();
    expect(fake.logs.some((l) => /menus only/.test(l))).toBe(true);
    h.stop();
  });

  it("does not write to disk every frame", async () => {
    const fake = createFakePhoenix();
    const h = startPlugin(fake.px, createPreviewProvider());
    for (let i = 0; i < 30; i++) await fake.wake();
    expect(fake.diskWrites).toBeLessThanOrEqual(1);
    h.stop();
  });
});
