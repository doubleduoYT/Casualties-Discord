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
import { layoutStaticPose, staticPoseFor, type RemountThrottle, type PlacedImage, type StaticReaction } from "../client/render/staticPose";
import type { SimulationHost } from "../client/sim/simulationHost";
import { PROP } from "./renderer";
import { DiscreteMount, type DiscreteMountStats } from "./discreteMount";
import type { MountNode, PhoenixApi } from "./sunbird-api";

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

/**
 * The mount lifecycle (generations, numeric root, root loss/restore, pending
 * replacement through the throttle, bounded failure and remover handling) is
 * DiscreteMount's; see its header for the rules from the PR #20 review.
 */
export class StaticPetView {
  private cfg: StaticPetConfig;
  private reaction: StaticReaction = null;
  private reactionUntil = 0;
  private readonly now: () => number;
  private readonly slot: DiscreteMount;

  constructor(
    px: PhoenixApi,
    private readonly sim: SimulationHost,
    private readonly library: SpriteLibrary,
    private readonly opts: StaticPetOptions,
    cfg: StaticPetConfig,
  ) {
    this.cfg = { ...cfg };
    this.now = opts.now ?? (() => Date.now());
    this.slot = new DiscreteMount(px, { name: "static pet", now: this.now, throttle: opts.throttle });
    // No mount here: the first tick() comes after the save is loaded, so the
    // first pose is the real one rather than a fresh pet replaced a second later.
  }

  /** Counters for tests and device logs. */
  get stats(): DiscreteMountStats {
    return this.slot.stats;
  }

  get config(): Readonly<StaticPetConfig> {
    return this.cfg;
  }

  get isMounted(): boolean {
    return this.slot.isMounted;
  }

  get currentKey(): string | null {
    return this.slot.currentKey;
  }

  /** Root id the live tree was mounted under (null when nothing is mounted). */
  get mountedRoot(): number | "alias" | null {
    return this.slot.mountedRoot;
  }

  /** The pose key the next allowed remount will draw (null = hidden). */
  get pendingKey(): string | null {
    return this.desiredKey();
  }

  get hasPendingReplacement(): boolean {
    const want = this.desiredKey();
    return this.slot.forcePending || (want !== null && want !== this.currentKey);
  }

  /** Removers that threw and are waiting for a bounded retry. */
  get retiredCount(): number {
    return this.slot.retiredCount;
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
    if (this.slot.isDisposed) return;
    if (this.reaction && this.now() >= this.reactionUntil) this.reaction = null;
    this.slot.sync(this.desiredKey(), (isLive) => this.tree(isLive));
  }

  /** Synchronous and idempotent; safe in onUnload. */
  dispose() {
    this.slot.dispose();
  }

  // ------------------------------------------------------------ internals

  private desiredKey(): string | null {
    const c = this.cfg;
    if (!c.visible) return null;
    const pose = staticPoseFor(present(this.sim.snapshot()), this.reaction);
    return [pose.clip, pose.frame, pose.face, pose.opacity, c.palette, Math.round(c.size), Math.round(c.opacity * 100), c.placement, Math.round(c.edgeOffset), Math.round(c.x)].join("|");
  }

  private tree(isLive: () => boolean): MountNode {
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
      // Sunbird keeps this callback until the remover runs, and a queued
      // removal is not atomic with a new mount. Only the live generation of a
      // visible, non-disposed pet may act; any older callback is inert.
      onPress: () => {
        if (!isLive() || !this.cfg.visible) {
          this.stats.staleTaps++;
          return;
        }
        this.stats.taps++;
        this.opts.onTap();
      },
    };
  }
}
