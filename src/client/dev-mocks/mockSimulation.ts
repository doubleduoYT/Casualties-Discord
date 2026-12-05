/**
 * DEVELOPMENT MOCK of the shared `SimulationPort` — NOT the game simulation.
 *
 * Exists only so the client can run and be tested before Codex's core
 * (PR #1, `Simulation` in src/core) is merged into develop. It deliberately
 * models almost nothing: stats drift linearly so the UI visibly changes, and
 * actions/reason codes mirror the core's public behaviour (item ids
 * `oat-bar` / `water-flask`, reasons such as `out-of-stock`) so the same UI
 * paths are exercised. All numbers are placeholders, not game design.
 *
 * Imported only by previewProvider.ts (preview build) and tests. INT-001
 * adds the production entry with the real core; this file is never bundled there.
 */
import { CONTRACT_VERSION, type ActionResult, type PetAction, type PetCondition, type PetSnapshot, type PetStats, type SimulationPort } from "../../shared/contract";

export const MOCK_PROVIDER_ID = "dev-mock";
export const MOCK_ITEMS = { food: "oat-bar", water: "water-flask" } as const;

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

interface MockState {
  revision: number;
  petId: string;
  stats: Mutable<PetStats>;
  condition: PetCondition;
  inventory: { itemId: string; quantity: number }[];
}

const clamp = (v: number) => Math.max(0, Math.min(100, v));

export class MockSimulation implements SimulationPort {
  private s: MockState = {
    revision: 0,
    petId: "mock-pet",
    stats: { health: 100, satiety: 75, hydration: 75, energy: 75, happiness: 75 },
    condition: "awake",
    inventory: [
      { itemId: MOCK_ITEMS.food, quantity: 5 },
      { itemId: MOCK_ITEMS.water, quantity: 5 },
    ],
  };
  private carry = 0;

  snapshot(): PetSnapshot {
    const s = this.s;
    return {
      schemaVersion: CONTRACT_VERSION,
      revision: s.revision,
      petId: s.petId,
      stats: { ...s.stats },
      condition: s.condition,
      inventory: s.inventory.map((e) => ({ ...e })),
    };
  }

  tick(elapsedSeconds: number): PetSnapshot {
    if (!(elapsedSeconds > 0) || !Number.isFinite(elapsedSeconds) || this.s.condition === "dead") return this.snapshot();
    this.carry += Math.min(300, elapsedSeconds);
    const steps = Math.floor(this.carry);
    this.carry -= steps;
    const st = this.s.stats;
    for (let i = 0; i < steps; i++) {
      const sleeping = this.s.condition === "sleeping";
      st.satiety = clamp(st.satiety - 0.03);
      st.hydration = clamp(st.hydration - 0.05);
      st.energy = clamp(st.energy + (sleeping ? 0.2 : -0.05));
      if (sleeping && st.energy === 100) this.s.condition = "awake";
      if (!sleeping && st.energy === 0) this.s.condition = "sleeping";
    }
    this.s.revision += steps;
    return this.snapshot();
  }

  dispatch(action: PetAction): ActionResult {
    const s = this.s;
    if (s.condition === "dead") return this.fail("pet-dead");
    switch (action?.type) {
      case "rest":
        if (s.condition !== "awake") return this.fail("cannot-rest");
        s.condition = "sleeping";
        break;
      case "wake":
        if (s.condition !== "sleeping") return this.fail("cannot-wake");
        s.condition = "awake";
        break;
      case "resupply": {
        // Mirrors CORE-002 (#10/#18): absent stacks only, 2 each, catalog order; vitals untouched.
        const missing = [MOCK_ITEMS.food, MOCK_ITEMS.water].filter((id) => !s.inventory.some((e) => e.itemId === id));
        if (missing.length === 0) return this.fail("supplies-available");
        for (const itemId of missing) s.inventory.push({ itemId, quantity: 2 });
        break;
      }
      case "feed":
      case "drink": {
        if (s.condition === "sleeping") return this.fail("pet-sleeping");
        const expected = action.type === "feed" ? MOCK_ITEMS.food : MOCK_ITEMS.water;
        if (action.itemId !== expected) return this.fail("invalid-item");
        const stack = s.inventory.find((e) => e.itemId === expected);
        if (!stack) return this.fail("out-of-stock");
        const stat = action.type === "feed" ? "satiety" : "hydration";
        if (s.stats[stat] === 100) return this.fail("stat-full");
        s.stats[stat] = clamp(s.stats[stat] + 30);
        if (--stack.quantity === 0) s.inventory.splice(s.inventory.indexOf(stack), 1);
        break;
      }
      default:
        return this.fail("invalid-action");
    }
    s.revision++;
    return { ok: true, snapshot: this.snapshot() };
  }

  save(): string {
    return JSON.stringify({ ...this.snapshot(), mock: true });
  }

  /**
   * Accepts only its own saves (marked `mock: true`), so it can never adopt a
   * real core save. Preview builds also use a separate storage key.
   */
  load(serialized: string): ActionResult {
    try {
      const d = JSON.parse(serialized) as (Partial<PetSnapshot> & { mock?: unknown }) | null;
      if (!d || d.mock !== true) return this.fail("invalid-save");
      const conds: PetCondition[] = ["awake", "sleeping", "incapacitated", "dead"];
      if (!d || d.schemaVersion !== CONTRACT_VERSION || !d.stats || !conds.includes(d.condition as PetCondition) || !Array.isArray(d.inventory)) return this.fail("invalid-save");
      const stats = { ...this.s.stats };
      for (const k of Object.keys(stats) as (keyof PetStats)[]) {
        const v = d.stats[k];
        if (typeof v !== "number" || !(v >= 0 && v <= 100)) return this.fail("invalid-save");
        stats[k] = v;
      }
      this.s = {
        revision: typeof d.revision === "number" ? d.revision : 0,
        petId: typeof d.petId === "string" ? d.petId : "mock-pet",
        stats,
        condition: d.condition as PetCondition,
        inventory: d.inventory.map((e) => ({ itemId: String(e.itemId), quantity: Number(e.quantity) })),
      };
      return { ok: true, snapshot: this.snapshot() };
    } catch {
      return this.fail("invalid-save");
    }
  }

  private fail(reason: string): ActionResult {
    return { ok: false, reason, snapshot: this.snapshot() };
  }
}

/** Test helper: a save string for the mock with the given overrides. */
export function mockSave(over: { stats?: Partial<PetStats>; condition?: PetCondition; inventory?: { itemId: string; quantity: number }[] } = {}): string {
  const base = new MockSimulation().snapshot();
  return JSON.stringify({
    ...base,
    mock: true,
    stats: { ...base.stats, ...over.stats },
    condition: over.condition ?? base.condition,
    inventory: over.inventory ?? base.inventory,
  });
}
