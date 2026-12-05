/**
 * RenderBackend on Phoenix's native view tree via Sunbird's raw UI API
 * (`ui.mount`, `ui.update`, `ui.find`, `ui.onNode`, `ui.onEvent`, which need
 * the `hooks` permission).
 *
 * Verified against sunbird-tools/sunbird@9823d96:
 *  - mount() returns only a remover; node ids are found by accessibilityId
 *    (runtime-mobile/src/js/mount.rs, js/view.rs).
 *  - Unknown prop names throw (runtime-mobile/src/js/wire.rs `parse_props`),
 *    so every prop is drawn from `PROP` below, each present in
 *    crates/ui-mobile/src/props.in.
 *  - Float props (translateX/Y, rotation, scaleX/Y, opacity, width, height)
 *    are converted to F64 by name; `image.uri` accepts PNG data URIs on
 *    mobile (phoenix.d.ts `RenderedIcon`).
 *
 * Not verified on a device (see handoff): rotation/scale pivot (assumed the
 * frame centre, Android's default), `zIndex` ordering among root children,
 * the `pan`/`drag` payload shape, `pointerEvents`/`pixelate` semantics.
 */
import type {
  BackendCapabilities,
  Bounds,
  RenderBackend,
  SpriteDesc,
  SpriteId,
  SpriteState,
  TouchInput,
} from "../client/render/backend";
import { DEFAULT_STATE } from "../client/render/backend";
import type { Atlas } from "../client/sprites/library";
import type { PhoenixApi, Remover, ViewEvent } from "./sunbird-api";

/** Every Phoenix prop name this file sends. Each one exists in props.in. */
export const PROP = {
  absolute: "absolute",
  gravity: "gravity",
  width: "width",
  height: "height",
  uri: "uri",
  translateX: "translateX",
  translateY: "translateY",
  rotation: "rotation",
  scaleX: "scaleX",
  scaleY: "scaleY",
  opacity: "opacity",
  hidden: "hidden",
  zIndex: "zIndex",
  clip: "clip",
  accessibilityId: "accessibilityId",
  accessibilityHidden: "accessibilityHidden",
  accessibilityLabel: "accessibilityLabel",
  on: "on",
  pointerEvents: "pointerEvents",
  pixelate: "pixelate",
  hitSlop: "hitSlop",
  /** ARGB colour; Sunbird's own settings cards send it as an I64 (settings/cards.rs). */
  background: "background",
  // DIALOGUE-001 speech bubble: the props Sunbird's own native text and cards
  // use at the pin (runtime-mobile patches/banners.rs, patches/tabs.rs); every
  // name is in ui-mobile/src/props.in. Rendering is NOT device-verified.
  text: "text",
  /** ARGB text colour, I64 like banners.rs. */
  color: "color",
  fontSize: "fontSize",
  fontWeight: "fontWeight",
  lineHeight: "lineHeight",
  maxLines: "maxLines",
  ellipsize: "ellipsize",
  radius: "radius",
  /** `[left, top, right, bottom]` or a number (wire.rs parse_rect). */
  padding: "padding",
} as const;

export const VERIFIED_PROP_NAMES: ReadonlySet<string> = new Set(Object.values(PROP));

/** View events this backend listens to. Each name exists in props.in. */
export const EVENTS = { press: "press", longPress: "longPress", pan: "pan", drag: "drag", layout: "layout" } as const;

export interface RendererOptions {
  /** Prefix for accessibility ids, unique per plugin load. */
  idPrefix: string;
  /** Sends `pixelate: true` on sprite images (unverified nearest-neighbour hint). */
  pixelate: boolean;
  /** Used until a layout event reports the real screen size. */
  fallbackBounds: Bounds;
  /** Called with the first pan/drag payload, for on-device validation logs. */
  onFirstGesturePayload?: (event: string, payload: unknown) => void;
  /** Any UI event from our nodes (used by the lifecycle heuristic). */
  onUiEvent?: () => void;
  now?: () => number;
}

