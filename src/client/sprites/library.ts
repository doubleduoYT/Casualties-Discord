import type { Appearance } from "./palettes";
import { packGrid } from "./canvas";
import { paletteFor, paletteKey } from "./palettes";
import {
  BODY_SIZE,
  buildBodyFrames,
  buildEffectFrames,
  buildFaceFrames,
  FACE_NAMES,
  FX_NAMES,
  type ClipDef,
} from "./placeholderArt";
import { pngDataUri } from "./png";

export interface Atlas {
  /** Unique per image content; renderers key node reuse on it. */
  key: string;
  uri: string;
  width: number;
  height: number;
  frameWidth: number;
  frameHeight: number;
  cols: number;
  frameCount: number;
}

export interface SpriteSet {
  scale: number;
  body: Atlas;
  face: Atlas;
  fx: Atlas;
  clips: Readonly<Record<string, ClipDef>>;
  /** Face top-left relative to body frame top-left, in output pixels. */
  faceAnchor: readonly { x: number; y: number }[];
  faceIndex(name: string): number;
  fxIndex(name: string): number;
}

interface Packed {
  width: number;
  height: number;
  pixels: Uint8Array;
  frameWidth: number;
  frameHeight: number;
  cols: number;
  count: number;
}

/** Draws geometry once, encodes per palette, keeps a small LRU of encodings. */
export class SpriteLibrary {
  private geometry: { body: Packed; face: Packed; fx: Packed; clips: Record<string, ClipDef>; anchors: { x: number; y: number }[] } | null = null;
  private cache = new Map<string, SpriteSet>();
  private frames = new Map<string, string>();
  /** Frame-cache capacity: validated in the constructor, private, so it cannot change at runtime. */
  readonly #maxFrames: number;
  encodeCount = 0;
  /** Single-frame PNG encodings (see frameUri). */
  frameEncodeCount = 0;

  constructor(
    readonly scale = 3,
    readonly maxEntries = 3,
    maxFrames = 16,
  ) {
    // Bounded-capacity contract (Codex review of 6e4d2de): an integer in
    // [1, 256]. Anything else (negative, 0, NaN, Infinity, fractions) throws
    // here, so eviction can never loop forever or become unbounded.
    if (!Number.isInteger(maxFrames) || maxFrames < 1 || maxFrames > 256) throw new RangeError("maxFrames must be an integer in [1, 256]");
    this.#maxFrames = maxFrames;
  }

  /** Read-only at runtime too (getter only; assignment throws in strict code). */
  get maxFrames(): number {
    return this.#maxFrames;
  }

  private build() {
    if (this.geometry) return this.geometry;
    const body = buildBodyFrames();
    const faces = buildFaceFrames();
    const fx = buildEffectFrames();
    const pack = (frames: typeof faces, cols: number): Packed => {
      const g = packGrid(frames, cols, this.scale);
      return { ...g, count: frames.length };
    };
    this.geometry = {
      body: pack(body.frames, 8),
      face: pack(faces, 6),
      fx: pack(fx, 8),
      clips: body.clips,
      anchors: body.faceAnchor.map((a) => ({ x: a.x * this.scale, y: a.y * this.scale })),
    };
    return this.geometry;
  }

  get(appearance: Pick<Appearance, "palette" | "customColors">): SpriteSet {
    const pk = paletteKey(appearance);
    const hit = this.cache.get(pk);
    if (hit) {
      this.cache.delete(pk);
      this.cache.set(pk, hit);
      return hit;
    }
    const g = this.build();
    const palette = paletteFor(appearance);
    // The atlas PNG is encoded on first read of `uri`, not here: the static
    // pet (default mode) only needs geometry and single frames (frameUri),
    // and encoding three atlases costs ~0.4 s of QuickJS time at startup.
    const atlas = (name: string, p: Packed): Atlas => {
      let uri: string | null = null;
      const lib = this;
      return {
        key: `${name}@${pk}@${this.scale}`,
        get uri() {
          if (uri === null) {
            lib.encodeCount++;
            uri = pngDataUri({ width: p.width, height: p.height, pixels: p.pixels, palette });
          }
          return uri;
        },
        width: p.width,
        height: p.height,
        frameWidth: p.frameWidth,
        frameHeight: p.frameHeight,
        cols: p.cols,
        frameCount: p.count,
      };
    };
    const set: SpriteSet = {
      scale: this.scale,
      body: atlas("body", g.body),
      face: atlas("face", g.face),
      fx: atlas("fx", g.fx),
      clips: g.clips,
      faceAnchor: g.anchors,
      faceIndex: (n) => Math.max(0, FACE_NAMES.indexOf(n)),
      fxIndex: (n) => Math.max(0, FX_NAMES.indexOf(n)),
    };
    this.cache.set(pk, set);
    while (this.cache.size > this.maxEntries) {
      const oldest = this.cache.keys().next().value as string;
      this.cache.delete(oldest);
    }
    return set;
  }

  /**
   * PNG data URI of ONE frame of the body or face atlas (LRU-cached,
   * `maxFrames` entries). A static pet then mounts a frame-sized image
   * instead of the whole atlas clipped to one cell, so the host decodes and
   * holds a bitmap the size of what is shown (e.g. 72×72 instead of
   * 576×432 per body image). Same pixels, same palette. The cache holds at
   * most `maxFrames` entries (constructor), on hits and misses alike.
   */
  frameUri(appearance: Pick<Appearance, "palette" | "customColors">, kind: "body" | "face", index: number): string {
    const g = this.build();
    const p = g[kind];
    if (!Number.isFinite(index)) throw new RangeError("Invalid frame index");
    const i = Math.max(0, Math.min(p.count - 1, Math.floor(index)));
    const pk = paletteKey(appearance);
    const key = `${kind}:${i}@${pk}@${this.scale}`;
    const hit = this.frames.get(key);
    if (hit !== undefined) {
      this.frames.delete(key);
      this.frames.set(key, hit);
      return hit;
    }
    const fw = p.frameWidth;
    const fh = p.frameHeight;
    const ox = (i % p.cols) * fw;
    const oy = Math.floor(i / p.cols) * fh;
    const pixels = new Uint8Array(fw * fh);
    for (let y = 0; y < fh; y++) pixels.set(p.pixels.subarray((oy + y) * p.width + ox, (oy + y) * p.width + ox + fw), y * fw);
    this.frameEncodeCount++;
    const uri = pngDataUri({ width: fw, height: fh, pixels, palette: paletteFor(appearance) });
    this.frames.set(key, uri);
    while (this.frames.size > this.#maxFrames) this.frames.delete(this.frames.keys().next().value as string);
    return uri;
  }

  /** Current number of cached single-frame encodings (≤ maxFrames). */
  get frameCacheSize(): number {
    return this.frames.size;
  }

  clear() {
    this.cache.clear();
    this.frames.clear();
  }
}

export const NATIVE_BODY_SIZE = BODY_SIZE;
