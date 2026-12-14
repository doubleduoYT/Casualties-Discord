/**
 * Experimental articulated pet picture (LIMB-RENDER-003).
 *
 * Replaces the legacy sprite inside the same StaticPetView lifecycle: one
 * mount per DISCRETE change (pose, face, facing, stroll step, size), through
 * the same throttle, generation guard, root-loss remount and synchronous
 * dispose. Exactly one picture is mounted, so the sprite and the articulated
 * character are never on screen together.
 *
 * Poses come from the canonical held-pose sampler (articulatedPoses.ts),
 * not from a live ArticulatedCharacter timeline or physics.
 *
 * Artwork bounds (#57 review): a skin is checked once across every pose,
 * face and facing; if its art (rotated textures and decorations included)
 * leaves the size × size box anywhere, the skin is not used (fail closed).
 * As a last resort a picture whose art would overhang is shrunk to fit.
 *
 * What this is NOT: continuous animation. Sunbird (pin 9823d96, and Codex's
 * re-check of upstream 1bdb51f) offers no supported way to update a mounted
 * node, so every picture is a still. A stroll step is shown as a single walk
 * pose at the new position, then a stand pose; nothing is tweened.
 *
 * Rotation: by default rotated parts are SOFTWARE-rotated into small part
 * images (only image + translate, both seen on device in #17/#20). Native
 * `rotation` under the centre-pivot, clockwise-degrees hypothesis (#27/#42)
 * is an opt-in setting until device evidence confirms it. The legacy sprite
 * stays the production default.
 */
import { presentPose, type DrawItem, type Facing } from "../client/render/limbPresentation";
import { articulatedFrame } from "../client/render/limbArt";
import { PartRasterCache } from "../client/render/partRaster";
import type { LoadedSkin } from "../client/skins/manifest";
import { skinArt, skinCondition } from "../client/skins/skinArt";
import { ARTICULATED_POSE_NAMES, ArticulatedPoseLibrary, articulatedPoseFor, FACE_ART, FACE_NAMES, type ArticulatedPose } from "../client/render/articulatedPoses";
import type { ArticulatedFrame, Bounds, PartArt } from "../client/render/limbArt";
import { articulatedTree, type NativeRotation } from "./articulatedTree";
import type { PetPicture, PictureContent, PictureContext } from "./staticPet";

/** Standing height (points per body unit) relative to the pet size; every pose fits a size × size box. */
export const ARTICULATED_SCALE = 0.88;

/**
 * ESTIMATED window width (dp) the placement is clamped to while the real
 * width is unknown. Mounted nodes cannot learn layout today (find/onNode are
 * blind; #44 tests whether events reach mounted nodes). This is an estimate,
 * not a guarantee: a typical phone in portrait is at least this wide, but
 * split-screen, freeform or small windows can be narrower, and then the pet
 * can still be clipped at the right edge. Autonomous walking stays off while
 * the width is only estimated.
 */
export const ASSUMED_MIN_WIDTH = 320;

/** Art may overhang the size × size box by at most this many points (rounding). */
export const ART_TOLERANCE = 0.5;

/** Whether a frame's rotated art union lies inside the size × size box (the tap area). */
export function artFits(b: Bounds, size: number, tolerance = ART_TOLERANCE): boolean {
  return b.left >= -tolerance && b.top >= -tolerance && b.right <= size + tolerance && b.bottom <= size + tolerance;
}

export interface ArticulatedPictureOptions {
  idPrefix: string;
  /** Whether discrete stroll steps are allowed (wander on, reduced motion and battery saver off). */
  strollEnabled?: () => boolean;
  /**
   * Verified usable width in points, or null when unknown. Autonomous
   * movement is DISABLED while it is null (ChatGPT review of #50), and the
   * character is kept inside ASSUMED_MIN_WIDTH instead.
   */
  viewportWidth?: () => number | null;
  random?: () => number;
  /**
   * How rotated parts are drawn. Default "raster" (software rotation: part
   * images + translate only). "centre-cw-degrees" uses native rotation under
   * the #27/#42 hypothesis and is opt-in until device evidence confirms it.
   */
  rotation?: () => NativeRotation;
  /** Selected skin (null = original placeholder art). Textured parts are always software-rotated images. */
  skin?: () => LoadedSkin | null;
  /** Called once per skin whose artwork leaves the pet box in some pose (the skin is then not used). */
  onSkinRejected?: (skinId: string, where: string) => void;
}

