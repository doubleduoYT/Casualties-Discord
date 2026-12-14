/**
 * Lab host: a LOCAL model of the host capabilities a continuous articulated
 * pet would need. Nothing here exists in Sunbird; nothing here is shipped.
 *
 *  - Transforms: Codex's MockMountedSubtreeHost (experiments/mounted-subtree),
 *    used UNCHANGED: stable keyed nodes, owner handles, sequenced batches,
 *    one in-flight batch per mount, explicit application and acknowledgment,
 *    root-generation isolation, quarantine, authoritative cleanup.
 *  - Appearance (this file): per-part appearance specs (size, mirror, layer,
 *    texture ids, details) through the SAME rules: owned live handle, matching
 *    generation, strictly increasing sequence, one in flight, applied +
 *    acknowledged by an explicit host dispatch, dropped on stale/closed.
 *  - Textures (this file): a bounded store per owner (count and bytes), so an
 *    appearance update only carries texture ids.
 *  - Touch (this file): the host hit-tests its own nodes and reports
 *    {key, generation}. A pointer is OWNED by a mount only when its down event
 *    lands on that mount's live node; null-key or stale-generation downs never
 *    establish ownership. Later events of an owned pointer follow it (capture).
 *
 * Pure TypeScript: no DOM. The browser page renders the applied snapshots.
 */
// The mock is plain JS; its surface is described structurally here.
// @ts-expect-error -- untyped JS module; MockHost below is its checked structural surface.
import { MockMountedSubtreeHost } from "../mounted-subtree/mock-host.mjs";

export type Owner = object;
export type Handle = { readonly generation: number };
export type Receipt = "applied" | "stale" | "closed" | "timed-out" | "unknown";
export type EnqueueStatus = "queued" | "busy" | "invalid" | "stale" | "closed" | "quarantined";

export interface TransformPatch {
  key: string;
  translateX?: number;
  translateY?: number;
  rotation?: number;
}

export interface DetailSpec {
  /** Centre in the part's local frame, px; +x forward, +y DOWN (screen). */
  x: number;
  y: number;
  w: number;
  h: number;
  color: number;
  texture?: string;
  /** The texture is drawn un-mirrored inside a mirrored part (authored left art). */
  unflip?: boolean;
  /** Negative: behind the part's base. */
  order: number;
}

export interface PartSpec {
  w: number;
  h: number;
  mirror: boolean;
  layer: number;
  shade: number;
  color: number;
  base?: DetailSpec;
  details: DetailSpec[];
}

export const LAB_LIMITS = Object.freeze({
  textures: 96,
  textureBytes: 2 * 1024 * 1024,
  textureSide: 256,
  detailsPerPart: 16,
  partSide: 4096,
});

interface MockHost {
  connect(): Owner;
  replaceRoot(id: number | null): void;
  queueMount(owner: Owner, keys: string[]): { status: string; handle?: Handle; application?: Promise<Receipt> };
  dispatchMount(owner: Owner, handle: Handle): boolean;
  enqueue(owner: Owner, handle: Handle, batch: { generation: number; sequence: number; transforms: TransformPatch[] }): { status: EnqueueStatus; application?: Promise<Receipt> };
  submit(owner: Owner, handle: Handle, sequence: number): boolean;
  applySubmitted(owner: Owner, handle: Handle, sequence: number): boolean;
  acknowledge(owner: Owner, handle: Handle, sequence: number): boolean;
  dispatch(owner: Owner, handle: Handle, sequence: number): boolean;
  snapshot(owner: Owner, handle: Handle): Map<string, Partial<TransformPatch>> | null;
  remove(owner: Owner, handle: Handle): void;
  unload(owner: Owner): void;
  advanceClock(ticks: number): void;
}

export interface PointerReport {
  /** Key of the node under the pointer, as hit-tested by the host; null = none of ours. */
  key: string | null;
  /** Generation of the mount that node belongs to; null when unknown. */
  generation: number | null;
  pointerId: number;
  phase: "down" | "move" | "up" | "cancel";
  /** Screen px. */
  x: number;
  y: number;
  /** Monotonic seconds. */
  t: number;
}

export type PointerListener = (e: PointerReport & { key: string | null }) => void;

interface AppearanceRecord {
  owner: Owner;
  handle: Handle;
  sequence: number;
  specs: Map<string, PartSpec>;
  pending: { sequence: number; specs: Map<string, PartSpec>; finish: (r: Receipt) => void } | null;
}

interface TextureEntry {
  owner: Owner;
  width: number;
  height: number;
  argb: Uint32Array;
}

