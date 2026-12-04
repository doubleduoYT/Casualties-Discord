/**
 * Rate-limited local Discord activity, for COSMETIC pet reactions only.
 *
 * MVP rule (docs/ARCHITECTURE.md): no Discord activity rewards, and no
 * Discord data in shared state. So nothing here reaches the simulation.
 * Callers pass only an activity *kind*: no message content, user, guild or
 * channel identifiers reach this module. Nothing is stored or sent anywhere.
 */
export type DiscordActivityKind =
  | "messageSent"
  | "messageReceived"
  | "mentionReceived"
  | "reactionAdded"
  | "channelChanged"
  | "voiceJoined"
  | "voiceLeft"
  | "appForeground"
  | "appBackground";

export class DiscordActivityBridge {
  private counts = new Map<DiscordActivityKind, number>();
  private elapsed = 0;
  private listeners = new Set<(kind: DiscordActivityKind) => void>();
  enabled = true;

  constructor(
    /** Seconds per rate window. */
    readonly windowSeconds = 5,
    /** Reactions per kind per window, so busy channels cannot spam the pet. */
    readonly capPerWindow = 3,
  ) {}

  record(kind: DiscordActivityKind) {
    if (!this.enabled) return;
    const n = this.counts.get(kind) ?? 0;
    if (n >= this.capPerWindow) return;
    this.counts.set(kind, n + 1);
    for (const l of this.listeners) l(kind);
  }

  onRecord(cb: (kind: DiscordActivityKind) => void) {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  update(dt: number) {
    this.elapsed += dt;
    if (this.elapsed < this.windowSeconds) return;
    this.elapsed = 0;
    this.counts.clear();
  }

  pending(kind: DiscordActivityKind) {
    return this.counts.get(kind) ?? 0;
  }
}
