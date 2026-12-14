import type { BubbleAnchor } from "./speechBubble";
/**
 * CLIENT-003 static fallback: a visible, still pet on Sunbird 9823d96.
 *
 * Device evidence (PR #17 diagnostic, owner's Android): mounted static views
 * and data-URI images draw, but `find`/`onNode` return 0, so a plugin can
 * never learn its own node ids and `ui.update` cannot move or animate them.
 * This view therefore:
 *  - mounts the pet VISIBLE in one tree (no hidden-then-reveal);
 *  - mounts only after `ui.root()` is non-null, retrying with bounded backoff;
 *  - takes taps through the mount's own `onPress` (Sunbird `Handler::Mounted`
 *    -> `MountCallback`), which needs no node id;
 *  - replaces the whole tree only when the discrete pose key changes or the
 *    root id changes, rate-limited by `RemountThrottle`; never per frame;
 *  - never guesses node ids.
 * Movement and animation are out of scope until Sunbird can address mounted
 * nodes (draft upstream request on issue #13).
 */
import type { SpriteLibrary } from "../client/sprites/library";
import { present, type Presentation } from "../client/presentation/mapper";
import { layoutStaticPose, RemountThrottle, staticPoseFor, type PlacedImage, type StaticReaction } from "../client/render/staticPose";
import type { SimulationHost } from "../client/sim/simulationHost";
import { PROP } from "./renderer";
import type { MountNode, PhoenixApi, Remover } from "./sunbird-api";

export type Placement = "bottom" | "top";

export interface StaticPetConfig {
  size: number;
  /** 0..1 */
  opacity: number;
  /** Distance from the chosen edge, in points. */
  edgeOffset: number;
  /** Left edge, in points. */
  x: number;
  visible: boolean;
  palette: string;
  placement: Placement;
}

export interface PictureContext {
  cfg: Readonly<StaticPetConfig>;
  presentation: Presentation;
  reaction: StaticReaction;
}

export interface PictureContent {
  /** Container size in points; the pet's floor line is the container's bottom edge. */
  width: number;
  height: number;
  /** 0..1, multiplied with the configured opacity. */
  opacity: number;
  /** Horizontal shift from the configured x (points), e.g. a stroll step. */
  dx: number;
  children: MountNode[];
}

/**
 * What the pet looks like. The view owns the whole mount lifecycle (root,
 * generations, throttle, removers) and mounts exactly one picture at a time,
 * so two renderers can never be on screen together.
 */
export interface PetPicture {
  /** Suffix of the container's accessibility id, e.g. "static.pet". */
  readonly id: string;
  /** Optional discrete state owned by the picture (facing, a stroll step); called once per tick. */
  advance?(now: number, ctx: PictureContext): void;
  /** Discrete key: a change triggers exactly one remount. Must be cheap. */
  key(ctx: PictureContext): string;
  /** Called only when mounting. */
  render(ctx: PictureContext): PictureContent;
}

/** The legacy sprite pet: one body frame and one face frame. */
export class SpritePicture implements PetPicture {
  readonly id = "static.pet";
  constructor(private readonly library: SpriteLibrary) {}

  key({ cfg, presentation, reaction }: PictureContext): string {
    const pose = staticPoseFor(presentation, reaction);
    return [pose.clip, pose.frame, pose.face, pose.opacity, cfg.palette].join("|");
  }

