/**
 * Software rotation for articulated parts (pure; no host APIs).
 *
 * Native `rotation` on mounted views is not verified on device (#27 row R,
 * #42). This draws a rotated body part, meaning its base rectangle plus its
 * details, into one small palette PNG covering the part's axis-aligned
 * rotated bounds. The host then only needs features already seen on device
 * (#17/#20): an absolutely positioned image with translate, width and height.
 *
 * It is NOT a flattened full-body sprite: every part keeps its own image and
 * its own transform from the rig, so later skins can replace a part texture
 * and the same rasteriser rotates it.
 *
 * Images are cached per part geometry and colour in a bounded LRU, so
 * repeated poses re-use encodings, and encoding happens only when a new
 * pose is mounted (never per frame).
 */
import { pngDataUri, type IndexedImage } from "../sprites/png";
import { shade, unionBounds, type ArtRect, type RectTexture } from "./limbArt";

export interface RasterPart {
  /** Part id. */
  part: string;
  /** Top-left and size in points, in the same space as the ArtRects. */
  left: number;
  top: number;
  w: number;
  h: number;
  uri: string;
}

/** Pixels per point. 2 keeps edges crisp at phone densities without large images. */
export const RASTER_DENSITY = 2;
/** Upper bound on one part image's pixels (a 128 pt pet's torso is far below this). */
export const RASTER_MAX_PIXELS = 256 * 256;

/**
 * Draws `rects` (one part: base first, then details in paint order) into an
 * indexed image. Index 0 is transparent. Later rectangles paint over earlier
 * ones, like the view tree. Rotation is clockwise degrees about each rect
 * centre, matching ArtRect.
 */
export function rasterizePart(rects: readonly ArtRect[], requested = RASTER_DENSITY): { image: IndexedImage; left: number; top: number; w: number; h: number; density: number } {
  if (rects.length === 0) throw new RangeError("No rectangles to rasterize");
  if (!(requested > 0 && requested <= 8)) throw new RangeError("Invalid raster density");
  const b = unionBounds(rects);
  if (![b.left, b.top, b.right, b.bottom].every(Number.isFinite)) throw new RangeError("Part geometry is not finite");
  // A part too large for the pixel budget at the requested density is drawn
  // coarser (never refused, never larger): the budget bounds memory and time.
  let density = requested;
  let left = 0, top = 0, W = 0, H = 0;
  for (let i = 0; i < 64; i++) {
    left = Math.floor(b.left * density) / density;
    top = Math.floor(b.top * density) / density;
    W = Math.max(1, Math.ceil((b.right - left) * density));
    H = Math.max(1, Math.ceil((b.bottom - top) * density));
    if (W * H <= RASTER_MAX_PIXELS) break;
    density *= 0.85 * Math.sqrt(RASTER_MAX_PIXELS / (W * H));
  }
  if (W * H > RASTER_MAX_PIXELS) throw new RangeError("Part image too large");
  const palette: number[] = [0x00000000];
  const index = new Map<number, number>();
  /** Palette index for an opaque colour; past 255 entries, the nearest existing colour. */
  const indexOf = (argb: number): number => {
    let i = index.get(argb);
    if (i !== undefined) return i;
    if (palette.length < 256) {
      i = palette.length;
      palette.push(argb);
    } else i = nearest(palette, argb);
    index.set(argb, i);
    return i;
  };
  const colorOf: number[] = [];
  const geo: { cx: number; cy: number; hw: number; hh: number; c: number; s: number; tex?: RectTexture }[] = [];
  for (const r of rects) {
    colorOf.push(r.tex ? 0 : indexOf(r.color));
    const t = (r.rotationDeg * Math.PI) / 180;
    geo.push({ cx: r.cx, cy: r.cy, hw: r.w / 2, hh: r.h / 2, c: Math.cos(t), s: Math.sin(t), tex: r.tex });
  }
  const pixels = new Uint8Array(W * H);
  for (let j = 0; j < H; j++) {
    const py = top + (j + 0.5) / density;
    for (let i = 0; i < W; i++) {
      const px = left + (i + 0.5) / density;
      for (let k = geo.length - 1; k >= 0; k--) {
        const g = geo[k];
        const dx = px - g.cx;
        const dy = py - g.cy;
        // inverse of a clockwise rotation in a y-down space
        const lx = dx * g.c + dy * g.s;
        const ly = -dx * g.s + dy * g.c;
        if (lx >= -g.hw && lx <= g.hw && ly >= -g.hh && ly <= g.hh) {
          const t = g.tex;
          if (!t) {
            pixels[j * W + i] = colorOf[k];
            break;
          }
          // Nearest texel. u runs along the part's forward axis, v down the image.
          let u = (lx + g.hw) / (2 * g.hw);
          if (t.flipX) u = 1 - u;
          const v = (ly + g.hh) / (2 * g.hh);
          const tw = t.ref.width, th = t.ref.height;
          const texel = t.ref.argb[Math.min(th - 1, Math.floor(v * th)) * tw + Math.min(tw - 1, Math.floor(u * tw))];
          if (texel >>> 24 < 128) continue; // transparent texel: whatever lies below shows through
          const opaque = (0xff000000 | (texel & 0xffffff)) >>> 0;
          pixels[j * W + i] = indexOf(t.shade !== undefined && t.shade !== 1 ? shade(opaque, t.shade) : opaque);
          break;
        }
      }
    }
  }
  return { image: { width: W, height: H, pixels, palette }, left, top, w: W / density, h: H / density, density };
}

