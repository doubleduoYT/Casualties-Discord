import type { ArticulatedCharacter, CharacterPublication } from "./character";

const MICROS_PER_SECOND = 1_000_000;
const MAX_DELTA_SECONDS = 1;

/** Coordinates frame time without owning survival outcomes or host timers. */
export class CharacterTimeline {
  private suspended = false;
  private survivalMicros = 0;

  constructor(
    private readonly character: ArticulatedCharacter,
    private readonly tickSurvival: (wholeSeconds: number) => void,
  ) {}

  get needsCosmeticFrame(): boolean { return !this.suspended && this.character.needsTime; }

  /** Host background time is discarded. Existing authoritative catch-up stays host-owned. */
  setSuspended(suspended: boolean): void {
    if (suspended === this.suspended) return;
    this.suspended = suspended;
    this.survivalMicros = 0;
    if (suspended) this.character.cancelGrab();
    this.character.clearClock();
  }

  /** The host may call this at 1 Hz while cosmetics are idle. */
  advance(seconds: number): CharacterPublication {
    if (this.suspended || !Number.isFinite(seconds) || seconds < 0) return null;
    const delta = Math.round(Math.min(seconds, MAX_DELTA_SECONDS) * MICROS_PER_SECOND);
    this.survivalMicros = Math.min(MICROS_PER_SECOND * 2, this.survivalMicros + delta);
    const whole = Math.floor(this.survivalMicros / MICROS_PER_SECOND);
    if (whole > 0) {
      this.tickSurvival(whole);
      this.survivalMicros -= whole * MICROS_PER_SECOND;
    }
    return this.character.needsTime ? this.character.advance(delta / MICROS_PER_SECOND) : null;
  }
}
