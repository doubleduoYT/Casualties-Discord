/**
 * Discrete speech presentation over the merged DialogueEngine (DIALOGUE-001).
 *
 * Sunbird 9823d96 cannot update a mounted node (issue #13), so every visible
 * change of the bubble is a whole remount. The engine's typewriter reveals one
 * character at a time; presenting that would remount per character. This
 * presenter therefore exposes only two states per line:
 *   - null while nothing is said, or while the engine is still "typing";
 *   - the complete line once typing finished, until the engine hides it.
 * That is at most one mount and one removal per line. The engine is used
 * unchanged; its timing (punctuation pauses, hold time) still decides when a
 * line appears and disappears.
 *
 * Rate limits are on top of the engine's own cooldown, so a burst of events
 * (alternating priority triggers such as eat/pet/eat) cannot turn into a burst
 * of remounts. Pure: no host APIs, no timers, no I/O.
 */
import { DialogueEngine, moodTrigger, type Pools, type Trigger } from "../dialogue/engine";

export interface SpeechPresenterOptions {
  /** Minimum seconds between two started lines for ordinary triggers. */
  minGapSeconds?: number;
  /** Minimum seconds between two started lines, even for priority triggers. */
  priorityGapSeconds?: number;
  /** Upper bound of started lines in any 60 s window. */
  maxPerMinute?: number;
  /** Passive (mood) line interval, in seconds: uniformly in [min, max]. */
  passiveMinSeconds?: number;
  passiveMaxSeconds?: number;
  random?: () => number;
}

export interface MoodStats {
  satiety: number;
  hydration: number;
  energy: number;
  happiness: number;
}

/** Longest single engine step; the engine itself clamps a tick to 1 s. */
const STEP = 1;
/** After a long suspension, catch up at most this much speech time. */
const MAX_CATCH_UP = 10;

export class SpeechPresenter {
  private readonly engine: DialogueEngine;
  private clock = 0;
  private lastStart = -Infinity;
  private starts: number[] = [];
  private nextPassive: number;
  private muted = false;
  private sleeping = false;
  private readonly o: Required<Omit<SpeechPresenterOptions, "random">>;
  private readonly random: () => number;
  /** Counters for tests and device logs. */
  readonly stats = { started: 0, limited: 0, passive: 0 };

  constructor(defaults: Pools, custom: Pools = {}, opts: SpeechPresenterOptions = {}) {
    this.random = opts.random ?? Math.random;
    this.engine = new DialogueEngine(defaults, custom, this.random);
    this.o = {
      minGapSeconds: opts.minGapSeconds ?? 12,
      priorityGapSeconds: opts.priorityGapSeconds ?? 4,
      maxPerMinute: opts.maxPerMinute ?? 4,
      passiveMinSeconds: opts.passiveMinSeconds ?? 90,
      passiveMaxSeconds: opts.passiveMaxSeconds ?? 240,
    };
    this.nextPassive = this.passiveDelay();
  }

  setPools(defaults: Pools, custom: Pools = {}) {
    this.engine.setPools(defaults, custom);
  }

  setMuted(value: boolean) {
    this.muted = value;
    this.engine.setMuted(value);
  }

  /** Asleep, incapacitated or dead: quiet, and any current line is cleared. */
  setSleeping(value: boolean) {
    if (value === this.sleeping) return;
    this.sleeping = value;
    this.engine.setSleeping(value);
  }

  get isMuted(): boolean {
    return this.muted;
  }

  /**
   * Starts a line for `trigger` if the rate limits and the engine allow it.
   * Priority triggers may interrupt the current line; ordinary ones may not.
   */
  say(trigger: Trigger, priority = false): boolean {
    if (this.muted || this.sleeping) return false;
    const gap = priority ? this.o.priorityGapSeconds : this.o.minGapSeconds;
    this.starts = this.starts.filter((t) => this.clock - t < 60);
    if (this.clock - this.lastStart < gap || this.starts.length >= this.o.maxPerMinute) {
      this.stats.limited++;
      return false;
    }
    if (!this.engine.trigger(trigger, priority)) return false;
    this.lastStart = this.clock;
    this.starts.push(this.clock);
    this.stats.started++;
    return true;
  }

  /** Advances speech time; with `mood`, may start a passive line. */
  tick(seconds: number, mood?: MoodStats) {
    if (!Number.isFinite(seconds) || seconds <= 0) return;
    let left = Math.min(seconds, MAX_CATCH_UP);
    while (left > 0) {
      const step = Math.min(STEP, left);
      this.engine.tick(step);
      this.clock += step;
      left -= step;
    }
    if (mood && this.clock >= this.nextPassive) {
      this.nextPassive = this.clock + this.passiveDelay();
      if (!this.engine.frame().speaking && this.say(moodTrigger(mood))) this.stats.passive++;
    }
  }

  /** The complete line to show, or null. Never a partially typed line. */
  current(): string | null {
    const f = this.engine.frame();
    return f.speaking && !f.typing && f.text ? f.text : null;
  }

  clear() {
    this.engine.clear();
  }

  private passiveDelay(): number {
    const { passiveMinSeconds: lo, passiveMaxSeconds: hi } = this.o;
    const n = this.random();
    return lo + (Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : 0) * Math.max(0, hi - lo);
  }
}
