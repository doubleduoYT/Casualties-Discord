/**
 * One guarded mount slot for Sunbird 9823d96: a plugin tree that is replaced
 * whole when a discrete key changes, never updated in place (mounted nodes are
 * invisible to find/onNode, so their ids cannot be learned; issue #13).
 *
 * Lifecycle rules (codex review on PR #20, ChatGPT acceptance):
 *  - every mount gets a generation; callbacks from any other generation are
 *    inert; the generation is invalidated before hide, replacement, root loss
 *    and dispose;
 *  - the tree is mounted under the NUMERIC root id observed just before, not
 *    the "root" alias, so the worker cannot resolve it to a different root;
 *  - an observed null root retires the mount and waits (bounded backoff); a
 *    later root, even the same id, mounts again;
 *  - a root change marks a replacement that stays pending across throttled
 *    syncs until it is mounted;
 *  - FAIL-CLOSED replacement (as StaticPetView after the #50 review): the old
 *    tree's removal is queued BEFORE the new tree is mounted; while any
 *    remover that threw is still pending, nothing new is mounted; a remover
 *    that keeps failing is dropped after a bounded number of attempts and the
 *    slot then HALTS (never mounts again in this plugin instance), so a tree
 *    that may still be on screen is never joined by a second one;
 *  - ui.mount failures back off and stop after a bound.
 * Sunbird queues mount and removal as separate worker jobs and acknowledges
 * neither: a remover that returns only means the removal was queued. Removing
 * first trades a possible short overlap for a possible short gap.
 *
 * Extracted unchanged from StaticPetView (CLIENT-003) so the speech bubble
 * uses the same rules instead of a second copy.
 */
import { RemountThrottle } from "../client/render/staticPose";
import type { MountNode, PhoenixApi, Remover } from "./sunbird-api";

const ROOT_POLL_MS = 2000;
const ROOT_RETRY_MIN_MS = 500;
const ROOT_RETRY_MAX_MS = 8000;
/** Consecutive ui.mount exceptions before giving up until the key changes. */
const MAX_MOUNT_FAILURES = 5;
/** Attempts to run a remover that threw before its handle is dropped. */
const MAX_REMOVE_ATTEMPTS = 3;

interface ActiveMount {
  gen: number;
  key: string;
  /** Numeric root this tree was mounted under; "alias" when the host has no ui.root(). */
  root: number | "alias";
  remover: Remover;
}

export interface DiscreteMountStats {
  mounts: number;
  unmounts: number;
  throttled: number;
  rootWaits: number;
  rootChanges: number;
  rootLosses: number;
  taps: number;
  staleTaps: number;
  errors: number;
  mountFailures: number;
  droppedRemovers: number;
  /** Syncs that wanted to mount but waited for a pending removal (or a halt). */
  blockedByRemoval: number;
}

export interface DiscreteMountOptions {
  /** Used in log lines, e.g. "static pet". */
  name: string;
  now?: () => number;
  throttle?: RemountThrottle;
}

/**
 * `build(isLive)` returns the tree for one generation; any callback in it must
 * check `isLive()` first and do nothing when it is false.
 */
export type BuildTree = (isLive: () => boolean) => MountNode;

export class DiscreteMount {
  private active: ActiveMount | null = null;
  private nextGen = 1;
  /** A replacement that must happen even if the key is unchanged (root changed). */
  private forceRemount = false;
  private retired: { remover: Remover; attempts: number }[] = [];
  private nextRootPoll = 0;
  private retryAt = 0;
  private backoff = ROOT_RETRY_MIN_MS;
  private mountFailures = 0;
  private failedKey: string | null = null;
  private loggedNoRoot = false;
  private disposed = false;
  /** A remover was dropped: a tree may linger natively, so this slot never mounts again. */
  private halted = false;
  private readonly now: () => number;
  private readonly throttle: RemountThrottle;
  readonly stats: DiscreteMountStats = { mounts: 0, unmounts: 0, throttled: 0, rootWaits: 0, rootChanges: 0, rootLosses: 0, taps: 0, staleTaps: 0, errors: 0, mountFailures: 0, droppedRemovers: 0, blockedByRemoval: 0 };

  constructor(
    private readonly px: PhoenixApi,
    private readonly opts: DiscreteMountOptions,
  ) {
    if (!px.ui.mount) throw new Error("Sunbird raw view tree unavailable: the plugin needs the `hooks` permission");
    this.now = opts.now ?? (() => Date.now());
    this.throttle = opts.throttle ?? new RemountThrottle();
  }

  get isMounted(): boolean {
    return this.active !== null;
  }

  get currentKey(): string | null {
    return this.active?.key ?? null;
  }

  get mountedRoot(): number | "alias" | null {
    return this.active?.root ?? null;
  }

  /** A root change or failure still waits to be mounted, whatever the key. */
  get forcePending(): boolean {
    return this.forceRemount;
  }

  get retiredCount(): number {
    return this.retired.length;
  }

  get isDisposed(): boolean {
    return this.disposed;
  }

  get isHalted(): boolean {
    return this.halted;
  }