function nearest(palette: readonly number[], argb: number): number {
  let best = 1, bestD = Infinity;
  for (let i = 1; i < palette.length; i++) {
    const p = palette[i];
    const dr = ((p >>> 16) & 255) - ((argb >>> 16) & 255), dg = ((p >>> 8) & 255) - ((argb >>> 8) & 255), db = (p & 255) - (argb & 255);
    const d = dr * dr + dg * dg + db * db;
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
}

/**
 * Bounded LRU of part encodings. The key is the part's geometry relative to
 * its own bounds (so the same pose at another screen position hits) plus
 * colours and density.
 */
/** Upper bound on the characters of all cached data URIs (≈ bytes held by the cache). */
export const RASTER_CACHE_MAX_CHARS = 2 * 1024 * 1024;

export class PartRasterCache {
  private readonly entries = new Map<string, { uri: string; dx: number; dy: number; w: number; h: number }>();
  /** Encodings performed (cache misses). */
  encodes = 0;
  /** Characters held in cached URIs. */
  chars = 0;

  constructor(readonly capacity = 96, readonly density = RASTER_DENSITY, readonly maxChars = RASTER_CACHE_MAX_CHARS) {
    if (!Number.isInteger(capacity) || capacity < 1 || capacity > 1024) throw new RangeError("capacity must be an integer in [1, 1024]");
    if (!(maxChars >= 1)) throw new RangeError("maxChars must be positive");
  }

  get size(): number {
    return this.entries.size;
  }

  get(part: string, rects: readonly ArtRect[]): RasterPart {
    // Geometry relative to the first rect's centre, rounded to 1/100 pt.
    const ox = rects[0].cx;
    const oy = rects[0].cy;
    const q = (v: number) => Math.round(v * 100);
    let key = `${part}|${this.density}`;
    for (const r of rects) {
      key += `|${q(r.cx - ox)},${q(r.cy - oy)},${q(r.w)},${q(r.h)},${q(r.rotationDeg)},${r.color}`;
      if (r.tex) key += `,t:${r.tex.ref.id}:${r.tex.flipX ? 1 : 0}:${q(r.tex.shade ?? 1)}`;
    }
    let e = this.entries.get(key);
    if (e) {
      this.entries.delete(key); // refresh recency
    } else {
      const r = rasterizePart(rects, this.density);
      e = { uri: pngDataUri(r.image), dx: r.left - ox, dy: r.top - oy, w: r.w, h: r.h };
      this.encodes++;
      // Evict least recently used entries by count and by size; the new entry is always kept.
      while (this.entries.size > 0 && (this.entries.size >= this.capacity || this.chars + e.uri.length > this.maxChars)) {
        const oldest = this.entries.keys().next().value as string;
        this.chars -= this.entries.get(oldest)!.uri.length;
        this.entries.delete(oldest);
      }
      this.chars += e.uri.length;
    }
    this.entries.set(key, e);
    return { part, left: ox + e.dx, top: oy + e.dy, w: e.w, h: e.h, uri: e.uri };
  }

  clear(): void {
    this.entries.clear();
    this.chars = 0;
  }
}
