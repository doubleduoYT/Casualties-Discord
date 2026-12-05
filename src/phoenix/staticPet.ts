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
import { present } from "../client/presentation/mapper";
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

export interface StaticPetOptions {
  idPrefix: string;
  label: string;
  onTap(): void;
  now?: () => number;
  throttle?: RemountThrottle;
}

const ROOT_POLL_MS = 2000;
const ROOT_RETRY_MIN_MS = 500;
const ROOT_RETRY_MAX_MS = 8000;

export class StaticPetView {
  private cfg: StaticPetConfig;
  private remover: Remover | null = null;
  private mountedKey: string | null = null;
  private mountedRoot: number | null = null;
  private reaction: StaticReaction = null;
  private reactionUntil = 0;
  private nextRootPoll = 0;
  private rootRetryAt = 0;
  private rootBackoff = ROOT_RETRY_MIN_MS;
  private loggedNoRoot = false;
  private disposed = false;
  private readonly now: () => number;
  private readonly throttle: RemountThrottle;
  /** Counters for tests and device logs. */
  readonly stats = { mounts: 0, unmounts: 0, throttled: 0, rootWaits: 0, rootChanges: 0, taps: 0, errors: 0 };

  constructor(
    private readonly px: PhoenixApi,
    private readonly sim: SimulationHost,
    private readonly library: SpriteLibrary,
    private readonly opts: StaticPetOptions,
    cfg: StaticPetConfig,
  ) {
    if (!px.ui.mount) throw new Error("Sunbird raw view tree unavailable: the plugin needs the `hooks` permission");
    this.cfg = { ...cfg };
    this.now = opts.now ?? (() => Date.now());
    this.throttle = opts.throttle ?? new RemountThrottle();
    // No mount here: the first tick() comes after the save is loaded, so the
    // first pose is the real one rather than a fresh pet replaced a second later.
  }

  get config(): Readonly<StaticPetConfig> {
    return this.cfg;
  }

  get isMounted(): boolean {
    return this.remover !== null;
  }

  get currentKey(): string | null {
    return this.mountedKey;
  }

  /** The pose key the next allowed remount will draw (null = hidden). */
  get pendingKey(): string | null {
    return this.desiredKey();
  }

  setConfig(patch: Partial<StaticPetConfig>) {
    this.cfg = { ...this.cfg, ...patch };
    this.tick();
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
    if (this.reaction && now >= this.reactionUntil) this.reaction = null;
    const key = this.desiredKey();

    if (key === null) {
      if (this.remover) this.unmount();
      return;
    }

    let rootChanged = false;
    if (this.remover && now >= this.nextRootPoll) {
      this.nextRootPoll = now + ROOT_POLL_MS;
      const root = this.root();
      if (root !== undefined && root !== null && root !== this.mountedRoot) {
        this.stats.rootChanges++;
        rootChanged = true;
      }
    }
    if (key === this.mountedKey && !rootChanged) return;

    if (now < this.rootRetryAt) return;
    const root = this.root();
    if (root === null) {
      // Sunbird's open_mount would drop the mount silently; wait instead.
      this.stats.rootWaits++;
      this.rootRetryAt = now + this.rootBackoff;
      this.rootBackoff = Math.min(ROOT_RETRY_MAX_MS, this.rootBackoff * 2);
      if (!this.loggedNoRoot) {
        this.loggedNoRoot = true;
        this.px.log.info("[device-validation] static pet: root not ready, retrying");
      }
      return;
    }
    this.rootBackoff = ROOT_RETRY_MIN_MS;
    this.loggedNoRoot = false;

    if (!this.throttle.allowed(now)) {
      this.stats.throttled++;
      return; // stays pending; a later tick applies the newest key
    }
    this.mount(key, root ?? null);
    this.throttle.record(now);
  }

  /** Synchronous and idempotent; safe in onUnload. */
  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.unmount();
  }

  // ------------------------------------------------------------ internals

  /** `undefined` when the host has no `ui.root` (cannot check). */
  private root(): number | null | undefined {
    const fn = this.px.ui.root;
    if (typeof fn !== "function") return undefined;
    try {
      return fn() ?? null;
    } catch {
      return null;
    }
  }

  private desiredKey(): string | null {
    const c = this.cfg;
    if (!c.visible) return null;
    const pose = staticPoseFor(present(this.sim.snapshot()), this.reaction);
    return [pose.clip, pose.frame, pose.face, pose.opacity, c.palette, Math.round(c.size), Math.round(c.opacity * 100), c.placement, Math.round(c.edgeOffset), Math.round(c.x)].join("|");
  }

  private tree(): MountNode {
    const c = this.cfg;
    const pose = staticPoseFor(present(this.sim.snapshot()), this.reaction);
    const set = this.library.get({ palette: c.palette });
    const L = layoutStaticPose(set, pose, c.size);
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
    const bottom = c.placement === "bottom";
    return {
      kind: "view",
      props: {
        [PROP.absolute]: true,
        [PROP.gravity]: bottom ? "bottom|start" : "top|start",
        [PROP.translateX]: Math.round(c.x),
        [PROP.translateY]: bottom ? -Math.round(c.edgeOffset) : Math.round(c.edgeOffset),
        [PROP.width]: L.size,
        [PROP.height]: L.size,
        [PROP.zIndex]: 9000,
        [PROP.opacity]: Math.max(0, Math.min(1, c.opacity * pose.opacity)),
        [PROP.hitSlop]: 4,
        [PROP.accessibilityId]: `${this.opts.idPrefix}static.pet`,
        [PROP.accessibilityLabel]: this.opts.label,
      },
      children: [placed(L.body), placed(L.face)],
      onPress: () => {
        if (this.disposed) return;
        this.stats.taps++;
        this.opts.onTap();
      },
    };
  }

  private mount(key: string, root: number | null) {
    const old = this.remover;
    try {
      // New tree first, then remove the old one: both ops go through the same
      // worker queue in order, so there is no frame without a pet.
      this.remover = this.px.ui.mount!("root", this.tree());
      this.mountedKey = key;
      this.mountedRoot = root;
      this.nextRootPoll = this.now() + ROOT_POLL_MS;
      this.stats.mounts++;
    } catch (err) {
      this.stats.errors++;
      this.px.log.error("static pet mount failed", String(err));
      return;
    }
    if (old) this.removeSafely(old);
  }

  private unmount() {
    const old = this.remover;
    this.remover = null;
    this.mountedKey = null;
    this.mountedRoot = null;
    if (old) this.removeSafely(old);
  }

  private removeSafely(r: Remover) {
    try {
      r();
      this.stats.unmounts++;
    } catch (err) {
      this.stats.errors++;
      this.px.log.warn("static pet unmount failed", String(err));
    }
  }
}