  render({ cfg, presentation, reaction }: PictureContext): PictureContent {
    const pose = staticPoseFor(presentation, reaction);
    const set = this.library.get({ palette: cfg.palette });
    // One frame-sized image per part instead of the clipped atlas (#45: smaller decoded bitmap, no atlas encode).
    const app = { palette: cfg.palette };
    const L = layoutStaticPose(set, pose, cfg.size, {
      body: (i) => this.library.frameUri(app, "body", i),
      face: (i) => this.library.frameUri(app, "face", i),
    });
    const placed = (img: PlacedImage): MountNode => ({
      kind: "view",
      props: {
        [PROP.absolute]: true,
        [PROP.gravity]: "top|start",
        [PROP.translateX]: img.x,
        [PROP.translateY]: img.y,
        [PROP.width]: img.w,
        [PROP.height]: img.h,
        [PROP.clip]: true,
        [PROP.pointerEvents]: "none",
        [PROP.accessibilityHidden]: true,
      },
      children: [
        {
          kind: "image",
          props: {
            [PROP.uri]: img.uri,
            [PROP.width]: img.atlasW,
            [PROP.height]: img.atlasH,
            [PROP.absolute]: true,
            [PROP.gravity]: "top|start",
            [PROP.translateX]: img.offX,
            [PROP.translateY]: img.offY,
            [PROP.pixelate]: true,
          },
        },
      ],
    });
    return { width: L.size, height: L.size, opacity: pose.opacity, dx: 0, children: [placed(L.body), placed(L.face)] };
  }
}

export interface StaticPetOptions {
  idPrefix: string;
  label: string;
  onTap(): void;
  now?: () => number;
  throttle?: RemountThrottle;
  /** Defaults to the legacy sprite picture built from the library. */
  picture?: PetPicture;
}

const ROOT_POLL_MS = 2000;
const ROOT_RETRY_MIN_MS = 500;
const ROOT_RETRY_MAX_MS = 8000;
/** Consecutive ui.mount exceptions before giving up until the key changes. */
const MAX_MOUNT_FAILURES = 5;
/** Attempts to run a remover that threw before its handle is dropped. */
const MAX_REMOVE_ATTEMPTS = 3;

interface ActiveMount {
  anchor: BubbleAnchor;
  gen: number;
  key: string;
  /** Numeric root this tree was mounted under; "alias" when the host has no ui.root(). */
  root: number | "alias";
  remover: Remover;
}

/**
 * Lifecycle rules (codex review on PR #20, ChatGPT acceptance):
 *  - every mount gets a generation; taps from any other generation are inert;
 *    the generation is invalidated before hide, replacement, root loss, dispose;
 *  - the tree is mounted under the NUMERIC root id observed just before, not
 *    the "root" alias, so the worker cannot resolve it to a different root;
 *  - an observed null root retires the mount and waits (bounded backoff); a
 *    later root, even the same id, mounts again;
 *  - a root change marks a replacement that stays pending across throttled
 *    ticks until it is mounted;
 *  - FAIL-CLOSED replacement (ChatGPT review of #50 at 0d1d1fe): the old tree
 *    is removed BEFORE the new one is mounted. If its remover throws, nothing
 *    new is mounted until a bounded retry succeeds. If it fails
 *    MAX_REMOVE_ATTEMPTS times, the handle is dropped and the view HALTS: it
 *    never mounts again in this plugin instance, so at most one possibly
 *    lingering tree can exist, and it is never joined by a second.
 *  - ui.mount failures back off and stop after a bound.
 * What the plugin cannot know: Sunbird queues mount and removal as separate
 * worker jobs and acknowledges neither. A remover that returns normally only
 * means the removal was queued, not that the native view is gone, so a mock
 * "removed" is not evidence of native removal. Removing first trades a
 * possible brief overlap for a possible brief gap. A tree whose remover was
 * dropped (or failed during dispose/unload) may linger natively; a reloaded
 * plugin instance cannot see or remove it. The generation guard keeps every
 * old tree's taps inert.
 */
export class StaticPetView {
  private cfg: StaticPetConfig;
  private active: ActiveMount | null = null;
  private nextGen = 1;
  /** A replacement that must happen even if the key is unchanged (root changed). */
  private forceRemount = false;
  private retired: { remover: Remover; attempts: number }[] = [];
  /** A remover was dropped: a tree may linger natively, so never mount again. */
  private halted = false;
  private reaction: StaticReaction = null;
  private reactionUntil = 0;
  private nextRootPoll = 0;
  private retryAt = 0;
  private backoff = ROOT_RETRY_MIN_MS;
  private mountFailures = 0;
  private failedKey: string | null = null;
  private loggedNoRoot = false;
  private disposed = false;
  private readonly now: () => number;
  private readonly throttle: RemountThrottle;
  private readonly picture: PetPicture;
  /** Counters for tests and device logs. */
  readonly stats = { mounts: 0, unmounts: 0, throttled: 0, rootWaits: 0, rootChanges: 0, rootLosses: 0, taps: 0, staleTaps: 0, errors: 0, mountFailures: 0, droppedRemovers: 0, blockedByRemoval: 0 };

