import type { PetSnapshot } from "../../shared/contract";
import type { OutcomeEvent } from "../sim/simulationHost";

/**
 * Maps the core's authoritative snapshot (shared contract v1) to presentation
 * cues. Nothing here changes the simulation; the thresholds only choose which
 * animation or face to show. If the core later publishes its own expression
 * hints, prefer them over these.
 *
 * Contract semantics: satiety/hydration are 0-100, where higher means more
 * fed/hydrated (docs/API_CONTRACT.md).
 */
export type Expression = "normal" | "happy" | "tired" | "sad" | "hungry" | "hurt";

export interface Presentation {
  expression: Expression;
  sleeping: boolean;
  /** Incapacitated or dead: no autonomous behaviour at all. */
  incapacitated: boolean;
  dead: boolean;
  canWalk: boolean;
  canRun: boolean;
  canJump: boolean;
  /** 0..1, cosmetic only: low health shows a limping walk. */
  limp: number;
  idleClip: "idle" | "tired" | "sit";
  /** 0..1, how eagerly the pet wanders. */
  activity: number;
  ambientFx: "sweat" | null;
}

export const DISPLAY_THRESHOLDS = {
  tiredEnergy: 25,
  hungrySatiety: 30,
  thirstyHydration: 25,
  hurtHealth: 40,
  happyHappiness: 70,
  sadHappiness: 30,
} as const;

export function present(s: PetSnapshot): Presentation {
  const v = s.stats;
  const T = DISPLAY_THRESHOLDS;
  const sleeping = s.condition === "sleeping";
  const dead = s.condition === "dead";
  const incapacitated = s.condition === "incapacitated" || dead;

  let expression: Expression = "normal";
  if (v.happiness >= T.happyHappiness) expression = "happy";
  if (v.happiness <= T.sadHappiness) expression = "sad";
  if (v.satiety <= T.hungrySatiety || v.hydration <= T.thirstyHydration) expression = "hungry";
  if (v.energy <= T.tiredEnergy) expression = "tired";
  if (v.health <= T.hurtHealth) expression = "hurt";

  const tired = v.energy <= T.tiredEnergy;
  const limp = v.health >= 60 ? 0 : Math.min(1, (60 - v.health) / 60);
  const able = !incapacitated && !sleeping;
  const activity = able ? Math.max(0.1, Math.min(1, (v.energy / 100) * 0.7 + (v.happiness / 100) * 0.3 - limp * 0.4)) : 0;

  return {
    expression,
    sleeping,
    incapacitated,
    dead,
    canWalk: able,
    canRun: able && !tired && limp < 0.3,
    canJump: able && limp < 0.5,
    limp,
    idleClip: tired ? "tired" : limp > 0.6 ? "sit" : "idle",
    activity,
    ambientFx: v.hydration <= T.thirstyHydration ? "sweat" : null,
  };
}

/** One-shot cosmetic reactions to simulation outcomes. */
export interface Reaction {
  clip?: "eat" | "jump" | "land";
  clipSeconds?: number;
  face?: string;
  faceSeconds?: number;
  fx?: string;
  fxCount?: number;
  squash?: boolean;
}

export function reactionFor(e: OutcomeEvent): Reaction | null {
  switch (e.type) {
    case "ate":
      return { clip: "eat", clipSeconds: 1.6, face: "eat", faceSeconds: 1.6, fx: "crumb", fxCount: 2 };
    case "drank":
      return { clip: "eat", clipSeconds: 1.2, face: "eatClosed", faceSeconds: 1.2, fx: "droplet" };
    case "wokeUp":
      return { clip: "jump", clipSeconds: 0.3, squash: true };
    case "fellAsleep":
      return { fx: "zzz" };
    case "recovered":
      return { face: "happy", faceSeconds: 2, fx: "plus", squash: true };
    case "incapacitated":
      return { face: "hurt", faceSeconds: 3, fx: "alert" };
    case "resupplied":
      return { face: "happy", faceSeconds: 1.5 };
    case "refused":
      return { face: "sad", faceSeconds: 1.2, fx: "sweat" };
    default:
      return null;
  }
}