/** Reference size for the per-skin fit check; frames scale linearly with size. */
const FIT_CHECK_SIZE = 256;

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
  /** Bounded cache of software-rotated part images (raster mode only). */
  readonly raster = new PartRasterCache();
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
  readonly stats = { renders: 0, steps: 0, turns: 0, skinsRejected: 0, shrunk: 0 };
  /** Per-skin fit verdict: null = fits every pose, face and facing; else where it first failed. */
  private readonly skinFit = new WeakMap<LoadedSkin, string | null>();

  constructor(private readonly o: ArticulatedPictureOptions) {
    this.random = o.random ?? Math.random;
  }

  get currentFacing(): Facing {
    return this.facing;
  }

  advance(now: number, { presentation: p, reaction }: PictureContext): void {
    this.lastNow = now;
    const allowed = (this.o.strollEnabled?.() ?? false) && this.knownWidth() !== null && p.canWalk && reaction === null;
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
    return ["art", s.pose, s.face, s.opacity, this.facing, Math.round(this.dx(ctx.cfg.size, ctx.cfg.x)), this.rotation(), this.usableSkin()?.id ?? "-"].join("|");
  }

  render(ctx: PictureContext): PictureContent {
    const size = Math.max(16, ctx.cfg.size);
    const s = this.pose(ctx);
    const skin = this.usableSkin();
    const art = skin ? skinArt(skin, s.face, this.poses.model.rig, skinCondition(s.pose)) : FACE_ART[s.face];
    let px = size * ARTICULATED_SCALE;
    let frame = this.frame(s, art, size, px);
    if (!artFits(frame.bounds, size)) {
      // Defence in depth: never draw outside the tap box. Built-in art is
      // tested to fit (so this does not run); shrink rather than overhang.
      const b = frame.bounds;
      const k = Math.min(1, size / Math.max(1e-6, b.right - b.left), size / Math.max(1e-6, b.bottom - b.top)) * 0.98;
      px *= k;
      frame = this.frame(s, art, size, px);
      // The art stays on the floor; shift it sideways back into the box.
      const f = frame.bounds;
      const shift = f.left < 0 ? -f.left : f.right > size ? size - f.right : 0;
      for (const r of frame.rects) r.cx += shift;
      f.left += shift;
      f.right += shift;
      this.stats.shrunk++;
    }
    this.stats.renders++;
    return {
      width: size,
      height: size,
      opacity: s.opacity,
      dx: this.dx(size, ctx.cfg.x),
      children: [articulatedTree(frame, { idPrefix: this.o.idPrefix, rotation: this.rotation(), raster: this.raster })],
    };
  }

  /** The selected skin, unless its artwork leaves the box somewhere (then null: default art, fail closed). */
  usableSkin(): LoadedSkin | null {
    const skin = this.o.skin?.() ?? null;
    if (!skin) return null;
    let verdict = this.skinFit.get(skin);
    if (verdict === undefined) {
      verdict = this.checkSkin(skin);
      this.skinFit.set(skin, verdict);
      if (verdict !== null) {
        this.stats.skinsRejected++;
        this.o.onSkinRejected?.(skin.id, verdict);
      }
    }
    return verdict === null ? skin : null;
  }

  private checkSkin(skin: LoadedSkin): string | null {
    const size = FIT_CHECK_SIZE, px = size * ARTICULATED_SCALE;
    for (const pose of ARTICULATED_POSE_NAMES)
      for (const face of FACE_NAMES)
        for (const facing of ["right", "left"] as const) {
          const art = skinArt(skin, face, this.poses.model.rig, skinCondition(pose));
          const f = this.frame({ pose, face, opacity: 1 }, art, size, px, facing);
          if (!artFits(f.bounds, size)) return `${pose}/${face}/${facing}`;
        }
    return null;
  }

  private frame(s: ArticulatedPose, art: Readonly<Record<string, PartArt>>, size: number, px: number, facing: Facing = this.facing): ArticulatedFrame {
    this.items = presentPose(this.poses.model.rig, this.poses.get(s.pose, s.face), { facing, pxPerUnit: px, originX: size / 2, originY: size }, this.items);
    return articulatedFrame(this.items, { facing, pxPerUnit: px, floorY: size, ground: "align" }, art);
  }

  private pose(ctx: PictureContext): ArticulatedPose {
    const walking = ctx.reaction === null && this.walkingUntil > this.lastNow;
    return articulatedPoseFor(ctx.presentation, ctx.reaction ?? (walking ? "walk" : null));
  }


  private rotation(): NativeRotation {
    const r = this.o.rotation?.() ?? "raster";
    return r === "centre-cw-degrees" ? r : "raster"; // never "unverified": that refuses most poses
  }

  private knownWidth(): number | null {
    const w = this.o.viewportWidth?.() ?? null;
    return w !== null && Number.isFinite(w) && w > 0 ? w : null;
  }

  /**
   * Shift from the configured x so the whole box (art union and tap area,
   * both inside size × size) stays within [0, width]; width falls back to
   * ASSUMED_MIN_WIDTH. A pet wider than the width is pinned to the left edge.
   */
  private dx(size: number, x: number): number {
    const width = this.knownWidth() ?? ASSUMED_MIN_WIDTH;
    const left = Math.max(0, Math.min(width - size, x + this.offset * size));
    return left - x;
  }

  private gap(): number {
    return STROLL.minGapMs + Math.floor(this.random() * STROLL.spanGapMs);
  }
}
