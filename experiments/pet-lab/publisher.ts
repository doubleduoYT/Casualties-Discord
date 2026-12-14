/**
 * Client side of the lab transport: publishes one articulated pet as ONE
 * mount with stable part keys, then only sends transform and appearance
 * batches. Never remounts per frame.
 *
 * Rules (following experiments/mounted-subtree README, "Client recovery contract"):
 *  - one in-flight batch per channel; newer poses COALESCE into the latest
 *    pending state (backpressure drops intermediate frames, never queues them);
 *  - a batch counts as shown only after an "applied" receipt (the lab host's
 *    acknowledgment; on a real host this would still not prove compositor
 *    presentation);
 *  - "stale"/"closed": drop the handle, remount fresh seeded from the latest
 *    state (throttled);
 *  - "unknown"/"quarantined": stop publishing, remove, then remount (throttled);
 *  - "timed-out" (never submitted): send a newer sequence on the same handle.
 */
import type { EnqueueStatus, Handle, LabHost, Owner, PartSpec, Receipt, TransformPatch } from "./labHost";

export interface PublisherStats {
  mounts: number;
  removals: number;
  transformBatches: number;
  transformApplied: number;
  appearanceBatches: number;
  appearanceApplied: number;
  /** Frames whose pose replaced a not-yet-sent one (backpressure). */
  coalesced: number;
  busy: number;
  stale: number;
  unknown: number;
  timedOut: number;
}

export class PetPublisher {
  private handle: Handle | null = null;
  private mounting = false;
  private live = false;
  private seq = 0;
  private aseq = 0;
  private transformsInFlight = false;
  private appearanceInFlight = false;
  /** Latest unsent state per key (coalesced). */
  private readonly pendingTransforms = new Map<string, TransformPatch>();
  private readonly pendingSpecs = new Map<string, PartSpec>();
  /** Last state handed to the publisher, to seed a fresh mount. */
  private readonly latestTransforms = new Map<string, TransformPatch>();
  private readonly latestSpecs = new Map<string, PartSpec>();
  private remountAt = 0;
  private disposed = false;
  readonly stats: PublisherStats = { mounts: 0, removals: 0, transformBatches: 0, transformApplied: 0, appearanceBatches: 0, appearanceApplied: 0, coalesced: 0, busy: 0, stale: 0, unknown: 0, timedOut: 0 };

  constructor(
    private readonly host: LabHost,
    private readonly owner: Owner,
    readonly keys: readonly string[],
    private readonly now: () => number,
    private readonly remountGapMs = 1000,
  ) {}

  get generation(): number | null {
    return this.live && this.handle ? this.handle.generation : null;
  }

  get isLive(): boolean {
    return this.live;
  }

  /** Latest pose; replaces anything not yet sent. */
  setTransforms(patches: readonly TransformPatch[]) {
    for (const p of patches) {
      if (this.pendingTransforms.has(p.key)) this.stats.coalesced++;
      this.pendingTransforms.set(p.key, p);
      this.latestTransforms.set(p.key, p);
    }
  }

  /** Appearance for some parts (skin, face, facing); replaces anything not yet sent. */
  setAppearance(specs: Readonly<Record<string, PartSpec>>) {
    for (const [k, s] of Object.entries(specs)) {
      this.pendingSpecs.set(k, s);
      this.latestSpecs.set(k, s);
    }
  }