interface Node {
  aid: string;
  id: number | null;
  /** Props the native node is known to have (mounted or acknowledged by a successful update). */
  sent: Record<string, unknown>;
  /** Props we want the node to have. Never cleared, so nothing is lost on failure or rebind. */
  desired: Record<string, unknown>;
  /** Set after the first id resolution; later resolutions are rebinds. */
  bound: boolean;
}

interface Sprite {
  desc: SpriteDesc;
  w: number;
  h: number;
  container: Node;
  image: Node;
  remover: Remover | null;
  state: SpriteState;
  dirty: Partial<SpriteState>;
  atlasDirty: boolean;
}

interface DragTrack {
  sprite: SpriteId;
  startX: number;
  startY: number;
  lastAt: number;
  lastX: number;
  lastY: number;
}

const round = (v: number, step: number) => Math.round(v / step) * step;
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

export class PhoenixRenderer implements RenderBackend {
  readonly capabilities: BackendCapabilities = { drag: "none" };
  private sprites = new Map<SpriteId, Sprite>();
  private byAid = new Map<string, Node>();
  private nodeToSprite = new Map<number, SpriteId>();
  private next = 1;
  private bounds: Bounds;
  private probeSizes: { w?: number; h?: number } = {};
  private boundsCbs = new Set<(b: Bounds) => void>();
  private touchCbs = new Set<(t: TouchInput) => void>();
  private removers: Remover[] = [];
  private probes: Node[] = [];
  private lastFind = 0;
  private drag: DragTrack | null = null;
  private loggedGesture = false;
  private disposed = false;
  private readonly now: () => number;
  updateCalls = 0;

  constructor(
    private readonly px: PhoenixApi,
    private readonly opts: RendererOptions,
  ) {
    this.bounds = opts.fallbackBounds;
    this.now = opts.now ?? (() => Date.now());
    const ui = px.ui;
    if (!ui.mount || !ui.update || !ui.find || !ui.onEvent) {
      throw new Error("Sunbird raw view tree unavailable: the plugin needs the `hooks` permission");
    }
    if (ui.onNode) {
      this.removers.push(
        ui.onNode({ prefix: opts.idPrefix }, (info) => {
          if (info.accessibilityId) this.resolve(info.accessibilityId, info.id);
        }),
      );
    }
    this.removers.push(
      ui.onEvent(EVENTS.press, (ev) => this.onView(ev)),
      ui.onEvent(EVENTS.longPress, (ev) => this.onView(ev)),
      ui.onEvent(EVENTS.pan, (ev) => this.onView(ev)),
      ui.onEvent(EVENTS.drag, (ev) => this.onView(ev)),
      ui.onEvent(EVENTS.layout, (ev) => this.onLayout(ev)),
    );
    this.mountProbes();
  }

  // ------------------------------------------------------------ RenderBackend

  createSprite(desc: SpriteDesc): SpriteId {
    const id = this.next++;
    const w = desc.width ?? desc.atlas.frameWidth;
    const h = desc.height ?? desc.atlas.frameHeight;
    const aid = `${this.opts.idPrefix}s${id}`;
    const s: Sprite = {
      desc,
      w,
      h,
      container: this.node(aid),
      image: this.node(`${aid}.img`),
      remover: null,
      state: { ...DEFAULT_STATE, visible: false },
      dirty: {},
      atlasDirty: false,
    };
    this.sprites.set(id, s);
    const ratio = w / desc.atlas.frameWidth;
    const containerProps: Record<string, unknown> = {
      [PROP.absolute]: true,
      [PROP.gravity]: "top|start",
      [PROP.width]: w,
      [PROP.height]: h,
      [PROP.clip]: true,
      [PROP.hidden]: true,
      [PROP.zIndex]: desc.layer,
      [PROP.accessibilityId]: aid,
      [PROP.accessibilityLabel]: desc.label,
    };
    if (desc.interactive) {
      containerProps[PROP.on] = [EVENTS.press, EVENTS.longPress, EVENTS.pan, EVENTS.drag];
      containerProps[PROP.hitSlop] = 4;
    } else {
      containerProps[PROP.pointerEvents] = "none";
      containerProps[PROP.accessibilityHidden] = true;
    }
    const imageProps: Record<string, unknown> = {
      [PROP.uri]: desc.atlas.uri,
      [PROP.width]: desc.atlas.width * ratio,
      [PROP.height]: desc.atlas.height * ratio,
      [PROP.absolute]: true,
      [PROP.gravity]: "top|start",
      [PROP.translateX]: 0,
      [PROP.translateY]: 0,
      [PROP.accessibilityId]: s.image.aid,
      [PROP.accessibilityHidden]: true,
      [PROP.pointerEvents]: "none",
    };
    if (this.opts.pixelate) imageProps[PROP.pixelate] = true;
    s.container.sent = { ...containerProps };
    s.container.desired = { ...containerProps };
    s.image.sent = { ...imageProps };
    s.image.desired = { ...imageProps };
    try {
      s.remover = this.px.ui.mount!("root", { kind: "view", props: containerProps, children: [{ kind: "image", props: imageProps }] });
    } catch (err) {
      this.px.log.error("mount failed", String(err));
    }
    return id;
  }