export class LabHost {
  readonly mock: MockHost = new MockMountedSubtreeHost() as unknown as MockHost;
  private readonly appearance = new Map<Handle, AppearanceRecord>();
  private readonly textures = new Map<string, TextureEntry>();
  private textureBytes = 0;
  private readonly listeners = new Map<Owner, PointerListener>();
  /** pointerId → owning mount, set only by an attributed down. */
  private readonly captures = new Map<number, { owner: Owner; handle: Handle }>();
  /** Live mounts by generation, for touch attribution. */
  private readonly live = new Map<number, { owner: Owner; handle: Handle }>();
  readonly stats = { unattributedDowns: 0, staleDowns: 0, delivered: 0, textureRejects: 0, appearanceApplied: 0 };

  constructor(root = 1) {
    this.mock.replaceRoot(root);
  }

  connect(listener?: PointerListener): Owner {
    const owner = this.mock.connect();
    if (listener) this.listeners.set(owner, listener);
    return owner;
  }

  // ------------------------------------------------------------ lifecycle

  /** Queues a mount with stable keys; the host's dispatch acknowledges it. */
  queueMount(owner: Owner, keys: string[]) {
    const r = this.mock.queueMount(owner, keys);
    if (r.status === "queued" && r.handle) {
      const handle = r.handle;
      this.appearance.set(handle, { owner, handle, sequence: 0, specs: new Map(), pending: null });
      void r.application!.then((receipt) => {
        if (receipt === "applied") this.live.set(handle.generation, { owner, handle });
        else this.forget(handle, receipt);
      });
    }
    return r;
  }

  remove(owner: Owner, handle: Handle) {
    this.mock.remove(owner, handle);
    this.forget(handle, "closed");
  }

  unload(owner: Owner) {
    for (const rec of [...this.appearance.values()]) if (rec.owner === owner) this.forget(rec.handle, "closed");
    for (const [id, t] of this.textures) if (t.owner === owner) this.dropTexture(id);
    this.listeners.delete(owner);
    this.mock.unload(owner);
  }

  /** The host's root view is replaced: every mount, pending update and gesture is stale. */
  replaceRoot(id: number | null) {
    this.mock.replaceRoot(id);
    for (const rec of [...this.appearance.values()]) this.forget(rec.handle, "stale");
  }

  private forget(handle: Handle, receipt: Receipt) {
    const rec = this.appearance.get(handle);
    if (rec) {
      rec.pending?.finish(receipt);
      this.appearance.delete(handle);
    }
    this.live.delete(handle.generation);
    for (const [pid, c] of this.captures) {
      if (c.handle !== handle) continue;
      this.captures.delete(pid);
      this.listeners.get(c.owner)?.({ key: null, generation: handle.generation, pointerId: pid, phase: "cancel", x: 0, y: 0, t: 0 });
    }
  }

  // ------------------------------------------------------------ textures

  /** Bounded per-host store. False (and nothing stored) when over a limit. */
  uploadTexture(owner: Owner, id: string, width: number, height: number, argb: Uint32Array): boolean {
    const bytes = width * height * 4;
    const ok = /^[A-Za-z0-9_./-]{1,96}$/.test(id) && Number.isInteger(width) && Number.isInteger(height)
      && width >= 1 && height >= 1 && width <= LAB_LIMITS.textureSide && height <= LAB_LIMITS.textureSide && argb.length === width * height;
    const existing = this.textures.get(id);
    if (existing && existing.owner !== owner) return false;
    const extra = bytes - (existing ? existing.argb.length * 4 : 0);
    if (!ok || (!existing && this.textures.size >= LAB_LIMITS.textures) || this.textureBytes + extra > LAB_LIMITS.textureBytes) {
      this.stats.textureRejects++;
      return false;
    }
    this.textures.set(id, { owner, width, height, argb: argb.slice() });
    this.textureBytes += extra;
    return true;
  }

  hasTexture(id: string) {
    return this.textures.has(id);
  }

  texture(id: string): Readonly<TextureEntry> | undefined {
    return this.textures.get(id);
  }

  get textureUse() {
    return { count: this.textures.size, bytes: this.textureBytes };
  }

  private dropTexture(id: string) {
    const t = this.textures.get(id);
    if (!t) return;
    this.textureBytes -= t.argb.length * 4;
    this.textures.delete(id);
  }

  // ------------------------------------------------------------ appearance channel

  enqueueAppearance(owner: Owner, handle: Handle, batch: { generation: number; sequence: number; parts: Record<string, PartSpec> }): { status: EnqueueStatus; application?: Promise<Receipt> } {
    const rec = this.appearance.get(handle);
    if (!rec || rec.owner !== owner) return { status: "closed" };
    if (batch.generation !== handle.generation || !this.live.has(handle.generation)) return { status: "stale" };
    if (!Number.isSafeInteger(batch.sequence) || batch.sequence <= rec.sequence) return { status: "invalid" };
    if (rec.pending) return { status: "busy" };
    const keys = this.mock.snapshot(owner, handle);
    if (!keys) return { status: "stale" };
    const specs = new Map<string, PartSpec>();
    for (const [key, spec] of Object.entries(batch.parts)) {
      if (!keys.has(key) || !this.validSpec(spec)) return { status: "invalid" };
      specs.set(key, structuredClone(spec));
    }
    if (specs.size === 0) return { status: "invalid" };
    let finish!: (r: Receipt) => void;
    const application = new Promise<Receipt>((res) => (finish = res));
    rec.sequence = batch.sequence;
    rec.pending = { sequence: batch.sequence, specs, finish };
    return { status: "queued", application };
  }

