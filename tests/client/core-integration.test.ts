/**
 * Client <-> real core integration (PR #1 `Simulation`). Skipped until the
 * core is merged into this branch (src/core/index.ts exists); then it runs
 * automatically as part of the client suite. The same checks passed locally
 * against Codex's core at caf6c0c (see docs/handoffs/claude.md).
 */
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { SimulationPort } from "../../src/shared/contract";
import { I18n } from "../../src/client/i18n";
import { SavePersistence } from "../../src/client/sim/persistence";
import { SimulationHost, type OutcomeEvent } from "../../src/client/sim/simulationHost";
import { buildView, ITEM_ROLES } from "../../src/client/ui/viewModels";

const corePath = resolve(__dirname, "../../src/core/index.ts");
const hasCore = existsSync(corePath);

async function realCore(id?: string): Promise<SimulationPort> {
  const mod = (await import(/* @vite-ignore */ corePath)) as { Simulation: new (id?: string) => SimulationPort };
  return new mod.Simulation(id);
}

describe.skipIf(!hasCore)("client against the real core", () => {
  it("feeds, drinks, rests and wakes through the menus' actions", async () => {
    const host = new SimulationHost(await realCore());
    const events: OutcomeEvent[] = [];
    host.onEvent((e) => events.push(e));
    const i18n = new I18n("en");
    const ctx = { i18n, petName: "P", petVisible: true, mock: false, palette: "slate" };
    for (const entry of host.snapshot().inventory) expect(ITEM_ROLES[entry.itemId], entry.itemId).toBeDefined();
    const feed = buildView("feed", undefined, host.snapshot(), ctx);
    expect(feed.kind === "choice" && feed.options[0].action).toEqual({ kind: "dispatch", action: { type: "feed", itemId: "oat-bar" } });
    expect(host.dispatch({ type: "feed", itemId: "oat-bar" }).ok).toBe(true);
    expect(host.dispatch({ type: "drink", itemId: "water-flask" }).ok).toBe(true);
    const refused = host.dispatch({ type: "feed", itemId: "oat-bar" });
    if (!refused.ok) expect(i18n.has(`reason.${refused.reason}`), refused.reason).toBe(true);
    expect(host.dispatch({ type: "rest" }).ok).toBe(true);
    expect(host.dispatch({ type: "wake" }).ok).toBe(true);
    expect(events.map((e) => e.type)).toContain("fellAsleep");
  });

  it("persists the opaque save (with private fields) and restores it exactly", async () => {
    const mem = new Map<string, string>();
    const port = { read: async (k: string) => mem.get(k) ?? null, write: async (k: string, v: string) => void mem.set(k, v) };
    const host = new SimulationHost(await realCore());
    host.tick(12.25);
    const p = new SavePersistence(port, host);
    await p.load();
    expect((await p.save()).ok).toBe(true);
    const host2 = new SimulationHost(await realCore("other"));
    expect((await new SavePersistence(port, host2).load()).kind).toBe("restored");
    expect(host2.save()).toBe(host.save());
  });

  it("every refusal reason the core produces has a localized message", async () => {
    const host = new SimulationHost(await realCore());
    const reasons = new Set<string>();
    const tryAll = () => {
      for (const a of [{ type: "rest" }, { type: "wake" }, { type: "feed", itemId: "oat-bar" }, { type: "drink", itemId: "water-flask" }, { type: "feed", itemId: "nope" }] as const) {
        const r = host.dispatch(a);
        if (!r.ok) reasons.add(r.reason);
      }
    };
    for (let i = 0; i < 300; i++) {
      tryAll();
      host.tick(300);
    }
    const i18n = new I18n("ko");
    for (const r of reasons) expect(i18n.has(`reason.${r}`), r).toBe(true);
  });
});

describe.runIf(!hasCore)("real-core integration (pending)", () => {
  it("is skipped until src/core is merged (INT-001)", () => {
    expect(hasCore).toBe(false);
  });
});
