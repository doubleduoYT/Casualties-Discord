import { describe, expect, it } from "vitest";
import { startPlugin } from "../../src/phoenix/plugin";
import { STORAGE_KEYS } from "../../src/phoenix/storage";
import { createFakePhoenix } from "./fakes/fakePhoenix";

describe("plugin entry (fake Sunbird host)", () => {
  it("starts, draws the pet, runs frames, opens menus, and unloads cleanly", async () => {
    const fake = createFakePhoenix();
    const h = startPlugin(fake.px);
    expect(h.debug.pet).not.toBeNull();
    expect(fake.nodesWithLabel("pet.body")).toHaveLength(1);
    for (let i = 0; i < 20; i++) await fake.wake();
    expect(h.debug.frames).toBeGreaterThan(5);
    expect(fake.updates.length).toBeGreaterThan(0);

    // long press on the pet opens the native menu; pick "Status" (index 0)
    fake.chooseQueue.push(0);
    const body = fake.nodesWithLabel("pet.body")[0];
    fake.emitView("longPress", body.id);
    await new Promise((r) => setTimeout(r, 0));
    expect(fake.chooseCalls.length).toBe(1);
    expect(fake.pages.at(-1)?.title).toMatch(/status/);

    h.stop();
    expect(fake.nodes.size).toBe(0);
    expect(fake.store.has(STORAGE_KEYS.sim)).toBe(true);
    expect(fake.store.has(STORAGE_KEYS.client)).toBe(true);
    const frames = h.debug.frames;
    await fake.wake();
    expect(h.debug.frames).toBe(frames);
  });

  it("restores saved simulation state through the provider on the next load", async () => {
    const fake = createFakePhoenix();
    const h = startPlugin(fake.px);
    fake.chooseQueue.push(5); // main menu index 5: sleep
    const body = fake.nodesWithLabel("pet.body")[0];
    fake.emitView("longPress", body.id);
    await new Promise((r) => setTimeout(r, 0));
    expect(fake.toasts.at(-1)).toBe("Done");
    h.stop();

    const again = createFakePhoenix();
    for (const [k, v] of fake.store) again.px.storage.set(k, v);
    const h2 = startPlugin(again.px);
    expect(h2.debug.pet!.presentation.sleeping).toBe(true);
    h2.stop();
  });

  it("falls back to menus only when the raw view tree is unavailable", () => {
    const fake = createFakePhoenix({ hooks: false });
    const h = startPlugin(fake.px);
    expect(h.debug.pet).toBeNull();
    expect(fake.logs.some((l) => /menus only/.test(l))).toBe(true);
    h.stop();
  });

  it("does not write to disk every frame", async () => {
    const fake = createFakePhoenix();
    const h = startPlugin(fake.px);
    for (let i = 0; i < 30; i++) await fake.wake();
    expect(fake.diskWrites).toBeLessThanOrEqual(1);
    h.stop();
  });
});
