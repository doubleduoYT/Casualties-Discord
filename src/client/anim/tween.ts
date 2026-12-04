import { clamp01, easings, lerp, type EasingName } from "./easing";

export interface MotionSettings {
  /** Global animation speed multiplier (0.25..3). */
  speed: number;
  /** Reduced motion: decorative tweens complete instantly, no shake/squash. */
  reducedMotion: boolean;
}

interface Step {
  to: number;
  duration: number;
  ease: EasingName;
}

/** A sequence of numeric steps on one channel ("squashX", "offsetY", ...). */
interface Track {
  channel: string;
  from: number;
  steps: Step[];
  index: number;
  elapsed: number;
  decorative: boolean;
  onDone?: () => void;
}

/**
 * Drives numeric channels over time. Channels hold their last value when no
 * track runs, so the renderer can read them every frame.
 */
export class Tweener {
  private values = new Map<string, number>();
  private tracks = new Map<string, Track>();
  constructor(private readonly motion: () => MotionSettings) {}

  value(channel: string, fallback = 0): number {
    return this.values.get(channel) ?? fallback;
  }

  set(channel: string, v: number) {
    this.tracks.delete(channel);
    this.values.set(channel, v);
  }

  /**
   * Starts a sequence on `channel`, replacing any running one. `decorative`
   * tracks (squash, shake) are skipped under reduced motion: the channel jumps
   * to the final value.
   */
  sequence(channel: string, steps: Step[], opts: { from?: number; decorative?: boolean; onDone?: () => void } = {}) {
    const decorative = opts.decorative ?? true;
    const from = opts.from ?? this.value(channel, steps.length ? steps[0].to : 0);
    if (steps.length === 0 || (decorative && this.motion().reducedMotion)) {
      this.tracks.delete(channel);
      this.values.set(channel, steps.length ? steps[steps.length - 1].to : from);
      opts.onDone?.();
      return;
    }
    this.values.set(channel, from);
    this.tracks.set(channel, { channel, from, steps, index: 0, elapsed: 0, decorative, onDone: opts.onDone });
  }

  to(channel: string, to: number, duration: number, ease: EasingName = "quadOut", decorative = false) {
    this.sequence(channel, [{ to, duration, ease }], { decorative });
  }

  isRunning(channel?: string) {
    return channel ? this.tracks.has(channel) : this.tracks.size > 0;
  }

  update(dt: number) {
    const speed = Math.max(0.05, this.motion().speed);
    const done: Track[] = [];
    for (const t of this.tracks.values()) {
      let remaining = dt * speed;
      while (remaining > 0 && t.index < t.steps.length) {
        const step = t.steps[t.index];
        const need = step.duration - t.elapsed;
        if (remaining >= need) {
          remaining -= need;
          t.from = step.to;
          t.index++;
          t.elapsed = 0;
          this.values.set(t.channel, step.to);
        } else {
          t.elapsed += remaining;
          remaining = 0;
          const k = easings[step.ease](clamp01(step.duration > 0 ? t.elapsed / step.duration : 1));
          this.values.set(t.channel, lerp(t.from, step.to, k));
        }
      }
      if (t.index >= t.steps.length) done.push(t);
    }
    for (const t of done) {
      this.tracks.delete(t.channel);
      t.onDone?.();
    }
  }

  clear() {
    this.tracks.clear();
  }
}
