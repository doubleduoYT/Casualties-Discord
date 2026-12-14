/**
 * Static-fallback pose selection (CLIENT-003). Pure and engine-independent.
 *
 * On the pinned Sunbird a plugin cannot address the nodes it mounted (issue
 * #13), so the pet is drawn as a fixed pose and replaced only when the pose
 * changes. The pose depends on discrete simulation state and short, explicit
 * reactions, never on animation time, so it changes rarely.
 */
import type { Presentation } from "../presentation/mapper";
import type { SpriteSet } from "../sprites/library";
import { BODY_SIZE, FACE_H, FACE_W } from "../sprites/placeholderArt";

/** Short explicit reactions. The legacy sprite keeps its old output: drink is shown as eat; recover and walk as the idle pose. */
export type StaticReaction = "eat" | "drink" | "pet" | "recover" | "walk" | null;

export interface StaticPose {
  clip: string;
  /** Body atlas frame. */
  frame: number;
  face: string;
  /** Slight transparency marks a pet that is not responsive. */
  opacity: number;
}

const EXPRESSION_FACE: Readonly<Record<string, string>> = {
  normal: "normal",
  happy: "happy",
  tired: "tired",
  sad: "sad",
  hungry: "hungry",
  hurt: "hurt",
  scared: "scared",
};

export function staticPoseFor(p: Presentation, reaction: StaticReaction): StaticPose {
  if (p.dead) return { clip: "sleep", frame: 0, face: "sleep", opacity: 0.55 };
  if (p.incapacitated) return { clip: "sleep", frame: 0, face: "hurt", opacity: 0.8 };
  if (p.sleeping) return { clip: "sleep", frame: 0, face: "sleep", opacity: 1 };
  if (reaction === "eat") return { clip: "eat", frame: 0, face: "eat", opacity: 1 };
  if (reaction === "drink") return { clip: "eat", frame: 0, face: "eat", opacity: 1 };
  if (reaction === "pet") return { clip: p.idleClip, frame: 0, face: "happy", opacity: 1 };
  return { clip: p.idleClip, frame: 0, face: EXPRESSION_FACE[p.expression] ?? "normal", opacity: 1 };
}

export interface PlacedImage {
  uri: string;
  /** Clip box, relative to the pet's top-left. */
  x: number;
  y: number;
  w: number;
  h: number;
  /** Whole atlas size and its offset inside the clip box. */
  atlasW: number;
  atlasH: number;
  offX: number;
  offY: number;
}

export interface StaticLayout {
  size: number;
  body: PlacedImage;
  face: PlacedImage;
}

/**
 * Optional per-frame images (SpriteLibrary.frameUri). With it, each image is
 * exactly one frame (atlasW = w, offsets 0) instead of the whole atlas
 * shifted inside its clip box: identical on-screen geometry, a much smaller
 * decoded bitmap.
 */
export interface FrameImages {
  body(index: number): string;
  face(index: number): string;
}

/** Same geometry as PetController/PhoenixRenderer, frozen to one frame, unrotated, unmirrored. */
export function layoutStaticPose(set: SpriteSet, pose: StaticPose, size: number, frames?: FrameImages): StaticLayout {
  const clip = set.clips[pose.clip] ?? set.clips.idle;
  const bodyFrame = clip?.frames[Math.min(pose.frame, (clip?.frames.length ?? 1) - 1)] ?? 0;
  const b = set.body;
  const br = size / b.frameWidth;
  const ds = size / (BODY_SIZE * set.scale);
  const anchor = set.faceAnchor[bodyFrame] ?? { x: 0, y: 0 };
  const f = set.face;
  const fw = FACE_W * set.scale * ds;
  const fh = FACE_H * set.scale * ds;
  const fr = fw / f.frameWidth;
  const faceFrame = set.faceIndex(pose.face);
  if (frames) {
    const fx = anchor.x * ds;
    const fy = anchor.y * ds;
    return {
      size,
      body: { uri: frames.body(bodyFrame), x: 0, y: 0, w: size, h: size, atlasW: size, atlasH: size, offX: 0, offY: 0 },
      face: { uri: frames.face(faceFrame), x: fx, y: fy, w: fw, h: fh, atlasW: fw, atlasH: fh, offX: 0, offY: 0 },
    };
  }
  return {
    size,
    body: {
      uri: b.uri,
      x: 0,
      y: 0,
      w: size,
      h: size,
      atlasW: b.width * br,
      atlasH: b.height * br,
      offX: -(bodyFrame % b.cols) * b.frameWidth * br,
      offY: -Math.floor(bodyFrame / b.cols) * b.frameHeight * br,
    },
    face: {
      uri: f.uri,
      x: anchor.x * ds,
      y: anchor.y * ds,
      w: fw,
      h: fh,
      atlasW: f.width * fr,
      atlasH: f.height * fr,
      offX: -(faceFrame % f.cols) * f.frameWidth * fr,
      offY: -Math.floor(faceFrame / f.cols) * f.frameHeight * fr,
    },
  };
}

/**
 * Rate limiter for remounts: at least `minIntervalMs` apart and at most
 * `maxPerMinute` in any 60 s window. A refused change stays pending and is
 * applied by a later `tick` (trailing edge), so the final state always wins.
 */
export class RemountThrottle {
  private stamps: number[] = [];
  constructor(
    readonly minIntervalMs = 1000,
    readonly maxPerMinute = 20,
  ) {}

  allowed(now: number): boolean {
    this.stamps = this.stamps.filter((t) => now - t < 60_000);
    const last = this.stamps[this.stamps.length - 1];
    if (last !== undefined && now - last < this.minIntervalMs) return false;
    return this.stamps.length < this.maxPerMinute;
  }

  record(now: number) {
    this.stamps.push(now);
  }

  get recent(): number {
    return this.stamps.length;
  }
}
