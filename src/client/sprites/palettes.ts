import type { Argb } from "./png";

/**
 * Client-only cosmetic choice. Not part of the shared simulation contract:
 * it is stored with the client's own preferences, never in the core save.
 */
export interface Appearance {
  palette: string;
  customColors?: { body?: number; accent?: number; eye?: number };
}

/** Palette slots shared by every placeholder sheet. */
export const SLOT = {
  clear: 0,
  outline: 1,
  body: 2,
  shade: 3,
  belly: 4,
  white: 5,
  pupil: 6,
  blush: 7,
  bandage: 8,
  red: 9,
  dream: 10,
  heart: 11,
  water: 12,
} as const;

interface Preset {
  body: Argb;
  belly: Argb;
  eye: Argb;
}

export const PALETTE_PRESETS: Record<string, Preset> = {
  slate: { body: 0xff8a94a6, belly: 0xffc9ced8, eye: 0xff1b1d24 },
  moss: { body: 0xff6f9a62, belly: 0xffc4dcae, eye: 0xff16200f },
  ember: { body: 0xffc8664b, belly: 0xfff0c39f, eye: 0xff2a0f0a },
  sand: { body: 0xffd2b278, belly: 0xfff4e5c1, eye: 0xff2b1f0c },
  night: { body: 0xff4c4f8c, belly: 0xff9da3d9, eye: 0xfff2f2ff },
};

export const PALETTE_IDS = Object.keys(PALETTE_PRESETS);

function darken(c: Argb, f: number): Argb {
  const ch = (s: number) => Math.round(((c >>> s) & 0xff) * f) & 0xff;
  return ((0xff << 24) | (ch(16) << 16) | (ch(8) << 8) | ch(0)) >>> 0;
}

export function paletteFor(appearance: Pick<Appearance, "palette" | "customColors">): Argb[] {
  const base = PALETTE_PRESETS[appearance.palette] ?? PALETTE_PRESETS.slate;
  const body = appearance.customColors?.body ?? base.body;
  const belly = appearance.customColors?.accent ?? base.belly;
  const eye = appearance.customColors?.eye ?? base.eye;
  return [
    0x00000000, // clear
    darken(body, 0.35), // outline
    body,
    darken(body, 0.78), // shade
    belly,
    0xfffafafa, // white
    eye,
    0xffe89aa8, // blush
    0xfff2efe6, // bandage
    0xffc8323c, // red
    0xffa9b8ff, // dream
    0xffef4d6a, // heart
    0xff6fc3ff, // water
  ];
}

export function paletteKey(appearance: Pick<Appearance, "palette" | "customColors">): string {
  const c = appearance.customColors;
  return c ? `${appearance.palette}:${c.body ?? ""}:${c.accent ?? ""}:${c.eye ?? ""}` : appearance.palette;
}
