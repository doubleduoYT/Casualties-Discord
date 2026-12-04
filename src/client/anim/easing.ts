export type Easing = (t: number) => number;

const c1 = 1.70158;
const c3 = c1 + 1;

export const easings = {
  linear: (t: number) => t,
  quadIn: (t: number) => t * t,
  quadOut: (t: number) => 1 - (1 - t) * (1 - t),
  quadInOut: (t: number) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2),
  cubicOut: (t: number) => 1 - (1 - t) ** 3,
  sineInOut: (t: number) => -(Math.cos(Math.PI * t) - 1) / 2,
  backOut: (t: number) => 1 + c3 * (t - 1) ** 3 + c1 * (t - 1) ** 2,
  /** Godot TRANS_ELASTIC + EASE_OUT, used by DeskSaw's pet squash. */
  elasticOut: (t: number) =>
    t === 0 ? 0 : t === 1 ? 1 : 2 ** (-10 * t) * Math.sin((t * 10 - 0.75) * ((2 * Math.PI) / 3)) + 1,
} satisfies Record<string, Easing>;

export type EasingName = keyof typeof easings;

export const clamp01 = (t: number) => (t < 0 ? 0 : t > 1 ? 1 : t);
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
