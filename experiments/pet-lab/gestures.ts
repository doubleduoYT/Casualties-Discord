/**
 * Gesture state machine for OWNED pointers (the host already decided the
 * pointer is ours; see LabHost.pointer). Pure: no DOM, no clock of its own.
 *
 *  tap         down + up within the slop, before the long-press time
 *  stroke/pet  movement beyond the slop on the head or torso, before the
 *              long-press time; every STROKE_PX of path is one pet
 *  grab/drag   held still for LONG_PRESS_S on any part, then moved
 *  release     up while grabbed: the canonical controller's releaseGrab
 *              (velocity over its own window, lever-arm spin from the part)
 *  cancel      pointer cancel, or an external cancel (root change, hide,
 *              unload): the canonical controller's cancelGrab
 *
 * Physics stays in ArticulatedCharacter / CosmeticInteraction; this only
 * converts screen px to model offsets and keeps time monotonic.
 */
import type { PartId } from "../../src/core/experimental/limbs";

export const GESTURE = Object.freeze({
  slopPx: 8,
  longPressS: 0.35,
  strokePx: 60,
});

const PETTABLE = new Set<string>(["head", "upperTorso", "lowerTorso"]);

export interface GestureTarget {
  beginGrab(seconds: number, part?: PartId): boolean;
  moveGrab(x: number, y: number, seconds: number): boolean;
  releaseGrab(seconds: number): boolean;
  cancelGrab(): boolean;
}

export interface GestureCallbacks {
  onTap?(part: string): void;
  onPet?(part: string): void;
  onGrab?(part: string): void;
  onRelease?(): void;
  onCancel?(): void;
}

type State =
  | { kind: "idle" }
  | { kind: "pressing"; id: number; part: string; x0: number; y0: number; t0: number }
  | { kind: "stroking"; id: number; part: string; lx: number; ly: number; path: number }
  | { kind: "grabbed"; id: number; part: string; x0: number; y0: number };

export class GestureController {
  private s: State = { kind: "idle" };
  private lastT = 0;
  readonly stats = { taps: 0, pets: 0, grabs: 0, releases: 0, cancels: 0, ignoredPointers: 0, rejectedGrabs: 0 };

  constructor(
    private readonly target: GestureTarget,
    /** Screen px per model unit, and +1 facing right / −1 left (screen x → model x). */
    private readonly scale: () => { pxPerUnit: number; facingSign: 1 | -1 },
    private readonly cb: GestureCallbacks = {},
  ) {}

  get state(): State["kind"] {
    return this.s.kind;
  }

  private time(t: number): number {
    this.lastT = Number.isFinite(t) ? Math.max(this.lastT + 1e-3, t) : this.lastT + 1e-3;
    return this.lastT;
  }

  down(id: number, part: string, x: number, y: number, t: number) {
    if (this.s.kind !== "idle") {
      this.stats.ignoredPointers++;
      return;
    }
    this.s = { kind: "pressing", id, part, x0: x, y0: y, t0: this.time(t) };
  }

  /** Promotes a still press to a grab; call every frame. */
  tick(t: number) {
    const s = this.s;
    if (s.kind !== "pressing" || t - s.t0 < GESTURE.longPressS) return;
    const now = this.time(t);
    if (this.target.beginGrab(now, s.part as PartId)) {
      this.s = { kind: "grabbed", id: s.id, part: s.part, x0: s.x0, y0: s.y0 };
      this.stats.grabs++;
      this.cb.onGrab?.(s.part);
    } else {
      this.stats.rejectedGrabs++; // e.g. during ragdoll or recovery: the press stays a press
      this.s = { ...s, t0: Infinity };
    }
  }

  move(id: number, x: number, y: number, t: number) {
    const s = this.s;
    if (s.kind === "idle" || s.id !== id) return;
    if (s.kind === "pressing") {
      if (Math.hypot(x - s.x0, y - s.y0) <= GESTURE.slopPx) return;
      if (t - s.t0 < GESTURE.longPressS && PETTABLE.has(s.part)) this.s = { kind: "stroking", id, part: s.part, lx: x, ly: y, path: 0 };
      else {
        this.tick(t); // moving after the long-press time on any part: grab now
        if (this.s.kind === "grabbed") this.move(id, x, y, t);
        else this.s = { kind: "idle" };
      }
      return;
    }
    if (s.kind === "stroking") {
      s.path += Math.hypot(x - s.lx, y - s.ly);
      s.lx = x;
      s.ly = y;
      while (s.path >= GESTURE.strokePx) {
        s.path -= GESTURE.strokePx;
        this.stats.pets++;
        this.cb.onPet?.(s.part);
      }
      return;
    }
    const { pxPerUnit, facingSign } = this.scale();
    this.target.moveGrab((facingSign * (x - s.x0)) / pxPerUnit, (s.y0 - y) / pxPerUnit, this.time(t));
  }

  up(id: number, t: number) {
    const s = this.s;
    if (s.kind === "idle" || s.id !== id) return;
    this.s = { kind: "idle" };
    if (s.kind === "pressing" && s.t0 !== Infinity) {
      this.stats.taps++;
      this.cb.onTap?.(s.part);
    } else if (s.kind === "grabbed") {
      this.target.releaseGrab(this.time(t));
      this.stats.releases++;
      this.cb.onRelease?.();
    }
  }

  /** Pointer cancel, or an external cancel with id = null (root change, navigation, hide, unload). */
  cancel(id: number | null) {
    const s = this.s;
    if (s.kind === "idle" || (id !== null && s.id !== id)) return;
    this.s = { kind: "idle" };
    if (s.kind === "grabbed") this.target.cancelGrab();
    this.stats.cancels++;
    this.cb.onCancel?.();
  }
}