  constructor(
    private readonly px: PhoenixApi,
    private readonly sim: SimulationHost,
    library: SpriteLibrary,
    private readonly opts: StaticPetOptions,
    cfg: StaticPetConfig,
  ) {
    if (!px.ui.mount) throw new Error("Sunbird raw view tree unavailable: the plugin needs the `hooks` permission");
    this.cfg = { ...cfg };
    this.now = opts.now ?? (() => Date.now());
    this.throttle = opts.throttle ?? new RemountThrottle();
    this.picture = opts.picture ?? new SpritePicture(library);
    // No mount here: the first tick() comes after the save is loaded, so the
    // first pose is the real one rather than a fresh pet replaced a second later.
  }

  get speechAnchor(): BubbleAnchor | null {
    return this.cfg.visible && this.active?.gen ? this.active.anchor : null;
  }

  get config(): Readonly<StaticPetConfig> {
    return this.cfg;
  }

  get isMounted(): boolean {
    return this.active !== null;
  }

  get currentKey(): string | null {
    return this.active?.key ?? null;
  }

  /** Root id the live tree was mounted under (null when nothing is mounted). */
  get mountedRoot(): number | "alias" | null {
    return this.active?.root ?? null;
  }

  /** The pose key the next allowed remount will draw (null = hidden). */
  get pendingKey(): string | null {
    return this.desiredKey();
  }

  get hasPendingReplacement(): boolean {
    return this.forceRemount || (this.desiredKey() !== null && this.desiredKey() !== this.currentKey);
  }

  /** True after a remover was dropped; the view then never mounts again (fail closed). */
  get isHalted(): boolean {
    return this.halted;
  }

  /** Removers that threw and are waiting for a bounded retry. */
  get retiredCount(): number {
    return this.retired.length;
  }

  setConfig(patch: Partial<StaticPetConfig>) {
    this.cfg = { ...this.cfg, ...patch };
    this.tick();
  }

  /** Which picture this view mounts ("static.pet" for the legacy sprite). */
  get pictureId(): string {
    return this.picture.id;
  }

  /** A short, explicit reaction pose (eating, being petted). */
  react(reaction: Exclude<StaticReaction, null>, ms = 2500) {
    this.reaction = reaction;
    this.reactionUntil = this.now() + ms;
    this.tick();
  }

  /** Call from the plugin loop; cheap when nothing changed. */
  tick() {
    if (this.disposed) return;
    const now = this.now();
    this.drainRetired();
    if (this.reaction && now >= this.reactionUntil) this.reaction = null;
    if (this.picture.advance && this.cfg.visible) this.picture.advance(now, this.context());
    const key = this.desiredKey();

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
        // Root lost: the slot may be gone with it. Invalidate taps now and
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
      this.invalidate(); // the old tree's taps are inert from now on
    }
    if (!keyChanged && !this.forceRemount) return;
    if (this.failedKey === key && this.mountFailures >= MAX_MOUNT_FAILURES) return;

