/**
 * Client-side owner of a shared `SimulationPort` (src/shared/contract.ts).
 *
 * The port is pull-only: snapshot(), tick(), dispatch(), save(), load(). This
 * wrapper adds what the client needs on top of it without touching gameplay:
 *  - change notification (re-reads the snapshot after every tick/dispatch and
 *    notifies when `revision` or `condition` changed),
 *  - cosmetic outcome events derived from successful actions and condition
 *    transitions ("ate", "fellAsleep", ...), used only to pick animations,
 *  - a deliberate catch-up policy for long gaps (see `maxCatchUpSeconds`).
 *
 * It never computes stats, never mutates a snapshot, and never retries or
 * "fixes" a refused action: the core is authoritative.
 */
import type { ActionResult, PetAction, PetCondition, PetSnapshot, SimulationPort } from "../../shared/contract";

export type OutcomeEvent =
  | { type: "ate"; itemId: string }
  | { type: "drank"; itemId: string }
  /** CORE-002: item ids whose stacks the core recreated. Inventory only; no vitals change. */
  | { type: "resupplied"; itemIds: string[] }
  | { type: "fellAsleep"; voluntary: boolean }
  | { type: "wokeUp"; voluntary: boolean }
  | { type: "incapacitated" }
  | { type: "recovered" }
  | { type: "died" }
  | { type: "refused"; action: PetAction["type"]; reason: string };

export interface SimulationHostOptions {
  /**
   * Upper bound for one catch-up after the plugin was suspended or closed.
   * The core caps each tick at 300 s (docs/API_CONTRACT.md); the client
   * deliberately applies at most one capped call per gap instead of looping,
   * so a pet is never starved by hours of unseen offline time. This is a
   * product decision recorded in the handoff; change it here only.
   */
  maxCatchUpSeconds?: number;
}

export const DEFAULT_MAX_CATCH_UP_SECONDS = 300;

export class SimulationHost {
  private snap: PetSnapshot;
  private readonly snapListeners = new Set<(s: PetSnapshot) => void>();
  private readonly eventListeners = new Set<(e: OutcomeEvent) => void>();
  readonly maxCatchUpSeconds: number;

  constructor(
    private readonly port: SimulationPort,
    opts: SimulationHostOptions = {},
  ) {
    this.maxCatchUpSeconds = opts.maxCatchUpSeconds ?? DEFAULT_MAX_CATCH_UP_SECONDS;
    this.snap = port.snapshot();
  }

  /** Last snapshot read from the core. Detached and read-only. */
  snapshot(): PetSnapshot {
    return this.snap;
  }

  subscribe(cb: (s: PetSnapshot) => void): () => void {
    this.snapListeners.add(cb);
    return () => this.snapListeners.delete(cb);
  }

  onEvent(cb: (e: OutcomeEvent) => void): () => void {
    this.eventListeners.add(cb);
    return () => this.eventListeners.delete(cb);
  }

  /** Per-frame time. Non-finite or non-positive values are ignored. */
  tick(elapsedSeconds: number): PetSnapshot {
    if (!(elapsedSeconds > 0) || !Number.isFinite(elapsedSeconds)) return this.snap;
    this.accept(this.port.tick(Math.min(elapsedSeconds, this.maxCatchUpSeconds)), true);
    return this.snap;
  }

  /** Time the plugin did not see (closed, suspended). Capped by policy. */
  catchUp(elapsedSeconds: number): number {
    if (!(elapsedSeconds > 0) || !Number.isFinite(elapsedSeconds)) return 0;
    const applied = Math.min(elapsedSeconds, this.maxCatchUpSeconds);
    this.tick(applied);
    return applied;
  }

  dispatch(action: PetAction): ActionResult {
    const result = this.port.dispatch(action);
    if (!result.ok) {
      this.emit({ type: "refused", action: action.type, reason: result.reason });
      this.accept(result.snapshot, false);
      return result;
    }
    if (action.type === "feed") this.emit({ type: "ate", itemId: action.itemId });
    if (action.type === "drink") this.emit({ type: "drank", itemId: action.itemId });
    if (action.type === "resupply") {
      const before = new Set(this.snap.inventory.map((e) => e.itemId));
      this.emit({ type: "resupplied", itemIds: result.snapshot.inventory.filter((e) => !before.has(e.itemId)).map((e) => e.itemId) });
    }
    this.accept(result.snapshot, false, action.type === "rest" || action.type === "wake");
    return result;
  }

  save(): string {
    return this.port.save();
  }

  /** Replaces state only if the core accepts the data. */
  load(serialized: string): ActionResult {
    const r = this.port.load(serialized);
    // A rejected load leaves the core unchanged; the snapshot is still current.
    this.snap = r.snapshot;
    if (r.ok) for (const l of this.snapListeners) l(this.snap);
    return r;
  }

  private accept(next: PetSnapshot, fromTime: boolean, voluntary = false) {
    const prev = this.snap;
    if (next.revision === prev.revision && next.condition === prev.condition) {
      this.snap = next;
      return;
    }
    this.snap = next;
    if (prev.condition !== next.condition) this.emitTransition(prev.condition, next.condition, voluntary && !fromTime);
    for (const l of this.snapListeners) l(next);
  }

  private emitTransition(from: PetCondition, to: PetCondition, voluntary: boolean) {
    if (to === "sleeping") this.emit({ type: "fellAsleep", voluntary });
    else if (to === "incapacitated") this.emit({ type: "incapacitated" });
    else if (to === "dead") this.emit({ type: "died" });
    else if (to === "awake" && from === "sleeping") this.emit({ type: "wokeUp", voluntary });
    else if (to === "awake" && from === "incapacitated") this.emit({ type: "recovered" });
  }

  private emit(e: OutcomeEvent) {
    for (const l of this.eventListeners) l(e);
  }
}
