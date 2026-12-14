/**
 * Articulated pet pose library (pure; no host APIs).
 *
 * Builds named, grounded pose buffers for the 16-part anatomical rig
 * (src/core/experimental/limbs) and picks one from the existing presentation
 * state. `stand`, `rest` and `sleep` are the core's canonical presets; the
 * other poses are client-side presentation presets expressed as joint angles
 * on the same rig. They are cosmetic only: nothing here feeds back into the
 * survival simulation, injury mechanics or the save.
 *
 * Head movement and expressions are discrete: an expression adds a head
 * angle offset (looking up when happy, down when sad) and swaps the head's
 * face details. Every (pose, expression) buffer is computed once, grounded
 * on its own lowest rotated box edge, and cached; later look-ups allocate
 * nothing.
 */
import { KinematicModel, POSES, type JointAngles, type PartId as CorePartId } from "../../core/experimental/limbs";
import type { Presentation } from "../presentation/mapper";
import { LIMB_PALETTE, PLACEHOLDER_LIMB_ART, type DetailArt, type PartArt } from "./limbArt";

export const ARTICULATED_POSE_NAMES = Object.freeze([
  "stand", "walk", "sit", "rest", "sleep", "eat", "drink", "incapacitated", "recover", "pet",
] as const);
export type ArticulatedPoseName = typeof ARTICULATED_POSE_NAMES[number];

export const FACE_NAMES = Object.freeze([
  "normal", "happy", "sad", "tired", "hungry", "hurt", "scared", "sleep", "eat", "bliss",
] as const);
export type FaceName = typeof FACE_NAMES[number];

/** Short explicit reactions the renderer can show over the idle pose. */
export type ArticulatedReaction = "eat" | "drink" | "pet" | "recover" | "walk" | null;

interface Preset {
  /** Root (lowerTorso) angle, radians, counter-clockwise. */
  rootAngle: number;
  angles: JointAngles;
}

/** Client presentation presets (original). Angles are local, radians, CCW; neutral faces +X. */
const CLIENT_PRESETS: Readonly<Record<Exclude<ArticulatedPoseName, "stand" | "rest" | "sleep">, Preset>> = Object.freeze({
  walk: {
    rootAngle: 0,
    angles: {
      upperTorso: -0.06, head: 0.04, tail: 0.25,
      leftUpperArm: -0.45, leftForearm: 0.35, rightUpperArm: 0.45, rightForearm: 0.4,
      leftThigh: 0.5, leftShin: -0.25, leftFoot: -0.1,
      rightThigh: -0.35, rightShin: -0.55, rightFoot: 0.35,
    },
  },
  sit: {
    rootAngle: 0.12,
    angles: {
      upperTorso: -0.1, head: -0.02, tail: -0.9,
      leftUpperArm: 0.35, leftForearm: 0.5, rightUpperArm: 0.3, rightForearm: 0.45,
      leftThigh: 1.45, leftShin: -0.35, leftFoot: -0.3,
      rightThigh: 1.5, rightShin: -0.45, rightFoot: -0.3,
    },
  },
  eat: {
    rootAngle: 0,
    angles: {
      upperTorso: -0.18, head: -0.3, tail: 0.3,
      leftUpperArm: 1.15, leftForearm: 1.5, leftHand: 0.3,
      rightUpperArm: 1.05, rightForearm: 1.6, rightHand: 0.3,
      leftThigh: 0.35, leftShin: -0.6, leftFoot: 0.25,
      rightThigh: 0.3, rightShin: -0.55, rightFoot: 0.25,
    },
  },
  drink: {
    rootAngle: 0,
    angles: {
      upperTorso: 0.08, head: 0.5, tail: 0.15,
      leftUpperArm: 0.15, leftForearm: 0.2,
      rightUpperArm: 1.6, rightForearm: 1.25, rightHand: 0.4,
    },
  },
  incapacitated: {
    rootAngle: -Math.PI / 2,
    angles: {
      upperTorso: -0.05, head: -0.45, tail: -1.05,
      leftUpperArm: 0.3, leftForearm: 0.25, rightUpperArm: -0.25, rightForearm: 0.15,
      leftHand: -0.2, rightHand: -0.2,
      leftThigh: 0.15, leftShin: -0.15, rightThigh: 0.35, rightShin: -0.3,
      leftFoot: 0.4, rightFoot: 0.4,
    },
  },
  recover: {
    rootAngle: 0,
    angles: {
      upperTorso: -0.25, head: 0.1, tail: 0.2,
      leftUpperArm: 0.85, leftForearm: 0.55, rightUpperArm: -0.3, rightForearm: 0.3,
      leftThigh: 1.45, leftShin: -1.45, leftFoot: 0.1,
      rightThigh: 0, rightShin: -1.55, rightFoot: 0.8,
    },
  },
  pet: {
    rootAngle: 0,
    angles: {
      upperTorso: 0.04, head: 0.28, tail: 0.75,
      leftUpperArm: 0.2, leftForearm: 0.3, rightUpperArm: 0.25, rightForearm: 0.35,
    },
  },
});