    // Fail closed: no new tree while an old one may still be on screen.
    if (this.halted || this.retired.length > 0) {
      this.stats.blockedByRemoval++;
      return; // stays pending; retried after drainRetired succeeds
    }
    if (!this.throttle.allowed(now)) {
      this.stats.throttled++;
      return; // forceRemount / the key difference keep it pending for a later tick
    }
    this.throttle.record(now);
    this.mount(key, parent, now);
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
        this.px.log.warn("static pet: remover failed during dispose, dropped", String(err));
      }
    }
  }

  // ------------------------------------------------------------ internals

  private isLive(gen: number): boolean {
    return !this.disposed && this.cfg.visible && this.active !== null && this.active.gen === gen;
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
      this.px.log.info("[device-validation] static pet: root not ready, retrying");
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

  private context(): PictureContext {
    return { cfg: this.cfg, presentation: present(this.sim.snapshot()), reaction: this.reaction };
  }

  private desiredKey(): string | null {
    const c = this.cfg;
    if (!c.visible) return null;
    return [this.picture.key(this.context()), Math.round(c.size), Math.round(c.opacity * 100), c.placement, Math.round(c.edgeOffset), Math.round(c.x)].join("|");
  }

  private tree(gen: number): MountNode {
    const c = this.cfg;
    const content = this.picture.render(this.context());
    const bottom = c.placement === "bottom";
    return {
      kind: "view",
      props: {
        [PROP.absolute]: true,
        [PROP.gravity]: bottom ? "bottom|start" : "top|start",
        [PROP.translateX]: Math.round(c.x + content.dx),
        [PROP.translateY]: bottom ? -Math.round(c.edgeOffset) : Math.round(c.edgeOffset),
        [PROP.width]: content.width,
        [PROP.height]: content.height,
        [PROP.zIndex]: 9000,
        [PROP.opacity]: Math.max(0, Math.min(1, c.opacity * content.opacity)),
        [PROP.hitSlop]: 4,
        [PROP.accessibilityId]: `${this.opts.idPrefix}${this.picture.id}`,
        [PROP.accessibilityLabel]: this.opts.label,
      },
      children: content.children,
      // Sunbird keeps this callback until the remover runs, and a queued
      // removal is not atomic with a new mount. Only the live generation of a
      // visible, non-disposed pet may act; any older callback is inert.
      onPress: () => {
        if (!this.isLive(gen)) {
          this.stats.staleTaps++;
          return;
        }
        this.stats.taps++;
        this.opts.onTap();
      },
    };
  }

  private mount(key: string, parent: number | "alias", now: number) {
    const old = this.active;
    this.active = null; // old generation is inert before anything else happens
    // Remove first. If that throws, the old tree may still be visible: do not
    // add a second one. The replacement stays pending until removal succeeds.
    if (old && !this.remove(old.remover)) {
      this.forceRemount = true;
      return;
    }
    const gen = this.nextGen++;
    let remover: Remover;
    let anchor: BubbleAnchor;
    try {
      const tree = this.tree(gen);
      anchor = { visible: true, placement: this.cfg.placement, size: this.cfg.size,
        x: tree.props![PROP.translateX] as number, edgeOffset: this.cfg.edgeOffset };
      remover = this.px.ui.mount!(parent === "alias" ? "root" : parent, tree);
    } catch (err) {
      this.stats.errors++;
      this.stats.mountFailures++;
      this.mountFailures = this.failedKey === key ? this.mountFailures + 1 : 1;
      this.failedKey = key;
      this.retryAt = now + Math.min(ROOT_RETRY_MAX_MS, ROOT_RETRY_MIN_MS * 2 ** this.mountFailures);
      this.px.log.error("static pet mount failed", String(err));
      this.forceRemount = true;
      if (this.mountFailures >= MAX_MOUNT_FAILURES) this.px.log.warn(`static pet: ${MAX_MOUNT_FAILURES} mount failures, waiting for a state change`);
      return;
    }
    this.active = { gen, key, root: parent, remover, anchor };
    this.forceRemount = false;
    this.mountFailures = 0;
    this.failedKey = null;
    this.stats.mounts++;
  }

  /** True when the remover returned normally (removal queued; not a native acknowledgement). */
  private remove(r: Remover): boolean {
    try {
      r();
      this.stats.unmounts++;
      return true;
    } catch (err) {
      this.stats.errors++;
      this.retired.push({ remover: r, attempts: 1 });
      this.px.log.warn("static pet unmount failed, will retry", String(err));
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
          this.px.log.error(`static pet: remover failed ${MAX_REMOVE_ATTEMPTS} times, dropped; the pet stops drawing to avoid a duplicate`, String(err));
        } else keep.push({ remover: r.remover, attempts: r.attempts + 1 });
      }
    }
    this.retired = keep;
  }
}