  /** Called once per client frame: (re)mount if needed, then send at most one batch per channel. */
  flush() {
    if (this.disposed) return;
    if (!this.handle) {
      if (!this.mounting && this.now() >= this.remountAt) this.mount();
      return;
    }
    if (!this.live) return;
    const h = this.handle;
    if (!this.appearanceInFlight && this.pendingSpecs.size) {
      const parts = Object.fromEntries(this.pendingSpecs);
      const r = this.host.enqueueAppearance(this.owner, h, { generation: h.generation, sequence: ++this.aseq, parts });
      if (this.accept(r.status, "appearance")) {
        this.pendingSpecs.clear();
        this.appearanceInFlight = true;
        this.stats.appearanceBatches++;
        void r.application!.then((rc) => {
          this.appearanceInFlight = false;
          if (rc === "applied") this.stats.appearanceApplied++;
          else this.onReceipt(h, rc, "appearance", parts);
        });
      }
    }
    if (!this.transformsInFlight && this.pendingTransforms.size) {
      const transforms = [...this.pendingTransforms.values()];
      const r = this.host.enqueueTransforms(this.owner, h, { generation: h.generation, sequence: ++this.seq, transforms });
      if (this.accept(r.status, "transforms")) {
        this.pendingTransforms.clear();
        this.transformsInFlight = true;
        this.stats.transformBatches++;
        void r.application!.then((rc) => {
          this.transformsInFlight = false;
          if (rc === "applied") this.stats.transformApplied++;
          else this.onReceipt(h, rc, "transforms", transforms);
        });
      }
    }
  }

  /** Removes the mount; safe to call repeatedly. */
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.drop(true);
  }

  // ------------------------------------------------------------ internals

  private mount() {
    const r = this.host.queueMount(this.owner, [...this.keys]);
    if (r.status !== "queued" || !r.handle) {
      this.remountAt = this.now() + this.remountGapMs;
      return;
    }
    const h = r.handle;
    this.handle = h;
    this.mounting = true;
    this.stats.mounts++;
    void r.application!.then((rc) => {
      if (this.handle !== h) return;
      this.mounting = false;
      if (rc !== "applied") return this.restart(rc === "stale" ? "stale" : "unknown");
      this.live = true;
      this.seq = 0;
      this.aseq = 0;
      // Seed the fresh mount from the latest known state.
      for (const [k, v] of this.latestTransforms) this.pendingTransforms.set(k, v);
      for (const [k, v] of this.latestSpecs) this.pendingSpecs.set(k, v);
    });
  }

  private accept(status: EnqueueStatus, _channel: string): boolean {
    switch (status) {
      case "queued":
        return true;
      case "busy":
        this.stats.busy++;
        return false; // keep the pending state; it is sent on a later frame
      case "stale":
      case "closed":
        this.restart("stale");
        return false;
      case "quarantined":
        this.restart("unknown");
        return false;
      default:
        return false; // "invalid": a programming error in the lab; keep the mount
    }
  }

  private onReceipt(h: Handle, rc: Receipt, channel: "transforms" | "appearance", sent: unknown) {
    if (this.handle !== h) return;
    if (rc === "timed-out") {
      // Known not to have been submitted: resend it, unless something newer is pending.
      this.stats.timedOut++;
      if (channel === "transforms") for (const p of sent as TransformPatch[]) if (!this.pendingTransforms.has(p.key)) this.pendingTransforms.set(p.key, p);
      if (channel === "appearance") for (const [k, v] of Object.entries(sent as Record<string, PartSpec>)) if (!this.pendingSpecs.has(k)) this.pendingSpecs.set(k, v);
      return;
    }
    this.restart(rc === "unknown" ? "unknown" : "stale");
  }

  private restart(kind: "stale" | "unknown") {
    if (kind === "stale") this.stats.stale++;
    else this.stats.unknown++;
    this.drop(kind === "unknown");
    this.remountAt = this.now() + this.remountGapMs;
  }

  private drop(remove: boolean) {
    const h = this.handle;
    this.handle = null;
    this.live = false;
    this.mounting = false;
    this.transformsInFlight = false;
    this.appearanceInFlight = false;
    this.pendingTransforms.clear();
    this.pendingSpecs.clear();
    if (h && remove) {
      this.host.remove(this.owner, h); // idempotent; the lab host's removal is authoritative
      this.stats.removals++;
    } else if (h) {
      this.host.remove(this.owner, h);
    }
  }
}