  setAtlas(id: SpriteId, atlas: Atlas) {
    const s = this.sprites.get(id);
    if (!s || s.desc.atlas.key === atlas.key) return;
    s.desc = { ...s.desc, atlas };
    s.atlasDirty = true;
  }

  update(id: SpriteId, state: Partial<SpriteState>) {
    const s = this.sprites.get(id);
    if (s) Object.assign(s.dirty, state);
  }

  destroySprite(id: SpriteId) {
    const s = this.sprites.get(id);
    if (!s) return;
    this.sprites.delete(id);
    this.byAid.delete(s.container.aid);
    this.byAid.delete(s.image.aid);
    if (s.container.id !== null) this.nodeToSprite.delete(s.container.id);
    if (this.drag?.sprite === id) this.drag = null;
    try {
      s.remover?.();
    } catch (err) {
      this.px.log.warn("unmount failed", String(err));
    }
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
    if (this.disposed) return;
    this.resolvePendingIds();
    this.endStaleDrag();
    for (const s of this.sprites.values()) this.stage(s);
    for (const s of this.sprites.values()) {
      this.flushNode(s.container);
      this.flushNode(s.image);
    }
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    for (const id of [...this.sprites.keys()]) this.destroySprite(id);
    for (const r of this.removers) {
      try {
        r();
      } catch {
        /* already gone */
      }
    }
    this.removers = [];
    this.boundsCbs.clear();
    this.touchCbs.clear();
  }

  // ------------------------------------------------------------ internals

  private node(aid: string): Node {
    const n: Node = { aid, id: null, sent: {}, desired: {}, bound: false };
    this.byAid.set(aid, n);
    return n;
  }

  private resolve(aid: string, id: number) {
    const n = this.byAid.get(aid);
    if (!n || n.id === id) return;
    this.unbind(n);
    n.id = id;
    // First resolution: the node has exactly the props we mounted. Any later
    // resolution is a rebind to a node whose state we cannot know, so every
    // desired prop (including the atlas uri) is sent again.
    if (n.bound) n.sent = {};
    n.bound = true;
    for (const [sid, s] of this.sprites) if (s.container === n) this.nodeToSprite.set(id, sid);
  }

  /** Forgets a node id so events for it are ignored and it is looked up again. */
  private unbind(n: Node) {
    if (n.id !== null && this.nodeToSprite.has(n.id)) {
      const sid = this.nodeToSprite.get(n.id)!;
      if (this.sprites.get(sid)?.container === n) this.nodeToSprite.delete(n.id);
    }
    n.id = null;
  }

  private resolvePendingIds() {
    const t = this.now();
    if (t - this.lastFind < 200) return;
    let missing = false;
    for (const n of this.byAid.values()) if (n.id === null) missing = true;
    if (!missing) return;
    this.lastFind = t;
    for (const n of this.byAid.values()) {
      if (n.id !== null) continue;
      try {
        const ids = this.px.ui.find!({ exact: n.aid });
        if (ids.length > 0) this.resolve(n.aid, ids[ids.length - 1]);
      } catch {
        /* tree not ready */
      }
    }
  }

