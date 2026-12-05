import { CONTRACT_VERSION } from "../shared/contract";
import type {
  ActionResult, InventoryEntry, PetAction, PetCondition, PetSnapshot, PetStats, SimulationPort,
} from "../shared/contract";

const MICROSECONDS_PER_SECOND = 1_000_000;
const MAX_ELAPSED_SECONDS = 300;
const RESUPPLY_QUANTITY = 2;
const STAT_KEYS = ["health", "satiety", "hydration", "energy", "happiness"] as const;
const ITEMS = [
  { id: "oat-bar", action: "feed", stat: "satiety", restore: 30, initialQuantity: 5 },
  { id: "water-flask", action: "drink", stat: "hydration", restore: 45, initialQuantity: 5 },
] as const;

const clamp = (value: number) => Math.max(0, Math.min(100, value));
type MutableStats = { -readonly [Key in keyof PetStats]: PetStats[Key] };
type MutableEntry = { -readonly [Key in keyof InventoryEntry]: InventoryEntry[Key] };

interface State {
  revision: number;
  petId: string;
  stats: MutableStats;
  condition: PetCondition;
  inventory: MutableEntry[];
  pendingMicros: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isInteger(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= min && value <= max;
}

function isPetId(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && value.length <= 128;
}

function isCondition(value: unknown): value is PetCondition {
  return value === "awake" || value === "sleeping" || value === "incapacitated" || value === "dead";
}

function decodeSave(value: unknown): State | undefined {
  if (!isRecord(value) || value.schemaVersion !== CONTRACT_VERSION
    || !isInteger(value.revision, 0, Number.MAX_SAFE_INTEGER)
    || !isInteger(value.pendingMicros, 0, MICROSECONDS_PER_SECOND - 1)
    || !isPetId(value.petId) || !isCondition(value.condition) || !isRecord(value.stats)
    || !Array.isArray(value.inventory) || value.inventory.length > ITEMS.length) return;

  const stats = {} as MutableStats;
  for (const key of STAT_KEYS) {
    const stat = value.stats[key];
    if (typeof stat !== "number" || !Number.isFinite(stat) || stat < 0 || stat > 100) return;
    stats[key] = stat;
  }
  const isUnresponsive = value.condition === "incapacitated" || value.condition === "dead";
  if ((stats.health === 0) !== isUnresponsive || (value.condition === "awake" && stats.energy === 0)) return;

  const inventory: MutableEntry[] = [];
  for (const entry of value.inventory as unknown[]) {
    if (!isRecord(entry)) return;
    const item = ITEMS.find(candidate => candidate.id === entry.itemId);
    if (!item || !isInteger(entry.quantity, 1, item.initialQuantity)
      || inventory.some(stack => stack.itemId === item.id)) return;
    inventory.push({ itemId: item.id, quantity: entry.quantity });
  }
  return {
    revision: value.revision,
    petId: value.petId,
    stats,
    condition: value.condition,
    inventory,
    pendingMicros: value.pendingMicros,
  };
}

function step(state: State): void {
  const { stats, condition } = state;
  if (condition === "dead") return;
  const resting = condition !== "awake";
  stats.satiety = clamp(stats.satiety - (resting ? 0.015 : 0.03));
  stats.hydration = clamp(stats.hydration - (resting ? 0.025 : 0.05));
  stats.energy = clamp(stats.energy + (resting ? 0.16 : -0.04));
  const deprived = stats.satiety === 0 || stats.hydration === 0;
  stats.health = clamp(stats.health + (deprived ? -0.2 : resting ? 0.08 : 0.02));
  stats.happiness = clamp(stats.happiness + (deprived ? -0.08 : resting ? 0.025 : 0));
  if (stats.health === 0) state.condition = "incapacitated";
  else if (condition === "incapacitated" || (condition === "sleeping" && stats.energy === 100)) {
    state.condition = "awake";
  } else if (condition === "awake" && stats.energy === 0) {
    state.condition = "sleeping";
  }
}

export class Simulation implements SimulationPort {
  private state: State;

