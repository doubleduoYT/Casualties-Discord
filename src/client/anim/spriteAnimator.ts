import type { ClipDef } from "../sprites/placeholderArt";
import type { MotionSettings } from "./tween";

export interface PlayOptions {
  /** Restart even if this clip is already playing. */
  restart?: boolean;
  /** Per-clip speed multiplier on top of the global speed. */
  speed?: number;
  /**
   * "immediate" switches now; "frame" waits for the current frame to finish,
   * which avoids visible pops between looping clips.
   */
  transition?: "immediate" | "frame";
  /** Clip to play when a non-looping clip ends. */
  then?: string;
}

/** Sequences atlas frames for named clips. */
export class SpriteAnimator {
  private clipName = "";
  private clip: ClipDef | null = null;
  private frameIdx = 0;
  private elapsed = 0;
  private clipSpeed = 1;
  private pending: { name: string; opts: PlayOptions } | null = null;
  private then: string | undefined;
  finished = false;

  constructor(
    private readonly clips: () => Readonly<Record<string, ClipDef>>,
    private readonly motion: () => MotionSettings,
  ) {}

  get current() {
    return this.clipName;
  }

  /** Atlas frame index to draw. */
  get frame(): number {
    return this.clip ? this.clip.frames[this.frameIdx] : 0;
  }

  play(name: string, opts: PlayOptions = {}) {
    if (!this.clips()[name]) return;
    if (name === this.clipName && !opts.restart) {
      this.clipSpeed = opts.speed ?? this.clipSpeed;
      this.then = opts.then ?? this.then;
      this.pending = null;
      return;
    }
    if (opts.transition === "frame" && this.clip && !this.finished) {
      this.pending = { name, opts: { ...opts, transition: "immediate" } };
      return;
    }
    this.switchTo(name, opts);
  }

  private switchTo(name: string, opts: PlayOptions) {
    this.clipName = name;
    this.clip = this.clips()[name];
    this.frameIdx = 0;
    this.elapsed = 0;
    this.finished = false;
    this.clipSpeed = opts.speed ?? 1;
    this.then = opts.then;
    this.pending = null;
  }

  update(dt: number) {
    const clip = this.clip;
    if (!clip || clip.frames.length === 0) return;
    const m = this.motion();
    // Reduced motion slows idle cycling but keeps clips readable.
    const rate = clip.fps * Math.max(0.05, m.speed) * this.clipSpeed * (m.reducedMotion ? 0.5 : 1);
    if (rate <= 0) return;
    const frameTime = 1 / rate;
    this.elapsed += dt;
    while (this.elapsed >= frameTime) {
      this.elapsed -= frameTime;
      if (this.pending) {
        const p = this.pending;
        this.switchTo(p.name, p.opts);
        return;
      }
      if (this.frameIdx + 1 < clip.frames.length) this.frameIdx++;
      else if (clip.loop) this.frameIdx = 0;
      else {
        this.finished = true;
        this.elapsed = 0;
        if (this.then) this.switchTo(this.then, {});
        return;
      }
    }
  }
}
