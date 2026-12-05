/**
 * CORE-002 client side: the same resupply cases run against the preview mock
 * and the real core (src/core, PR #18), plus menu placement and localisation.
 * Unit level only; not a device test.
 */
import { describe, expect, it } from "vitest";
import { Simulation } from "../../src/core";
import { MockSimulation, mockSave } from "../../src/client/dev-mocks/mockSimulation";
import { createPreviewProvider } from "../../src/client/dev-mocks/previewProvider";
import { I18n } from "../../src/client/i18n";
import { SimulationHost, type OutcomeEvent } from "../../src/client/sim/simulationHost";
import { buildView, conditionText, missingSupplies } from "../../src/client/ui/viewModels";
import type { PetSnapshot, SimulationPort } from "../../src/shared/contract";
import { PREVIEW_SAVE_KEY } from "../../src/client/sim/persistence";
import { startPlugin } from "../../src/phoenix/plugin";
import { createFakePhoenix } from "./fakes/fakePhoenix";

/** Drains every stack through the public API: feed/drink until out of stock, waiting out "stat-full". */
function drain(host: SimulationHost) {
  for (let guard = 0; guard < 5000 && host.snapshot().inventory.length > 0; guard++) {
    const s = host.snapshot();
    if (s.condition !== "awake") {
      if (s.condition === "sleeping") host.dispatch({ type: "wake" });
      host.tick(300);
      continue;
    }
    for (const e of s.inventory) host.dispatch({ type: e.itemId === "oat-bar" ? "feed" : "drink", itemId: e.itemId });
    host.tick(300);
  }
  expect(host.snapshot().inventory).toEqual([]);
}

const ports: [string, () => SimulationPort][] = [
  ["preview mock", () => new MockSimulation()],
  ["real core", () => new Simulation()],
];

describe.each(ports)("resupply parity: %s", (_name, make) => {
  it("refuses while both stacks are present, without changing state", () => {
    const host = new SimulationHost(make());
    const before = host.save();
    const events: OutcomeEvent[] = [];
    host.onEvent((e) => events.push(e));
    const r = host.dispatch({ type: "resupply" });
    expect(r.ok).toBe(false);
    expect(!r.ok && r.reason).toBe("supplies-available");
    expect(host.save()).toBe(before);
    expect(events).toEqual([{ type: "refused", action: "resupply", reason: "supplies-available" }]);
  });

  it("recreates only absent stacks with 2 each, emits resupplied, and leaves vitals alone", () => {
    const host = new SimulationHost(make());
    drain(host);
    const vitals = host.snapshot().stats;
    const cond = host.snapshot().condition;
    const events: OutcomeEvent[] = [];
    host.onEvent((e) => events.push(e));
    const r = host.dispatch({ type: "resupply" });
    expect(r.ok).toBe(true);
    const s = host.snapshot();
    expect(s.inventory).toEqual([
      { itemId: "oat-bar", quantity: 2 },
      { itemId: "water-flask", quantity: 2 },
    ]);
    expect(s.stats).toEqual(vitals);
    expect(s.condition).toBe(cond);
    expect(events).toContainEqual({ type: "resupplied", itemIds: ["oat-bar", "water-flask"] });
    // An immediate repeat cannot accumulate supplies.
    const again = host.dispatch({ type: "resupply" });
    expect(!again.ok && again.reason).toBe("supplies-available");
  });

  it("is allowed while sleeping", () => {
    const host = new SimulationHost(make());
    drain(host);
    if (host.snapshot().condition === "awake") host.dispatch({ type: "rest" });
    expect(host.snapshot().condition).toBe("sleeping");
    expect(host.dispatch({ type: "resupply" }).ok).toBe(true);
  });
});