  constructor(petId = "pet-1") {
    if (!isPetId(petId)) throw new RangeError("Invalid pet ID");
    this.state = {
      revision: 0,
      petId,
      stats: { health: 100, satiety: 75, hydration: 75, energy: 75, happiness: 75 },
      condition: "awake",
      inventory: ITEMS.map(item => ({ itemId: item.id, quantity: item.initialQuantity })),
      pendingMicros: 0,
    };
  }

  snapshot(): PetSnapshot {
    const { revision, petId, stats, condition, inventory } = this.state;
    return {
      schemaVersion: CONTRACT_VERSION,
      revision,
      petId,
      stats: { ...stats },
      condition,
      inventory: inventory.map(entry => ({ ...entry })),
    };
  }

  tick(elapsedSeconds: number): PetSnapshot {
    if (Number.isFinite(elapsedSeconds) && elapsedSeconds > 0 && this.state.condition !== "dead") {
      const elapsedMicros = Math.round(Math.min(MAX_ELAPSED_SECONDS, elapsedSeconds) * MICROSECONDS_PER_SECOND);
      const total = this.state.pendingMicros + elapsedMicros;
      const steps = Math.floor(total / MICROSECONDS_PER_SECOND);
      if (steps <= Number.MAX_SAFE_INTEGER - this.state.revision) {
        this.state.pendingMicros = total % MICROSECONDS_PER_SECOND;
        for (let i = 0; i < steps; i++) step(this.state);
        this.state.revision += steps;
      }
    }
    return this.snapshot();
  }

  dispatch(action: PetAction): ActionResult {
    if (!isRecord(action)) return this.fail("invalid-action");
    const state = this.state;
    if (state.condition === "dead") return this.fail("pet-dead");
    if (state.revision === Number.MAX_SAFE_INTEGER) return this.fail("revision-limit");

    switch (action.type) {
      case "resupply": {
        const missing = ITEMS.filter(item => !state.inventory.some(stack => stack.itemId === item.id));
        if (missing.length === 0) return this.fail("supplies-available");
        state.inventory.push(...missing.map(item => ({ itemId: item.id, quantity: RESUPPLY_QUANTITY })));
        break;
      }
      case "rest":
        if (state.condition !== "awake") return this.fail("cannot-rest");
        state.condition = "sleeping";
        break;
      case "wake":
        if (state.condition !== "sleeping" || state.stats.energy === 0) return this.fail("cannot-wake");
        state.condition = "awake";
        break;
      case "feed":
      case "drink": {
        if (state.condition === "sleeping") return this.fail("pet-sleeping");
        const item = ITEMS.find(candidate => candidate.id === action.itemId && candidate.action === action.type);
        if (!item) return this.fail("invalid-item");
        const index = state.inventory.findIndex(entry => entry.itemId === item.id);
        if (index === -1) return this.fail("out-of-stock");
        if (state.stats[item.stat] === 100) return this.fail("stat-full");
        state.stats[item.stat] = clamp(state.stats[item.stat] + item.restore);
        const stack = state.inventory[index];
        stack.quantity--;
        if (stack.quantity === 0) state.inventory.splice(index, 1);
        break;
      }
      default:
        return this.fail("invalid-action");
    }
    state.revision++;
    return { ok: true, snapshot: this.snapshot() };
  }

  save(): string {
    return JSON.stringify({ ...this.snapshot(), pendingMicros: this.state.pendingMicros });
  }

  load(serialized: string): ActionResult {
    if (typeof serialized !== "string") return this.fail("invalid-save");
    let parsed: unknown;
    try {
      parsed = JSON.parse(serialized);
    } catch {
      return this.fail("invalid-save");
    }
    const state = decodeSave(parsed);
    if (!state) return this.fail("invalid-save");
    this.state = state;
    return { ok: true, snapshot: this.snapshot() };
  }

  private fail(reason: string): ActionResult {
    return { ok: false, reason, snapshot: this.snapshot() };
  }
}