  /** Brings the slot in line with `key` (null = nothing shown). Cheap when nothing changed. */
  sync(key: string | null, build: BuildTree) {
    if (this.disposed) return;
    const now = this.now();
    this.drainRetired();

    if (key === null) {
      this.forceRemount = false;
      this.retireActive(); // hidden: invalidate and remove
      return;
    }

    const keyChanged = !this.active || this.active.key !== key;
    // Poll the root on a cadence while stable; always look before (re)mounting.
    if (!keyChanged && !this.forceRemount && now < this.nextRootPoll) return;
    if (now < this.retryAt) return;
    this.nextRootPoll = now + ROOT_POLL_MS;

    const root = this.root();
    if (root === null) {
      if (this.active) {
        // Root lost: the slot may be gone with it. Invalidate callbacks now and
        // remount when a root (even the same id) is observed again.
        this.stats.rootLosses++;
        this.retireActive();
        this.forceRemount = true;
      }
      this.waitForRoot(now);
      return;
    }
    this.backoff = ROOT_RETRY_MIN_MS;
    this.loggedNoRoot = false;
    const parent: number | "alias" = root === undefined ? "alias" : root;
    if (this.active && this.active.root !== parent && this.active.gen !== 0) {
      this.stats.rootChanges++;
      this.forceRemount = true;
      this.invalidate(); // the old tree's callbacks are inert from now on
    }
    if (!keyChanged && !this.forceRemount) return;
    if (this.failedKey === key && this.mountFailures >= MAX_MOUNT_FAILURES) return;
    if (this.halted || this.retired.length > 0) {
      this.stats.blockedByRemoval++;
      return; // never add a tree while an earlier one may still be on screen
    }

    if (!this.throttle.allowed(now)) {
      this.stats.throttled++;
      return; // forceRemount / the key difference keep it pending for a later sync
    }
    this.throttle.record(now);
    this.mount(key, parent, now, build);
  }

  /** Synchronous and idempotent; safe in onUnload. Every remover is tried once more, then dropped. */
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.forceRemount = false;
    this.retireActive();
    for (const r of this.retired.splice(0)) {
      try {
        r.remover();
        this.stats.unmounts++;
      } catch (err) {
        this.stats.droppedRemovers++;
        this.px.log.warn(`${this.opts.name}: remover failed during dispose, dropped`, String(err));
      }
    }
  }

  // ------------------------------------------------------------ internals

  private isLive(gen: number): boolean {
    return !this.disposed && this.active !== null && this.active.gen === gen;
  }

  /** Makes the live tree's callbacks inert without removing it yet. */
  private invalidate() {
    if (this.active) this.active = { ...this.active, gen: 0 };
  }

  private retireActive() {
    const a = this.active;
    this.active = null;
    if (a) this.remove(a.remover);
  }

  private waitForRoot(now: number) {
    // Sunbird's open_mount would drop a mount without a root silently; wait instead.
    this.stats.rootWaits++;
    this.retryAt = now + this.backoff;
    this.backoff = Math.min(ROOT_RETRY_MAX_MS, this.backoff * 2);
    if (!this.loggedNoRoot) {
      this.loggedNoRoot = true;
      this.px.log.info(`[device-validation] ${this.opts.name}: root not ready, retrying`);
    }
  }

  /** `undefined` when the host has no `ui.root` (cannot check). */
  private root(): number | null | undefined {
    const fn = this.px.ui.root;
    if (typeof fn !== "function") return undefined;
    try {
      const r = fn();
      return typeof r === "number" && Number.isFinite(r) ? r : null;
    } catch {
      return null;
    }
  }

  private mount(key: string, parent: number | "alias", now: number, build: BuildTree) {
    const old = this.active;
    this.active = null; // old generation is inert before anything is queued
    if (old && !this.remove(old.remover)) {
      this.forceRemount = true; // mount once the removal has gone through
      return;
    }
    const gen = this.nextGen++;
    let remover: Remover;
    try {
      remover = this.px.ui.mount!(parent === "alias" ? "root" : parent, build(() => this.isLive(gen)));
    } catch (err) {
      this.stats.errors++;
      this.stats.mountFailures++;
      this.mountFailures = this.failedKey === key ? this.mountFailures + 1 : 1;
      this.failedKey = key;
      this.retryAt = now + Math.min(ROOT_RETRY_MAX_MS, ROOT_RETRY_MIN_MS * 2 ** this.mountFailures);
      this.px.log.error(`${this.opts.name} mount failed`, String(err));
      this.forceRemount = true;
      if (this.mountFailures >= MAX_MOUNT_FAILURES) this.px.log.warn(`${this.opts.name}: ${MAX_MOUNT_FAILURES} mount failures, waiting for a state change`);
      return;
    }
    this.active = { gen, key, root: parent, remover };
    this.forceRemount = false;
    this.mountFailures = 0;
    this.failedKey = null;
    this.stats.mounts++;
  }

  /** Queues removal; false when the remover threw (kept for bounded retries). */
  private remove(r: Remover): boolean {
    try {
      r();
      this.stats.unmounts++;
      return true;
    } catch (err) {
      this.stats.errors++;
      this.retired.push({ remover: r, attempts: 1 });
      this.px.log.warn(`${this.opts.name} unmount failed, will retry`, String(err));
      return false;
    }
  }

  private drainRetired() {
    if (this.retired.length === 0) return;
    const keep: { remover: Remover; attempts: number }[] = [];
    for (const r of this.retired) {
      try {
        r.remover();
        this.stats.unmounts++;
      } catch (err) {
        if (r.attempts + 1 >= MAX_REMOVE_ATTEMPTS) {
          this.stats.droppedRemovers++;
          this.halted = true;
          this.px.log.error(`${this.opts.name}: remover failed ${MAX_REMOVE_ATTEMPTS} times, dropped; this slot stops drawing to avoid a duplicate`, String(err));
        } else keep.push({ remover: r.remover, attempts: r.attempts + 1 });
      }
    }
    this.retired = keep;
  }
}
