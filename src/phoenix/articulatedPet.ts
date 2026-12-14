/**
 * Experimental articulated pet picture (LIMB-RENDER-003).
 *
 * Replaces the legacy sprite inside the same StaticPetView lifecycle: one
 * mount per DISCRETE change (pose, face, facing, stroll step, size), through
 * the same throttle, generation guard, root-loss remount and synchronous
 * dispose. Exactly one picture is mounted, so the sprite and the articulated
 * character are never on screen together.
 *
 * What this is NOT: continuous animation. Sunbird (pin 9823d96, and Codex's
 * re-check of upstream 1bdb51f) offers no supported way to update a mounted
 * node, so every picture is a still. A stroll step is shown as a single walk
 * pose at the new position, then a stand pose; nothing is tweened.
 *
 * Device status: the tree uses native `rotation` under the centre-pivot,
 * clockwise-degrees hypothesis that the #27/#42 diagnostics test. Until the
 * owner's device evidence confirms it, this renderer is an opt-in,
 * experimental setting and the legacy sprite stays the default.
 */
import { presentPose, type DrawItem, type Facing } from "../client/render/limbPresentation";
import { articulatedFrame } from "../client/render/limbArt";
import { ArticulatedPoseLibrary, articulatedPoseFor, FACE_ART, type ArticulatedPose } from "../client/render/articulatedPoses";
import { articulatedTree, type NativeRotation } from "./articulatedTree";
import type { PetPicture, PictureContent, PictureContext } from "./staticPet";

/** Standing height (points per body unit) relative to the pet size; every pose fits a size × size box. */
export const ARTICULATED_SCALE = 0.88;

export interface ArticulatedPictureOptions {
  idPrefix: string;
  /** Whether discrete stroll steps are allowed (wander on, reduced motion and battery saver off). */
  strollEnabled?: () => boolean;
  random?: () => number;
  /** Rotation semantics; the device hypothesis under test until #27/#42 evidence. */
  rotation?: NativeRotation;
}

export const STROLL = Object.freeze({
  /** Seconds between steps: min + random · span. */
  minGapMs: 25_000,
  spanGapMs: 30_000,
  /** How long the walk pose is shown after a step. */
  walkMs: 1_500,
  /** Step length and maximum distance from home, as fractions of the pet size. */
  step: 0.35,
  range: 1.4,
});

export class ArticulatedPicture implements PetPicture {
  readonly id = "articulated.pet";
  readonly poses = new ArticulatedPoseLibrary();
  private facing: Facing = "right";
  /** Stroll offset from the configured x, in pet sizes (so a size change keeps the relative place). */
  private offset = 0;
  private nextStepAt: number | null = null;
  private walkingUntil = 0;
  /** Clock of the last advance(); key() and render() read it instead of a clock. */
  private lastNow = 0;
  private items: DrawItem[] = [];
  private readonly random: () => number;
  /** Counters for tests and device logs. */
  readonly stats = { renders: 0, steps: 0, turns: 0 };

  constructor(private readonly o: ArticulatedPictureOptions) {
    this.random = o.random ?? Math.random;
  }

  get currentFacing(): Facing {
    return this.facing;
  }

  advance(now: number, { presentation: p, reaction }: PictureContext): void {
    this.lastNow = now;
    const allowed = (this.o.strollEnabled?.() ?? false) && p.canWalk && reaction === null;
    if (!allowed) {
      this.walkingUntil = 0;
      this.nextStepAt = null; // restart the gap when strolling is allowed again
      return;
    }
    if (this.nextStepAt === null) {
      this.nextStepAt = now + this.gap();
      return;
    }
    if (now < this.nextStepAt) return;
    this.nextStepAt = now + this.gap();
    const dir = this.facing === "right" ? 1 : -1;
    const next = this.offset + dir * STROLL.step;
    if (Math.abs(next) > STROLL.range + 1e-9) {
      this.facing = this.facing === "right" ? "left" : "right"; // turn instead of stepping out of range
      this.stats.turns++;
      return;
    }
    this.offset = next;
    this.walkingUntil = now + STROLL.walkMs;
    this.stats.steps++;
  }

  key(ctx: PictureContext): string {
    const s = this.pose(ctx);
    return ["art", s.pose, s.face, s.opacity, this.facing, Math.round(this.dx(ctx.cfg.size, ctx.cfg.x))].join("|");
  }

  render(ctx: PictureContext): PictureContent {
    const size = Math.max(16, ctx.cfg.size);
    const s = this.pose(ctx);
    const px = size * ARTICULATED_SCALE;
    this.items = presentPose(this.poses.model.rig, this.poses.get(s.pose, s.face), { facing: this.facing, pxPerUnit: px, originX: size / 2, originY: size }, this.items);
    const frame = articulatedFrame(this.items, { facing: this.facing, pxPerUnit: px, floorY: size, ground: "align" }, FACE_ART[s.face]);
    this.stats.renders++;
    return {
      width: size,
      height: size,
      opacity: s.opacity,
      dx: this.dx(size, ctx.cfg.x),
      children: [articulatedTree(frame, { idPrefix: this.o.idPrefix, rotation: this.o.rotation ?? "centre-cw-degrees" })],
    };
  }

  private pose(ctx: PictureContext): ArticulatedPose {
    const walking = ctx.reaction === null && this.walkingUntil > this.lastNow;
    return articulatedPoseFor(ctx.presentation, ctx.reaction ?? (walking ? "walk" : null));
  }


  /** Never left of the screen edge. */
  private dx(size: number, x: number): number {
    return Math.max(-x, this.offset * size);
  }

  private gap(): number {
    return STROLL.minGapMs + Math.floor(this.random() * STROLL.spanGapMs);
  }
}
