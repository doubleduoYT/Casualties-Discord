import type { ActivityLevel } from "../pet/petController";

export interface PerfSettings {
  batterySaver: boolean;
  /** Upper bound chosen by the user: 15, 24 or 30. */
  maxFps: number;
}

/**
 * Frame interval for the pet loop. Every frame is a bridge round-trip to
 * Phoenix's UI thread, so idle and sleeping pets tick far less often, and a
 * hidden pet only ticks the simulation clock.
 */
export function frameIntervalMs(activity: ActivityLevel, s: PerfSettings, appBackground: boolean): number {
  // Throttle only: an idle user may still be reading with the pet on screen.
  if (appBackground) return 1000;
  const cap = Math.max(5, Math.min(30, s.maxFps));
  let fps: number;
  switch (activity) {
    case "busy":
      fps = cap;
      break;
    case "idle":
      fps = Math.min(cap, 8);
      break;
    case "sleeping":
      fps = 3;
      break;
    case "hidden":
      return 2000;
  }
  if (s.batterySaver) fps = Math.max(2, Math.floor(fps / 2));
  return Math.round(1000 / fps);
}

/**
 * Infers background/foreground from timer behaviour. Sunbird does not expose
 * Phoenix's `@app` host events to plugins (verified in
 * crates/runtime-mobile/src/patches/events.rs), so this is a heuristic: when
 * the OS suspends the process, sleeps overshoot by a wide margin, and when no
 * UI event has arrived for a long time the app is probably not in front.
 */
export class LifecycleHeuristic {
  private lastUiEventAt = 0;
  private background = false;
  constructor(
    /** Clock at start-up; counts as the most recent UI activity. */
    start: number,
    readonly idleAfterMs = 10 * 60_000,
    readonly overshootMs = 30_000,
  ) {
    this.lastUiEventAt = start;
  }

  uiEvent(now: number) {
    this.lastUiEventAt = now;
    if (this.background) {
      this.background = false;
      return "foreground" as const;
    }
    return null;
  }

  /** Call after each sleep with the intended and actual elapsed time. */
  tick(now: number, intendedMs: number, actualMs: number): "background" | "foreground" | null {
    const overshoot = actualMs - intendedMs > this.overshootMs;
    const idle = now - this.lastUiEventAt > this.idleAfterMs;
    if (!this.background && idle) {
      this.background = true;
      return "background";
    }
    if (overshoot && !this.background) {
      // Woken after a long suspension: we were in the background meanwhile.
      this.lastUiEventAt = now;
      return "foreground";
    }
    return null;
  }

  get isBackground() {
    return this.background;
  }
}
