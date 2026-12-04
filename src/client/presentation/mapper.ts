import type { CharacterSnapshot, SimulationEvent } from "../contracts/simulation";

/**
 * Maps authoritative simulation state to presentation cues. Nothing here
 * changes the simulation; thresholds only choose which animation to show.
 * If the core later publishes its own expression hints, prefer those.
 */
export type Expression = "normal" | "happy" | "tired" | "sad" | "hungry" | "hurt" | "scared";

export interface Presentation {
  expression: Expression;
  sleeping: boolean;
  /** Unconscious or dead: no autonomous behaviour at all. */
  incapacitated: boolean;
  dead: boolean;
  canWalk: boolean;
  canRun: boolean;
  canJump: boolean;
  limp: number;
  idleClip: "idle" | "tired" | "sit";
  /** 0..1 — how eagerly the pet wanders. */
  activity: number;
  ambientFx: "sweat" | null;
  exploring: boolean;
}

export const DISPLAY_THRESHOLDS = {
  tiredEnergy: 25,
  hungrySatiety: 30,
  thirstyHydration: 25,
  hurtPain: 50,
  hurtHealth: 40,
  happyMood: 70,
  sadMood: 30,
} as const;

export function present(s: CharacterSnapshot): Presentation {
  const v = s.vitals;
  const st = s.status;
  const T = DISPLAY_THRESHOLDS;
  let expression: Expression = "normal";
  if (v.mood >= T.happyMood) expression = "happy";
  if (v.mood <= T.sadMood) expression = "sad";
  if (v.satiety <= T.hungrySatiety) expression = "hungry";
  if (v.energy <= T.tiredEnergy) expression = "tired";
  if (v.pain >= T.hurtPain || v.health <= T.hurtHealth) expression = "hurt";

  const incapacitated = st.unconscious || st.dead;
  const tired = v.energy <= T.tiredEnergy;
  const activity = incapacitated || st.sleeping
    ? 0
    : Math.max(0.1, Math.min(1, (v.energy / 100) * 0.7 + (v.mood / 100) * 0.3 - st.limp * 0.4));

  return {
    expression,
    sleeping: st.sleeping,
    incapacitated,
    dead: st.dead,
    canWalk: st.canWalk && !incapacitated && !st.sleeping,
    canRun: st.canRun && !incapacitated && !st.sleeping && !tired,
    canJump: st.canJump && !incapacitated && !st.sleeping,
    limp: st.limp,
    idleClip: st.posture === "sitting" ? "sit" : tired ? "tired" : "idle",
    activity,
    ambientFx: v.hydration <= T.thirstyHydration || v.pain >= T.hurtPain ? "sweat" : null,
    exploring: st.exploring,
  };
}

/** One-shot reactions to simulation outcomes. */
export interface Reaction {
  clip?: "eat" | "jump" | "land";
  clipSeconds?: number;
  face?: string;
  faceSeconds?: number;
  fx?: string;
  fxCount?: number;
  squash?: boolean;
}

export function reactionFor(e: SimulationEvent): Reaction | null {
  switch (e.type) {
    case "ate":
      return { clip: "eat", clipSeconds: 1.6, face: "eat", faceSeconds: 1.6, fx: "crumb", fxCount: 2 };
    case "drank":
      return { clip: "eat", clipSeconds: 1.2, face: "eatClosed", faceSeconds: 1.2, fx: "droplet" };
    case "treated":
      return { face: "happy", faceSeconds: 2.5, fx: "plus", squash: true };
    case "injured":
      return { face: "hurt", faceSeconds: 3, fx: "alert", squash: true };
    case "wokeUp":
      return { clip: "jump", clipSeconds: 0.3, squash: true };
    case "explorationFinished":
      return { face: "happy", faceSeconds: 2, fx: "sparkle", fxCount: 3 };
    case "fellAsleep":
      return { fx: "zzz" };
    default:
      return null;
  }
}
