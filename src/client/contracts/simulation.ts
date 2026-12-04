/**
 * PROPOSED shared simulation interface (client side of the contract).
 *
 * STATUS: PROPOSAL. `src/core/` and `docs/API_CONTRACT.md` did not exist when
 * this was written, so the client codes against this shape. It is *not* a
 * simulation implementation: the client never computes vitals, damage or
 * healing. Codex (owner of `src/core/`) is asked to provide an object that
 * satisfies `SimulationApi`, or to send back the real contract so this file
 * becomes a thin adapter to it. See docs/handoffs/claude.md, "Required actions".
 *
 * Everything the client reads is a read-only snapshot; everything it asks for
 * goes through `dispatch`, and the core decides the outcome.
 */

/** 0..100, where 100 is "fully satisfied" (full energy, not hungry, ...). */
export type Percent = number;

export interface Vitals {
  /** 100 = rested, 0 = exhausted. */
  energy: Percent;
  /** 100 = full, 0 = starving. */
  satiety: Percent;
  /** 100 = hydrated, 0 = dehydrated. */
  hydration: Percent;
  /** 100 = very happy, 0 = miserable. */
  mood: Percent;
  /** Overall health, 100 = unharmed. */
  health: Percent;
  /** 0 = no pain, 100 = unbearable. */
  pain: Percent;
}

export interface BodyPartState {
  id: string;
  /** Localisation key preferred; `label` is a fallback. */
  labelKey?: string;
  label: string;
  /** 0..1, 1 = intact. */
  condition: number;
  bleeding: boolean;
  fractured: boolean;
  bandaged: boolean;
  /** True when this part is needed for walking (legs, feet). */
  locomotion: boolean;
}

export interface InventoryItem {
  /** Stack/instance id. */
  id: string;
  /** Definition id (e.g. "food.bread"). */
  itemId: string;
  labelKey?: string;
  label: string;
  quantity: number;
  /** Capability tags: "food", "drink", "medical", "bandage", "splint", "painkiller", ... */
  tags: readonly string[];
}

export type Posture = "standing" | "sitting" | "lying";

export interface CharacterStatus {
  sleeping: boolean;
  unconscious: boolean;
  dead: boolean;
  /** Core decides mobility; the client only animates what is allowed. */
  canWalk: boolean;
  canRun: boolean;
  canJump: boolean;
  /** 0 = normal gait, 1 = severe limp. */
  limp: number;
  posture: Posture;
  exploring: boolean;
}

export interface Appearance {
  /** Character/species preset id. */
  preset: string;
  /** Palette preset id or custom colors (ARGB numbers). */
  palette: string;
  customColors?: { body?: number; accent?: number; eye?: number };
}

export interface CharacterSnapshot {
  /** Monotonic; the client re-renders only when it changes. */
  revision: number;
  characterId: string;
  name: string;
  appearance: Appearance;
  vitals: Vitals;
  status: CharacterStatus;
  body: readonly BodyPartState[];
  inventory: readonly InventoryItem[];
}

export interface CharacterSummary {
  characterId: string;
  name: string;
  appearance: Appearance;
}

/** Requests the client may send. The core validates and decides the outcome. */
export type SimulationAction =
  | { type: "feed"; inventoryId: string }
  | { type: "drink"; inventoryId: string }
  | { type: "sleep" }
  | { type: "wake" }
  | { type: "treat"; partId: string; inventoryId: string }
  | { type: "explore"; durationMinutes: number }
  | { type: "pet" }
  | { type: "selectCharacter"; characterId: string }
  | { type: "setAppearance"; appearance: Appearance }
  /**
   * Local Discord activity as a coarse signal. Never carries message content,
   * user ids or channel names. `kind` lists are in `DiscordActivityKind`.
   */
  | { type: "discordActivity"; kind: DiscordActivityKind; count: number }
  | { type: "physicalImpact"; severity: number };

export type DiscordActivityKind =
  | "messageSent"
  | "messageReceived"
  | "mentionReceived"
  | "reactionAdded"
  | "channelChanged"
  | "voiceJoined"
  | "voiceLeft"
  | "appForeground"
  | "appBackground";

export interface ActionResult {
  ok: boolean;
  /** Localisation key explaining a refusal ("sim.refused.notHungry", ...). */
  reasonKey?: string;
}

/** Discrete outcomes the client may react to visually. */
export type SimulationEvent =
  | { type: "ate"; itemId: string }
  | { type: "drank"; itemId: string }
  | { type: "treated"; partId: string; itemId: string }
  | { type: "injured"; partId: string; severity: number }
  | { type: "fellAsleep" }
  | { type: "wokeUp" }
  | { type: "explorationFinished"; foundItemIds: readonly string[] }
  | { type: "levelChanged"; vital: keyof Vitals; direction: "up" | "down" };

export interface SimulationApi {
  getSnapshot(): CharacterSnapshot;
  listCharacters(): readonly CharacterSummary[];
  /** Returns an unsubscribe function. */
  subscribe(listener: (snapshot: CharacterSnapshot) => void): () => void;
  onEvent(listener: (event: SimulationEvent) => void): () => void;
  dispatch(action: SimulationAction): ActionResult;
  /**
   * Advances simulated time. The client calls it from its scheduler with real
   * elapsed seconds; the core owns all rates and may clamp large gaps.
   */
  advance(elapsedSeconds: number): void;
  /** Persistence is owned by the core; the client only supplies storage. */
  serialize(): unknown;
  restore(data: unknown): void;
}
