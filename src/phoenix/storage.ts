/**
 * Storage adapter over `phoenix.storage` (per-plugin JSON). Sunbird writes the
 * whole file to disk on every `set` (crates/runtime/src/js/storage.rs
 * `persist` -> atomic_file::write_if_changed), so writes are debounced and
 * skipped when the serialised value has not changed.
 *
 * Keys are versioned; the client owns `client.*`, the simulation provider
 * receives its own namespace (`sim.*`) and decides its own format.
 */
import type { StoragePort } from "../shared/contract";
import type { Storage } from "./sunbird-api";

/** Client preferences only. The simulation save uses `SIM_SAVE_KEY` via `PhoenixStoragePort`. */
export const STORAGE_KEYS = {
  client: "client.v1",
} as const;

export interface ClientSave {
  v: 1;
  petX?: number;
  visible?: boolean;
  /** Wall-clock ms when the plugin last ran; the client converts gaps to elapsed seconds. */
  lastSeenAt?: number;
  palette?: string;
}

/**
 * Shared-contract `StoragePort` over `phoenix.storage`. Sunbird's storage is
 * synchronous JSON (runtime/src/js/storage.rs); this wraps it in promises and
 * stores the core's opaque string as-is. `SavePersistence` serialises writes.
 */
export class PhoenixStoragePort implements StoragePort {
  constructor(private readonly backing: Storage) {}

  async read(key: string): Promise<string | null> {
    const v = this.backing.get<unknown>(key);
    if (v === undefined || v === null) return null;
    if (typeof v !== "string") throw new TypeError(`stored ${key} is not a string`);
    return v;
  }

  async write(key: string, value: string): Promise<void> {
    this.backing.set(key, value);
  }
}

export class DebouncedStore {
  private dirty = new Map<string, unknown>();
  private lastJson = new Map<string, string>();
  private elapsed = 0;
  writes = 0;

  constructor(
    private readonly backing: Storage,
    /** Seconds between disk writes. */
    readonly intervalSeconds = 30,
  ) {}

  read<T>(key: string): T | undefined {
    if (this.dirty.has(key)) return this.dirty.get(key) as T;
    try {
      return this.backing.get<T>(key);
    } catch {
      return undefined;
    }
  }

  write(key: string, value: unknown) {
    this.dirty.set(key, value);
  }

  update(dt: number) {
    this.elapsed += dt;
    if (this.elapsed >= this.intervalSeconds) this.flush();
  }

  /** Writes changed keys now. Call on unload and when going to background. */
  flush() {
    this.elapsed = 0;
    for (const [key, value] of this.dirty) {
      let json: string;
      try {
        json = JSON.stringify(value);
      } catch {
        continue;
      }
      if (this.lastJson.get(key) === json) continue;
      this.lastJson.set(key, json);
      this.backing.set(key, value);
      this.writes++;
    }
    this.dirty.clear();
  }
}