  private validSpec(s: PartSpec): boolean {
    const n = (v: unknown, lim: number) => typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= lim;
    const tex = (t: unknown) => t === undefined || (typeof t === "string" && this.textures.has(t));
    const detail = (d: DetailSpec) => n(d.x, LAB_LIMITS.partSide) && n(d.y, LAB_LIMITS.partSide) && n(d.w, LAB_LIMITS.partSide) && n(d.h, LAB_LIMITS.partSide) && n(d.color, 2 ** 32) && n(d.order, 16) && tex(d.texture);
    return !!s && n(s.w, LAB_LIMITS.partSide) && n(s.h, LAB_LIMITS.partSide) && typeof s.mirror === "boolean" && n(s.layer, 64) && n(s.shade, 1) && n(s.color, 2 ** 32)
      && (s.base === undefined || detail(s.base)) && Array.isArray(s.details) && s.details.length <= LAB_LIMITS.detailsPerPart && s.details.every(detail);
  }

  // ------------------------------------------------------------ host side: dispatch + render state

  /**
   * One host "frame": apply and acknowledge at most one pending transform
   * batch and one appearance batch per live mount, then advance the host
   * clock. `transforms` false simulates a host that stops acknowledging.
   */
  hostFrame(o: { transforms?: boolean; appearance?: boolean; mounts?: boolean } = {}) {
    // Creations first: the mock acknowledges a queued mount on dispatch.
    if (o.mounts !== false) for (const rec of this.appearance.values()) if (!this.live.has(rec.handle.generation)) this.mock.dispatchMount(rec.owner, rec.handle);
    for (const rec of this.appearance.values()) {
      const p = rec.pending;
      if (!p || o.appearance === false || !this.live.has(rec.handle.generation)) continue;
      for (const [k, v] of p.specs) rec.specs.set(k, v);
      rec.pending = null;
      this.stats.appearanceApplied++;
      p.finish("applied");
    }
    if (o.transforms !== false) for (const { owner, handle } of this.live.values()) this.pendingSequences.get(handle)?.forEach((seq) => this.mock.dispatch(owner, handle, seq));
    this.pendingSequences.clear();
    this.mock.advanceClock(1);
  }

  /** Sequences the client asked the host to dispatch (the mock dispatches by sequence). */
  private readonly pendingSequences = new Map<Handle, number[]>();

  enqueueTransforms(owner: Owner, handle: Handle, batch: { generation: number; sequence: number; transforms: TransformPatch[] }) {
    const r = this.mock.enqueue(owner, handle, batch);
    if (r.status === "queued") {
      const list = this.pendingSequences.get(handle) ?? [];
      list.push(batch.sequence);
      this.pendingSequences.set(handle, list);
    }
    return r;
  }

  /** Applied state the page renders: transforms from the mock, specs from the appearance channel. */
  renderState(): { generation: number; transforms: Map<string, Partial<TransformPatch>>; specs: Map<string, PartSpec> }[] {
    const out = [];
    for (const { owner, handle } of this.live.values()) {
      const transforms = this.mock.snapshot(owner, handle);
      const rec = this.appearance.get(handle);
      if (transforms && rec) out.push({ generation: handle.generation, transforms, specs: rec.specs });
    }
    return out;
  }

  get liveMounts(): number {
    return this.live.size;
  }

  // ------------------------------------------------------------ touch

  /** The host reports a pointer event after its own hit test. */
  pointer(e: PointerReport) {
    if (e.phase === "down") {
      const m = e.key !== null && e.generation !== null ? this.live.get(e.generation) : undefined;
      if (e.key === null || e.generation === null) {
        this.stats.unattributedDowns++;
        return; // null-id events never establish ownership
      }
      if (!m) {
        this.stats.staleDowns++;
        return;
      }
      this.captures.set(e.pointerId, m);
      this.deliver(m.owner, e);
      return;
    }
    const c = this.captures.get(e.pointerId);
    if (!c) return; // not ours: never delivered
    if (e.phase === "up" || e.phase === "cancel") this.captures.delete(e.pointerId);
    this.deliver(c.owner, e);
  }

  private deliver(owner: Owner, e: PointerReport) {
    this.stats.delivered++;
    this.listeners.get(owner)?.(e);
  }
}
