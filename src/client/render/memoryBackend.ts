import type { Atlas } from "../sprites/library";
import {
  DEFAULT_STATE,
  type BackendCapabilities,
  type Bounds,
  type RenderBackend,
  type SpriteDesc,
  type SpriteId,
  type SpriteState,
  type TouchInput,
} from "./backend";

interface Entry {
  desc: SpriteDesc;
  state: SpriteState;
  pending: Partial<SpriteState>;
}

/** Headless backend: keeps state in memory. Used by tests and diagnostics. */
export class MemoryBackend implements RenderBackend {
  readonly sprites = new Map<SpriteId, Entry>();
  private next = 1;
  private bounds: Bounds;
  private boundsCbs = new Set<(b: Bounds) => void>();
  private touchCbs = new Set<(t: TouchInput) => void>();
  commits = 0;
  propertyWrites = 0;
  disposed = false;

  constructor(
    bounds: Bounds = { width: 400, height: 800 },
    readonly capabilities: BackendCapabilities = { drag: "pointer" },
  ) {
    this.bounds = bounds;
  }

  createSprite(desc: SpriteDesc): SpriteId {
    const id = this.next++;
    this.sprites.set(id, { desc, state: { ...DEFAULT_STATE }, pending: {} });
    return id;
  }
  setAtlas(id: SpriteId, atlas: Atlas) {
    const e = this.sprites.get(id);
    if (e) e.desc = { ...e.desc, atlas };
  }
  update(id: SpriteId, state: Partial<SpriteState>) {
    const e = this.sprites.get(id);
    if (e) Object.assign(e.pending, state);
  }
  destroySprite(id: SpriteId) {
    this.sprites.delete(id);
  }
  getBounds() {
    return this.bounds;
  }
  onBounds(cb: (b: Bounds) => void) {
    this.boundsCbs.add(cb);
    return () => this.boundsCbs.delete(cb);
  }
  onTouch(cb: (t: TouchInput) => void) {
    this.touchCbs.add(cb);
    return () => this.touchCbs.delete(cb);
  }
  commit() {
    this.commits++;
    for (const e of this.sprites.values()) {
      for (const k of Object.keys(e.pending) as (keyof SpriteState)[]) {
        if (e.state[k] !== e.pending[k]) {
          (e.state as unknown as Record<string, unknown>)[k] = e.pending[k];
          this.propertyWrites++;
        }
      }
      e.pending = {};
    }
  }
  dispose() {
    this.sprites.clear();
    this.boundsCbs.clear();
    this.touchCbs.clear();
    this.disposed = true;
  }

  // ---- test helpers
  setBounds(b: Bounds) {
    this.bounds = b;
    for (const cb of this.boundsCbs) cb(b);
  }
  touch(t: TouchInput) {
    for (const cb of this.touchCbs) cb(t);
  }
  byLabel(label: string) {
    for (const [id, e] of this.sprites) if (e.desc.label === label) return { id, ...e };
    return undefined;
  }
}