  /** Converts sprite state into per-node prop changes. */
  private stage(s: Sprite) {
    const d = s.dirty;
    s.dirty = {};
    Object.assign(s.state, d);
    const st = s.state;
    const atlas = s.desc.atlas;
    const c = s.container.desired;
    c[PROP.hidden] = !st.visible;
    if (!st.visible) return;
    c[PROP.translateX] = round(st.x, 0.5);
    c[PROP.translateY] = round(st.y, 0.5);
    c[PROP.rotation] = round(st.rotation, 0.5);
    c[PROP.scaleX] = round(st.scaleX, 0.01);
    c[PROP.scaleY] = round(st.scaleY, 0.01);
    c[PROP.opacity] = round(Math.max(0, Math.min(1, st.opacity)), 0.02);
    const frame = Math.max(0, Math.min(atlas.frameCount - 1, Math.floor(st.frame)));
    const ratio = s.w / atlas.frameWidth;
    const i = s.image.desired;
    i[PROP.translateX] = -(frame % atlas.cols) * atlas.frameWidth * ratio;
    i[PROP.translateY] = -Math.floor(frame / atlas.cols) * atlas.frameHeight * ratio;
    if (s.atlasDirty) {
      s.atlasDirty = false;
      i[PROP.uri] = atlas.uri;
      i[PROP.width] = atlas.width * ratio;
      i[PROP.height] = atlas.height * ratio;
    }
  }

  /**
   * Sends desired props that differ from acknowledged ones. The acknowledged
   * cache is committed only after `ui.update` returns (it is `void` in
   * phoenix.d.ts; failure is a throw). On failure nothing is acknowledged,
   * the id is dropped and looked up again, and the next bind resends all.
   */
  private flushNode(n: Node) {
    if (n.id === null) return; // keep desired state until the node id is known
    const out: Record<string, unknown> = {};
    let any = false;
    for (const k in n.desired) {
      const v = n.desired[k];
      if (n.sent[k] !== v) {
        out[k] = v;
        any = true;
      }
    }
    if (!any) return;
    try {
      this.updateCalls++;
      this.px.ui.update!(n.id, out);
      Object.assign(n.sent, out);
    } catch (err) {
      this.px.log.warn("update failed", String(err));
      this.unbind(n);
      n.sent = {};
    }
  }

  private mountProbes() {
    const mk = (suffix: string, w: unknown, h: unknown) => {
      const n = this.node(`${this.opts.idPrefix}${suffix}`);
      this.probes.push(n);
      const props: Record<string, unknown> = {
        [PROP.absolute]: true,
        [PROP.gravity]: "top|start",
        [PROP.width]: w,
        [PROP.height]: h,
        [PROP.opacity]: 0,
        [PROP.on]: [EVENTS.layout],
        [PROP.pointerEvents]: "none",
        [PROP.accessibilityHidden]: true,
        [PROP.accessibilityId]: n.aid,
      };
      try {
        this.removers.push(this.px.ui.mount!("root", { kind: "view", props }));
      } catch (err) {
        this.px.log.warn("probe mount failed", String(err));
      }
    };
    // 1-point strips: one spans the width, one the height. They report the
    // root's size through `layout` without covering anything touchable.
    mk("probe.w", "fill", 1);
    mk("probe.h", 1, "fill");
  }

  private onLayout(ev: ViewEvent) {
    const aid = ev.accessibilityId ?? this.aidOf(ev.node);
    const probe = this.probes.find((p) => p.aid === aid || p.id === ev.node);
    if (!probe) return false;
    if (probe.id === null) probe.id = ev.node;
    const p = (ev.payload ?? {}) as Record<string, unknown>;
    if (probe.aid.endsWith("probe.w")) this.probeSizes.w = num(p.width) ?? this.probeSizes.w;
    else this.probeSizes.h = num(p.height) ?? this.probeSizes.h;
    const next = { width: this.probeSizes.w ?? this.bounds.width, height: this.probeSizes.h ?? this.bounds.height };
    if (next.width > 0 && next.height > 0 && (next.width !== this.bounds.width || next.height !== this.bounds.height)) {
      this.bounds = next;
      for (const cb of this.boundsCbs) cb(next);
    }
    return false;
  }

