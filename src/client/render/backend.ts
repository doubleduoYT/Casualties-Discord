import type { Atlas } from "../sprites/library";

/**
 * Engine-independent rendering surface. `src/phoenix/renderer.ts` implements
 * it on Phoenix's native view tree; `MemoryBackend` implements it headlessly.
 * Units are density-independent points with the origin at the top-left.
 */
export type SpriteId = number;

export interface SpriteDesc {
  atlas: Atlas;
  /** Higher draws above lower. */
  layer: number;
  /** Only interactive sprites receive touches; everything else passes through. */
  interactive: boolean;
  /** Stable debug/accessibility label, e.g. "pet.body". */
  label: string;
  /** Displayed size; defaults to the atlas frame size. */
  width?: number;
  height?: number;
}

export interface SpriteState {
  /** Top-left of the frame. */
  x: number;
  y: number;
  frame: number;
  /** Degrees, clockwise, around the frame centre. */
  rotation: number;
  /** Negative X mirrors horizontally. */
  scaleX: number;
  scaleY: number;
  opacity: number;
  visible: boolean;
}

export const DEFAULT_STATE: SpriteState = { x: 0, y: 0, frame: 0, rotation: 0, scaleX: 1, scaleY: 1, opacity: 1, visible: true };

export interface Bounds {
  width: number;
  height: number;
}

export type TouchKind = "tap" | "longPress" | "dragStart" | "dragMove" | "dragEnd";

export interface TouchInput {
  sprite: SpriteId;
  kind: TouchKind;
  /** Pointer position in screen points, when the platform reports it. */
  x?: number;
  y?: number;
  /** Release velocity in points/second, when reported. */
  vx?: number;
  vy?: number;
}

export interface BackendCapabilities {
  /**
   * "pointer": drag events carry positions; "none": only tap/long-press are
   * available and dragging falls back to pick-up-and-toss.
   */
  drag: "pointer" | "none";
}

export interface RenderBackend {
  readonly capabilities: BackendCapabilities;
  createSprite(desc: SpriteDesc): SpriteId;
  setAtlas(id: SpriteId, atlas: Atlas): void;
  /** Queues a state change; only changed properties are sent on `commit`. */
  update(id: SpriteId, state: Partial<SpriteState>): void;
  destroySprite(id: SpriteId): void;
  getBounds(): Bounds;
  onBounds(cb: (b: Bounds) => void): () => void;
  onTouch(cb: (t: TouchInput) => void): () => void;
  /** Sends queued changes in one pass. */
  commit(): void;
  /** Removes every node and listener. Safe to call twice. */
  dispose(): void;
}