/** Head angle offset per face (radians, CCW = look up for a pet facing +X). */
const HEAD_TILT: Readonly<Record<FaceName, number>> = Object.freeze({
  normal: 0, happy: 0.12, sad: -0.22, tired: -0.18, hungry: -0.06, hurt: -0.14, scared: 0.08, sleep: 0, eat: 0, bliss: 0.1,
});

const P = LIMB_PALETTE;
const d = (name: string, x: number, y: number, w: number, h: number, color: number): DetailArt => Object.freeze({ name, x, y, w, h, color });

/**
 * Face details in the head's local frame (model units, +X forward, +Y up the
 * head). Every face keeps an eye at the same place so expressions read as
 * the same character; the ear and nose come from the base art.
 */
const FACE_DETAILS: Readonly<Record<FaceName, readonly DetailArt[]>> = Object.freeze({
  normal: [d("eye", 0.035, 0.025, 0.025, 0.025, P.dark), d("mouth", 0.055, -0.045, 0.03, 0.008, P.dark)],
  happy: [d("eye", 0.035, 0.03, 0.03, 0.012, P.dark), d("mouth", 0.05, -0.045, 0.045, 0.014, P.dark), d("cheek", 0.015, -0.02, 0.025, 0.015, 0xffe8907a)],
  sad: [d("eye", 0.035, 0.018, 0.022, 0.022, P.dark), d("brow", 0.03, 0.055, 0.035, 0.008, P.dark), d("mouth", 0.055, -0.055, 0.022, 0.008, P.dark)],
  tired: [d("eye", 0.035, 0.02, 0.03, 0.01, P.dark), d("bag", 0.035, 0.005, 0.028, 0.006, P.joint), d("mouth", 0.055, -0.05, 0.02, 0.008, P.dark)],
  hungry: [d("eye", 0.035, 0.025, 0.025, 0.025, P.dark), d("mouth", 0.055, -0.05, 0.028, 0.024, P.dark)],
  hurt: [d("eye", 0.035, 0.022, 0.032, 0.01, P.dark), d("brow", 0.032, 0.05, 0.035, 0.008, P.dark), d("bandage", -0.01, 0.075, 0.08, 0.022, P.light)],
  scared: [d("eye", 0.035, 0.028, 0.036, 0.036, P.dark), d("glint", 0.04, 0.034, 0.012, 0.012, P.light), d("mouth", 0.055, -0.05, 0.018, 0.022, P.dark)],
  sleep: [d("eye", 0.035, 0.02, 0.032, 0.008, P.dark), d("mouth", 0.055, -0.048, 0.016, 0.008, P.dark)],
  eat: [d("eye", 0.035, 0.03, 0.03, 0.012, P.dark), d("mouth", 0.06, -0.045, 0.035, 0.03, P.dark)],
  bliss: [d("eye", 0.035, 0.03, 0.032, 0.01, P.dark), d("mouth", 0.05, -0.045, 0.045, 0.014, P.dark), d("cheek", 0.015, -0.02, 0.03, 0.018, 0xffe8907a)],
});

const BASE_HEAD_DETAILS = PLACEHOLDER_LIMB_ART.head.details.filter((x) => x.name !== "eye");