  private aidOf(node: number): string | null {
    for (const n of this.byAid.values()) if (n.id === node) return n.aid;
    return null;
  }

  private spriteFor(ev: ViewEvent): SpriteId | undefined {
    const known = this.nodeToSprite.get(ev.node);
    if (known !== undefined) return known;
    if (ev.accessibilityId?.startsWith(this.opts.idPrefix)) {
      for (const [sid, s] of this.sprites)
        if (s.container.aid === ev.accessibilityId) {
          this.resolve(s.container.aid, ev.node);
          return sid;
        }
    }
    return undefined;
  }

  private emit(t: TouchInput) {
    for (const cb of this.touchCbs) cb(t);
  }

  private onView(ev: ViewEvent): boolean | void {
    // onEvent hooks see this event on every Phoenix node, so any tap anywhere
    // in Discord tells us the app is in use. Nothing about the node is read.
    this.opts.onUiEvent?.();
    const sprite = this.spriteFor(ev);
    if (sprite === undefined) return false;
    if (ev.event === EVENTS.press) this.emit({ sprite, kind: "tap" });
    else if (ev.event === EVENTS.longPress) this.emit({ sprite, kind: "longPress" });
    else this.onGesture(sprite, ev);
    return false;
  }

  /**
   * Pan/drag payloads are not documented. Accept translation (`dx`/`dy`) or
   * positions (`touchX`/`touchY`, `x`/`y`); phases come from `state` when it
   * is a recognisable string, else from timing. Drag stays unavailable until a
   * payload with coordinates is seen.
   */
  private onGesture(sprite: SpriteId, ev: ViewEvent) {
    const p = (ev.payload ?? {}) as Record<string, unknown>;
    if (!this.loggedGesture) {
      this.loggedGesture = true;
      this.opts.onFirstGesturePayload?.(ev.event, ev.payload);
    }
    const s = this.sprites.get(sprite);
    if (!s) return;
    const dx = num(p.dx);
    const dy = num(p.dy);
    const ax = num(p.touchX) ?? num(p.x);
    const ay = num(p.touchY) ?? num(p.y);
    if ((dx === undefined || dy === undefined) && (ax === undefined || ay === undefined)) return;
    (this.capabilities as { drag: string }).drag = "pointer";
    const state = typeof p.state === "string" ? p.state.toLowerCase() : "";
    const t = this.now();
    const cx = s.state.x + s.w / 2;
    const cy = s.state.y + s.h / 2;
    let start = !this.drag || this.drag.sprite !== sprite || state === "began" || state === "start";
    if (start) this.drag = { sprite, startX: cx, startY: cy, lastAt: t, lastX: cx, lastY: cy };
    const d = this.drag!;
    const x = dx !== undefined && dy !== undefined ? d.startX + dx : ax!;
    const y = dx !== undefined && dy !== undefined ? d.startY + dy : ay!;
    if (start) this.emit({ sprite, kind: "dragStart", x, y });
    else this.emit({ sprite, kind: "dragMove", x, y });
    const vxEv = num(p.vx);
    const vyEv = num(p.vy);
    const span = Math.max(1, t - d.lastAt) / 1000;
    const vx = vxEv ?? (x - d.lastX) / span;
    const vy = vyEv ?? (y - d.lastY) / span;
    d.lastAt = t;
    d.lastX = x;
    d.lastY = y;
    start = false;
    if (state === "ended" || state === "end" || state === "cancelled" || state === "cancel") {
      this.drag = null;
      this.emit({ sprite, kind: "dragEnd", x, y, vx, vy });
    }
  }

  /** Ends a drag whose platform never sent an explicit end. */
  private endStaleDrag() {
    const d = this.drag;
    if (!d || this.now() - d.lastAt < 300) return;
    this.drag = null;
    this.emit({ sprite: d.sprite, kind: "dragEnd", x: d.lastX, y: d.lastY, vx: 0, vy: 0 });
  }
}
