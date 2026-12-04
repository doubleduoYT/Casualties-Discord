import type { DiscordActivityKind, SimulationApi } from "../contracts/simulation";

/**
 * Coalesces local Discord activity into coarse counts for the simulation.
 *
 * Privacy: callers pass only an activity *kind*. No message content, user,
 * guild or channel identifiers ever reach this module, nothing is stored, and
 * nothing is sent off the device. Everything stays inside the plugin.
 */
export class DiscordActivityBridge {
  private counts = new Map<DiscordActivityKind, number>();
  private elapsed = 0;
  private listeners = new Set<(kind: DiscordActivityKind) => void>();
  enabled = true;

  constructor(
    private readonly sim: SimulationApi,
    /** Seconds between flushes to the simulation. */
    readonly windowSeconds = 5,
    /** Per-kind cap per window, so spammy channels cannot dominate. */
    readonly capPerWindow = 10,
  ) {}

  record(kind: DiscordActivityKind) {
    if (!this.enabled) return;
    const n = this.counts.get(kind) ?? 0;
    if (n < this.capPerWindow) this.counts.set(kind, n + 1);
    for (const l of this.listeners) l(kind);
  }

  /** Immediate notification (for cosmetic pet reactions). */
  onRecord(cb: (kind: DiscordActivityKind) => void) {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  update(dt: number) {
    this.elapsed += dt;
    if (this.elapsed < this.windowSeconds) return;
    this.elapsed = 0;
    this.flush();
  }

  flush() {
    for (const [kind, count] of this.counts) if (count > 0) this.sim.dispatch({ type: "discordActivity", kind, count });
    this.counts.clear();
  }

  pending(kind: DiscordActivityKind) {
    return this.counts.get(kind) ?? 0;
  }
}
