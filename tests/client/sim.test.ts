import { describe, expect, it, vi } from "vitest";
import type { StoragePort } from "../../src/shared/contract";
import { MockSimulation, mockSave } from "../../src/client/dev-mocks/mockSimulation";
import { SavePersistence } from "../../src/client/sim/persistence";
import { SimulationHost, type OutcomeEvent } from "../../src/client/sim/simulationHost";

function memStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  const pending: (() => void)[] = [];
  let manual = false;
  const port: StoragePort & { data: Map<string, string>; writes: string[] } = {
    data,
    writes: [],
    async read(k) {
      return data.get(k) ?? null;
    },
    write(k, v) {
      port.writes.push(v);
      if (!manual) {
        data.set(k, v);
        return Promise.resolve();
      }
      return new Promise<void>((r) =>
        pending.push(() => {
          data.set(k, v);
          r();
        }),
      );
    },
  };
  return {
    port,
    holdWrites: () => (manual = true),
    releaseOne: () => pending.shift()?.(),
    pendingCount: () => pending.length,
  };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe("SimulationHost", () => {
  it("reads snapshots, notifies on change, and caps per-call time", () => {
    const port = new MockSimulation();
    const tick = vi.spyOn(port, "tick");
    const host = new SimulationHost(port);
    const seen = vi.fn();
    host.subscribe(seen);
    host.tick(0.5);
    expect(seen).not.toHaveBeenCalled(); // no whole step yet
    host.tick(0.6);
    expect(seen).toHaveBeenCalledTimes(1);
    host.tick(10_000);
    expect(tick).toHaveBeenLastCalledWith(300);
    host.tick(NaN);
    host.tick(-1);
    expect(tick).toHaveBeenCalledTimes(3);
  });

  it("derives cosmetic outcome events without inventing state", () => {
    const host = new SimulationHost(new MockSimulation());
    const events: OutcomeEvent[] = [];
    host.onEvent((e) => events.push(e));
    host.dispatch({ type: "feed", itemId: "oat-bar" });
    host.dispatch({ type: "rest" });
    host.dispatch({ type: "feed", itemId: "oat-bar" }); // refused: sleeping
    host.dispatch({ type: "wake" });
    expect(events).toEqual([
      { type: "ate", itemId: "oat-bar" },
      { type: "fellAsleep", voluntary: true },
      { type: "refused", action: "feed", reason: "pet-sleeping" },
      { type: "wokeUp", voluntary: true },
    ]);
  });

  it("reports condition changes caused by time", () => {
    const port = new MockSimulation();
    port.load(mockSave({ stats: { energy: 0.04 } }));
    const host = new SimulationHost(port);
    const events: OutcomeEvent[] = [];
    host.onEvent((e) => events.push(e));
    host.tick(2);
    expect(events).toContainEqual({ type: "fellAsleep", voluntary: false });
  });

  it("catch-up is capped by policy", () => {
    const host = new SimulationHost(new MockSimulation(), { maxCatchUpSeconds: 120 });
    expect(host.catchUp(36_000)).toBe(120);
    expect(host.snapshot().revision).toBe(120);
    expect(host.catchUp(-5)).toBe(0);
  });

  it("a rejected load leaves state and listeners untouched", () => {
    const host = new SimulationHost(new MockSimulation());
    const seen = vi.fn();
    host.subscribe(seen);
    const before = host.save();
    expect(host.load("{nope").ok).toBe(false);
    expect(host.save()).toBe(before);
    expect(seen).not.toHaveBeenCalled();
  });
});

describe("SavePersistence (StoragePort)", () => {
  it("stores the core's opaque string verbatim and restores it", async () => {
    const s = memStorage();
    const host = new SimulationHost(new MockSimulation());
    host.dispatch({ type: "rest" });
    const p = new SavePersistence(s.port, host);
    expect(await p.load()).toEqual({ kind: "fresh" });
    await p.save();
    expect(s.port.data.get("sim.v1")).toBe(host.save());

    const host2 = new SimulationHost(new MockSimulation());
    const p2 = new SavePersistence(s.port, host2);
    expect(await p2.load()).toEqual({ kind: "restored" });
    expect(host2.snapshot().condition).toBe("sleeping");
  });

  it("serialises writes: one in flight, newest wins, unchanged skipped", async () => {
    const s = memStorage();
    const host = new SimulationHost(new MockSimulation());
    const p = new SavePersistence(s.port, host);
    await p.load();
    s.holdWrites();
    void p.save();
    host.dispatch({ type: "feed", itemId: "oat-bar" });
    void p.save();
    host.dispatch({ type: "drink", itemId: "water-flask" });
    const last = p.save();
    expect(s.pendingCount()).toBe(1); // only the first write started
    s.releaseOne();
    await flush();
    expect(s.pendingCount()).toBe(1); // then only the newest queued value
    s.releaseOne();
    await last;
    expect(s.port.writes).toHaveLength(2);
    expect(s.port.data.get("sim.v1")).toBe(host.save());
    await p.save(); // unchanged
    expect(s.port.writes).toHaveLength(2);
  });

  it("blocks writes after a rejected or unreadable save until allowed", async () => {
    const s = memStorage({ "sim.v1": "garbage" });
    const host = new SimulationHost(new MockSimulation());
    const p = new SavePersistence(s.port, host);
    expect(await p.load()).toEqual({ kind: "rejected", reason: "invalid-save" });
    await p.save();
    expect(s.port.data.get("sim.v1")).toBe("garbage");
    p.allowOverwrite();
    await p.save();
    expect(s.port.data.get("sim.v1")).toBe(host.save());

    const broken: StoragePort = { read: () => Promise.reject(new Error("io")), write: vi.fn(() => Promise.resolve()) };
    const p2 = new SavePersistence(broken, new SimulationHost(new MockSimulation()));
    expect((await p2.load()).kind).toBe("unavailable");
    await p2.save();
    expect(broken.write).not.toHaveBeenCalled();
  });

  it("a failed write is not treated as saved and is retried", async () => {
    const data = new Map<string, string>();
    let fail = true;
    const port: StoragePort = {
      read: async () => null,
      write: async (k, v) => {
        if (fail) {
          fail = false;
          throw new Error("disk full");
        }
        data.set(k, v);
      },
    };
    const host = new SimulationHost(new MockSimulation());
    const p = new SavePersistence(port, host);
    await p.load();
    await p.save();
    expect(p.lastError).toMatch(/disk full/);
    expect(data.size).toBe(0);
    await p.save(); // same state: still written because the first write failed
    expect(data.get("sim.v1")).toBe(host.save());
    expect(p.lastError).toBeNull();
  });
});