/** Art tables with the head's face replaced; built once per face. */
export const FACE_ART: Readonly<Record<FaceName, Readonly<Record<string, PartArt>>>> = Object.freeze(
  Object.fromEntries(
    FACE_NAMES.map((f) => [
      f,
      Object.freeze({ ...PLACEHOLDER_LIMB_ART, head: Object.freeze({ color: PLACEHOLDER_LIMB_ART.head.color, details: Object.freeze([...BASE_HEAD_DETAILS, ...FACE_DETAILS[f]]) }) }),
    ]),
  ) as unknown as Record<FaceName, Readonly<Record<string, PartArt>>>,
);

export interface ArticulatedPose {
  pose: ArticulatedPoseName;
  face: FaceName;
  /** 0..1 overall opacity (a dead pet is faded, as in the legacy renderer). */
  opacity: number;
}

const EXPRESSION_FACE: Readonly<Record<string, FaceName>> = Object.freeze({
  normal: "normal", happy: "happy", tired: "tired", sad: "sad", hungry: "hungry", hurt: "hurt",
});

/**
 * Maps presentation state plus an optional reaction to a pose. Conditions
 * (dead, incapacitated, sleeping) always win over reactions, matching the
 * legacy `staticPoseFor`.
 */
export function articulatedPoseFor(p: Presentation, reaction: ArticulatedReaction): ArticulatedPose {
  if (p.dead) return { pose: "incapacitated", face: "sleep", opacity: 0.55 };
  if (p.incapacitated) return { pose: "incapacitated", face: "hurt", opacity: 0.85 };
  if (p.sleeping) return { pose: "sleep", face: "sleep", opacity: 1 };
  const face = EXPRESSION_FACE[p.expression] ?? "normal";
  switch (reaction) {
    case "eat":
      return { pose: "eat", face: "eat", opacity: 1 };
    case "drink":
      return { pose: "drink", face: "bliss", opacity: 1 };
    case "pet":
      return { pose: "pet", face: "bliss", opacity: 1 };
    case "recover":
      return { pose: "recover", face: "happy", opacity: 1 };
    case "walk":
      return { pose: "walk", face, opacity: 1 };
    default:
      break;
  }
  if (p.idleClip === "sit") return { pose: "sit", face, opacity: 1 };
  if (p.idleClip === "tired") return { pose: "rest", face, opacity: 1 };
  return { pose: "stand", face, opacity: 1 };
}

/**
 * Lazily built, cached pose buffers. One instance per renderer; the model
 * and buffers are reused for the life of the plugin.
 */
export class ArticulatedPoseLibrary {
  readonly model = new KinematicModel();
  private readonly cache = new Map<string, Float32Array>();

  /** Grounded pose buffer for `pose` with the face's head tilt. Do not mutate. */
  get(pose: ArticulatedPoseName, face: FaceName = "normal"): Float32Array {
    const key = `${pose}|${face}`;
    let buf = this.cache.get(key);
    if (!buf) {
      buf = this.build(pose, HEAD_TILT[face] ?? 0);
      this.cache.set(key, buf);
    }
    return buf;
  }

  get cachedPoses(): number {
    return this.cache.size;
  }

  private build(pose: ArticulatedPoseName, headTilt: number): Float32Array {
    let rootAngle: number;
    let angles: JointAngles;
    if (pose === "stand" || pose === "rest" || pose === "sleep") {
      rootAngle = POSES[pose].root.angle;
      angles = POSES[pose].angles;
    } else {
      rootAngle = CLIENT_PRESETS[pose].rootAngle;
      angles = CLIENT_PRESETS[pose].angles;
    }
    if (headTilt !== 0) {
      const head = (angles as Partial<Record<CorePartId, number>>).head ?? 0;
      angles = { ...angles, head: head + headTilt };
    }
    const raw = this.model.forward(angles, { x: 0, y: 0, angle: rootAngle });
    return this.model.forward(angles, { x: 0, y: -lowestEdge(this.model, raw), angle: rootAngle });
  }
}

/** Lowest rotated box edge of a pose (model units, Y up). */
export function lowestEdge(model: KinematicModel, pose: Float32Array): number {
  let lowest = Infinity;
  const parts = model.rig.parts;
  for (let i = 0; i < parts.length; i++) {
    const a = pose[i * 3 + 2];
    const half = (Math.abs(Math.cos(a)) * parts[i].length + Math.abs(Math.sin(a)) * parts[i].width) / 2;
    lowest = Math.min(lowest, pose[i * 3 + 1] - half);
  }
  return lowest;
}
