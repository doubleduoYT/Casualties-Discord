/**
 * Saves the core's opaque `save()` string through the shared async
 * `StoragePort` (src/shared/contract.ts), one key, per the review of PR #1:
 *  - the string is stored verbatim (it carries the core's private fields),
 *  - writes are serialised: at most one in flight, the newest value wins,
 *  - unchanged values are not rewritten,
 *  - an unreadable or rejected save is NEVER overwritten automatically:
 *    writes stay blocked until the user explicitly chooses "start fresh",
 *  - oversized input is rejected before it reaches the core's JSON parser.
 */
import type { StoragePort } from "../../shared/contract";
import type { SimulationHost } from "./simulationHost";

export const SIM_SAVE_KEY = "sim.v1";
/** Far above a v1 save (a few hundred bytes); bounds parse cost on load. */
export const MAX_SAVE_BYTES = 64 * 1024;

export type LoadOutcome =
  | { kind: "fresh" }
  | { kind: "restored" }
  | { kind: "rejected"; reason: string }
  | { kind: "unavailable"; reason: string };

export class SavePersistence {
  private inFlight: Promise<void> | null = null;
  private queued: string | null = null;
  private lastWritten: string | null = null;
  private blocked = false;
  writes = 0;
  lastError: string | null = null;

  constructor(
    private readonly storage: StoragePort,
    private readonly host: SimulationHost,
    readonly key = SIM_SAVE_KEY,
    readonly maxBytes = MAX_SAVE_BYTES,
  ) {}

  /** True while a rejected save is protected from being overwritten. */
  get writesBlocked() {
    return this.blocked;
  }

  async load(): Promise<LoadOutcome> {
    let raw: string | null;
    try {
      raw = await this.storage.read(this.key);
    } catch (err) {
      // Could not read: do not risk overwriting whatever is there.
      this.blocked = true;
      return { kind: "unavailable", reason: String(err) };
    }
    if (raw === null) return { kind: "fresh" };
    if (typeof raw !== "string" || raw.length > this.maxBytes) {
      this.blocked = true;
      return { kind: "rejected", reason: "save-too-large" };
    }
    const r = this.host.load(raw);
    if (!r.ok) {
      this.blocked = true;
      return { kind: "rejected", reason: r.reason };
    }
    this.lastWritten = raw;
    return { kind: "restored" };
  }

  /** User confirmed: discard the unreadable save and start saving again. */
  allowOverwrite() {
    this.blocked = false;
  }

  /** Queues the current core state. Resolves when it (or a newer one) is on disk. */
  save(): Promise<void> {
    if (this.blocked) return Promise.resolve();
    let data: string;
    try {
      data = this.host.save();
    } catch (err) {
      this.lastError = String(err);
      return Promise.resolve();
    }
    if (data === this.lastWritten && !this.inFlight) return Promise.resolve();
    this.queued = data;
    if (!this.inFlight) this.inFlight = this.drain();
    return this.inFlight;
  }

  /** Waits for any pending write. */
  idle(): Promise<void> {
    return this.inFlight ?? Promise.resolve();
  }

  private async drain(): Promise<void> {
    try {
      while (this.queued !== null) {
        const next = this.queued;
        this.queued = null;
        if (next === this.lastWritten) continue;
        try {
          await this.storage.write(this.key, next);
          this.lastWritten = next;
          this.writes++;
          this.lastError = null;
        } catch (err) {
          this.lastError = String(err);
        }
      }
    } finally {
      this.inFlight = null;
    }
  }
}
