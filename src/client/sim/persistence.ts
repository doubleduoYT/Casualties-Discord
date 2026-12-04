/**
 * Saves the core's opaque `save()` string through the shared async
 * `StoragePort` (src/shared/contract.ts), one key, per the review of PR #1:
 *  - the string is stored verbatim (it carries the core's private fields),
 *  - writes are serialised: at most one in flight, the newest value wins,
 *  - a write is acknowledged only after it succeeds; a failed value stays
 *    pending and is retried by the next `save()` (no busy loop),
 *  - `save()` resolves with the truthful outcome,
 *  - an unreadable or rejected save is NEVER overwritten automatically:
 *    writes stay blocked until the user explicitly chooses "start fresh",
 *  - oversized input is rejected before it reaches the core's JSON parser.
 *
 * Preview (mock) and real saves use different keys, so a preview build can
 * never read or overwrite a real save (see `saveKeyFor`).
 */
import type { StoragePort } from "../../shared/contract";
import type { SimulationHost } from "./simulationHost";

/** Key for saves of the real simulation core. */
export const SIM_SAVE_KEY = "sim.v1";
/** Separate key for the development mock; never shared with real saves. */
export const PREVIEW_SAVE_KEY = "preview.sim.v1";
/** Far above a v1 save (a few hundred bytes); bounds parse cost on load. */
export const MAX_SAVE_BYTES = 64 * 1024;

export function saveKeyFor(isMock: boolean): string {
  return isMock ? PREVIEW_SAVE_KEY : SIM_SAVE_KEY;
}

/**
 * Optional synchronous write offered by hosts whose storage is synchronous
 * (Sunbird's `phoenix.storage`). Used only for the final save on unload, when
 * queued promises may never run. Client-side extension; the shared
 * `StoragePort` contract is unchanged.
 */
export interface SyncWritableStoragePort extends StoragePort {
  writeSync?(key: string, value: string): void;
}

export type LoadOutcome =
  | { kind: "fresh" }
  | { kind: "restored" }
  | { kind: "rejected"; reason: string }
  | { kind: "unavailable"; reason: string };

export type SaveOutcome =
  | { ok: true; written: boolean }
  | { ok: false; reason: "blocked" | "not-loaded" | "serialize-failed" | "write-failed" | "stopped"; error?: string };

export class SavePersistence {
  private inFlight: Promise<SaveOutcome> | null = null;
  /** Newest value not yet acknowledged (queued or failed). */
  private pending: string | null = null;
  private lastWritten: string | null = null;
  private blocked = false;
  private loaded = false;
  private stopped = false;
  writes = 0;
  failures = 0;
  lastError: string | null = null;

  constructor(
    private readonly storage: SyncWritableStoragePort,
    private readonly host: SimulationHost,
    readonly key = SIM_SAVE_KEY,
    readonly maxBytes = MAX_SAVE_BYTES,
  ) {}

  /** True while a rejected save is protected from being overwritten. */
  get writesBlocked() {
    return this.blocked;
  }

  /** True when the latest state has not been confirmed on storage. */
  get hasUnsavedChanges() {
    return this.pending !== null;
  }

  async load(): Promise<LoadOutcome> {
    const outcome = await this.readAndRestore();
    this.loaded = true;
    return outcome;
  }

  private async readAndRestore(): Promise<LoadOutcome> {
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

  /**
   * Queues the current core state and resolves with the outcome of the write
   * that carries it (or a newer state). Never writes before `load()` finished.
   */
  save(): Promise<SaveOutcome> {
    const data = this.capture();
    if (typeof data !== "string") return Promise.resolve(data);
    if (data === this.lastWritten && this.pending === null) return this.inFlight ?? Promise.resolve({ ok: true, written: false });
    this.pending = data;
    if (!this.inFlight) this.inFlight = this.drain();
    return this.inFlight;
  }

  /**
   * Final save on unload. Uses the host's synchronous write when available so
   * the state is on storage before `stop()` returns, even with a write still
   * in flight; otherwise starts an async write that the host may cut short.
   * After this, no further writes are made.
   */
  saveFinal(): SaveOutcome {
    const data = this.capture();
    this.stopped = true;
    if (typeof data !== "string") return data;
    if (data === this.lastWritten && this.pending === null) return { ok: true, written: false };
    if (!this.storage.writeSync) {
      this.pending = data;
      if (!this.inFlight) this.inFlight = this.drain();
      return { ok: false, reason: "stopped", error: "async storage: final write started but not confirmed" };
    }
    // Only offered by synchronous hosts, so any earlier async write has
    // already reached storage and cannot land after this one.
    try {
      this.storage.writeSync(this.key, data);
      this.lastWritten = data;
      this.pending = null;
      this.writes++;
      return { ok: true, written: true };
    } catch (err) {
      this.failures++;
      this.lastError = String(err);
      return { ok: false, reason: "write-failed", error: this.lastError };
    }
  }

  /** Waits for any pending write. */
  idle(): Promise<SaveOutcome | void> {
    return this.inFlight ?? Promise.resolve();
  }

  private capture(): string | SaveOutcome {
    if (this.stopped) return { ok: false, reason: "stopped" };
    if (!this.loaded) return { ok: false, reason: "not-loaded" };
    if (this.blocked) return { ok: false, reason: "blocked" };
    try {
      return this.host.save();
    } catch (err) {
      this.lastError = String(err);
      return { ok: false, reason: "serialize-failed", error: this.lastError };
    }
  }

  private async drain(): Promise<SaveOutcome> {
    let outcome: SaveOutcome = { ok: true, written: false };
    try {
      // Bounded: each pass writes the newest pending value once. A failure
      // ends the pass and leaves the value pending for the next save().
      while (this.pending !== null) {
        const next = this.pending;
        if (next === this.lastWritten) {
          this.pending = null;
          continue;
        }
        try {
          await this.storage.write(this.key, next);
        } catch (err) {
          this.failures++;
          this.lastError = String(err);
          outcome = { ok: false, reason: "write-failed", error: this.lastError };
          break;
        }
        this.lastWritten = next;
        this.writes++;
        this.lastError = null;
        if (this.pending === next) this.pending = null;
        outcome = { ok: true, written: true };
      }
    } finally {
      this.inFlight = null;
    }
    return outcome;
  }
}