describe("CORE-002 acceptance through the client host (real core)", () => {
  it("incapacitated with both stocks empty: Restock -> Feed -> Drink -> recovers", () => {
    const host = new SimulationHost(new Simulation());
    drain(host);
    for (let i = 0; i < 20 && host.snapshot().condition !== "incapacitated"; i++) {
      if (host.snapshot().condition === "sleeping") host.dispatch({ type: "wake" });
      host.tick(300);
    }
    expect(host.snapshot().condition).toBe("incapacitated");
    expect(host.dispatch({ type: "feed", itemId: "oat-bar" })).toMatchObject({ ok: false, reason: "out-of-stock" });
    const events: OutcomeEvent[] = [];
    host.onEvent((e) => events.push(e));
    expect(host.dispatch({ type: "resupply" }).ok).toBe(true);
    expect(host.snapshot().condition).toBe("incapacitated"); // resupply alone heals nothing
    expect(host.dispatch({ type: "feed", itemId: "oat-bar" }).ok).toBe(true);
    expect(host.dispatch({ type: "drink", itemId: "water-flask" }).ok).toBe(true);
    host.tick(1);
    expect(host.snapshot().condition).toBe("awake");
    expect(events.map((e) => e.type)).toEqual(["resupplied", "ate", "drank", "recovered"]);
  });
});

describe("resupply UI", () => {
  const snap = (inventory: { itemId: string; quantity: number }[], condition: PetSnapshot["condition"] = "awake") => {
    const m = new MockSimulation();
    m.load(mockSave({ inventory, condition }));
    return m.snapshot();
  };
  const ctx = (locale: "en" | "ko") => ({ i18n: new I18n(locale), petName: "Pet", petVisible: true, mock: false, palette: "slate" });

  it("appends Restock to the main menu only when something is missing, keeping indices 0-8 stable", () => {
    const full = buildView("main", undefined, snap([{ itemId: "oat-bar", quantity: 5 }, { itemId: "water-flask", quantity: 5 }]), ctx("en"));
    const partial = buildView("main", undefined, snap([{ itemId: "oat-bar", quantity: 1 }]), ctx("en"));
    if (full.kind !== "choice" || partial.kind !== "choice") throw new Error("main must be a choice");
    expect(full.options.map((o) => o.label)).not.toContain("Restock supplies");
    expect(partial.options.slice(0, full.options.length).map((o) => o.label)).toEqual(full.options.map((o) => o.label));
    expect(partial.options.at(-1)).toMatchObject({ label: "Restock supplies", action: { kind: "dispatch", action: { type: "resupply" } } });
  });

  it("offers Restock on the inventory page, including when it is empty", () => {
    for (const inv of [[], [{ itemId: "oat-bar", quantity: 3 }]]) {
      const v = buildView("inventory", undefined, snap(inv), ctx("ko"));
      if (v.kind !== "page") throw new Error("inventory must be a page");
      const labels = v.sections.flatMap((s) => (s.type === "buttons" ? s.buttons.map((b) => b.label) : []));
      expect(labels).toContain("보급품 채우기");
    }
  });

  it("an incapacitated pet with an empty stock shows the restock hint (the case CORE-002 fixes)", () => {
    const s = snap([], "incapacitated");
    expect(missingSupplies(s)).toEqual(["oat-bar", "water-flask"]);
    expect(conditionText(s, new I18n("en"))).toMatch(/restock from the menu/);
    expect(conditionText(s, new I18n("ko"))).toMatch(/보급품/);
  });

  it("end to end in the plugin (preview): Restock from the menu toasts success, then refuses a repeat", async () => {
    const fake = createFakePhoenix();
    fake.px.storage.set(PREVIEW_SAVE_KEY, mockSave({ inventory: [], condition: "incapacitated" }));
    const h = startPlugin(fake.px, createPreviewProvider());
    expect((await h.debug.ready).kind).toBe("restored");
    await h.debug.menus.run({ kind: "dispatch", action: { type: "resupply" } });
    expect(fake.toasts.at(-1)).toBe("Supplies restocked.");
    await h.debug.menus.run({ kind: "dispatch", action: { type: "resupply" } });
    expect(fake.toasts.at(-1)).toMatch(/still have food and water/);
    await h.debug.menus.run({ kind: "dispatch", action: { type: "feed", itemId: "oat-bar" } });
    expect(fake.toasts.at(-1)).toBe("Done");
    h.stop();
  });
});
