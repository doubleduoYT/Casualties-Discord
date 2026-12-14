/**
 * Static pet per-frame images (low-end optimisation). Pure / fake host only;
 * whether the host's decoded bitmap actually shrinks is NOT measured here.
 */
import { inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { layoutStaticPose } from "../../src/client/render/staticPose";
import { SpriteLibrary } from "../../src/client/sprites/library";
import { PALETTE_IDS } from "../../src/client/sprites/palettes";

function decode(uri: string) {
  const buf = Buffer.from(uri.slice(uri.indexOf(",") + 1), "base64");
  let off = 8;
  const chunks: Record<string, Buffer[]> = {};
  while (off < buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString("latin1", off + 4, off + 8);
    (chunks[type] ??= []).push(buf.subarray(off + 8, off + 8 + len));
    off += 12 + len;
  }
  const width = chunks.IHDR[0].readUInt32BE(0);
  const height = chunks.IHDR[0].readUInt32BE(4);
  expect(chunks.IHDR[0][8]).toBe(8); // 8-bit indexed, as encodeIndexedPng writes
  const raw = inflateSync(Buffer.concat(chunks.IDAT));
  const pixels = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) pixels.set(raw.subarray(y * (width + 1) + 1, (y + 1) * (width + 1)), y * width);
  return { width, height, pixels, plte: chunks.PLTE[0], trns: chunks.tRNS?.[0] };
}

describe("per-frame static images", () => {
  it("each frame image has exactly the pixels, palette and transparency of its atlas cell (body and face, every palette)", () => {
    const lib = new SpriteLibrary(3, 3, 256);
    for (const palette of PALETTE_IDS) {
    const set = lib.get({ palette });
    for (const kind of ["body", "face"] as const) {
      const atlas = set[kind];
      const a = decode(atlas.uri);
      expect(a.trns, `${palette} ${kind} atlas tRNS`).toBeDefined();
      // index 0 must be fully transparent, or the clip box would paint a background
      expect(a.trns![0]).toBe(0);
      for (let i = 0; i < atlas.frameCount; i++) {
        const f = decode(lib.frameUri({ palette }, kind, i));
        expect([f.width, f.height]).toEqual([atlas.frameWidth, atlas.frameHeight]);
        expect(f.plte.equals(a.plte)).toBe(true);
        expect(f.trns, `${palette} ${kind} ${i} tRNS`).toBeDefined();
        expect(f.trns!.equals(a.trns!), `${palette} ${kind} ${i} tRNS`).toBe(true);
        const ox = (i % atlas.cols) * atlas.frameWidth;
        const oy = Math.floor(i / atlas.cols) * atlas.frameHeight;
        for (let y = 0; y < f.height; y++) {
          const row = a.pixels.subarray((oy + y) * a.width + ox, (oy + y) * a.width + ox + f.width);
          expect(Buffer.from(f.pixels.subarray(y * f.width, (y + 1) * f.width)).equals(Buffer.from(row)), `${palette} ${kind} ${i} row ${y}`).toBe(true);
        }
      }
    }
    }
  });

  it("caches frames per palette and clamps the index; rejects non-finite indices", () => {
    const lib = new SpriteLibrary();
    const a = lib.frameUri({ palette: "slate" }, "body", 3);
    expect(lib.frameUri({ palette: "slate" }, "body", 3)).toBe(a);
    expect(lib.frameEncodeCount).toBe(1);
    expect(lib.frameUri({ palette: "sand" }, "body", 3)).not.toBe(a);
    expect(lib.frameEncodeCount).toBe(2);
    expect(lib.frameUri({ palette: "slate" }, "body", 9999)).toBe(lib.frameUri({ palette: "slate" }, "body", 45));
    for (const bad of [NaN, Infinity, -Infinity]) expect(() => lib.frameUri({ palette: "slate" }, "body", bad)).toThrow(RangeError);
  });

  it("bounded capacity contract: an integer in [1, 256]; anything else throws at construction", () => {
    for (const bad of [-1, 0, 0.5, 257, NaN, Infinity, -Infinity]) expect(() => new SpriteLibrary(3, 3, bad), String(bad)).toThrow(RangeError);
    for (const ok of [1, 16, 256]) expect(new SpriteLibrary(3, 3, ok).maxFrames).toBe(ok);
    expect(new SpriteLibrary().maxFrames).toBe(16);
  });

  it("capacity is immutable at runtime: assignment throws and the bound still holds", () => {
    const lib = new SpriteLibrary(3, 3, 2);
    expect(() => {
      (lib as unknown as { maxFrames: number }).maxFrames = -1;
    }).toThrow(TypeError);
    expect(() => {
      (lib as unknown as { maxFrames: number }).maxFrames = Infinity;
    }).toThrow(TypeError);
    expect(lib.maxFrames).toBe(2);
    for (let i = 0; i < 10; i++) lib.frameUri({ palette: "slate" }, "face", i);
    expect(lib.frameCacheSize).toBe(2);
  });

  it("never exceeds capacity on misses or hits, and evicts least recently used (hits refresh recency)", () => {
    const lib = new SpriteLibrary(3, 3, 4);
    const uri = (i: number) => lib.frameUri({ palette: "slate" }, "face", i);
    for (let i = 0; i < 4; i++) uri(i); // fill: 0 1 2 3
    expect(lib.frameCacheSize).toBe(4);
    uri(0); // hit: 0 becomes most recent (order 1 2 3 0)
    expect(lib.frameEncodeCount).toBe(4);
    expect(lib.frameCacheSize).toBe(4);
    uri(4); // miss: evicts 1, the least recently used
    expect(lib.frameCacheSize).toBe(4);
    const before = lib.frameEncodeCount;
    uri(0); // still cached thanks to the earlier hit
    expect(lib.frameEncodeCount).toBe(before);
    uri(1); // was evicted: re-encoded
    expect(lib.frameEncodeCount).toBe(before + 1);
    for (let k = 0; k < 200; k++) {
      uri(k % 12);
      if (k % 3 === 0) uri(0); // interleaved hits
      expect(lib.frameCacheSize).toBeLessThanOrEqual(4);
    }
    const one = new SpriteLibrary(3, 3, 1);
    one.frameUri({ palette: "slate" }, "body", 1);
    one.frameUri({ palette: "slate" }, "body", 1);
    one.frameUri({ palette: "slate" }, "body", 2);
    expect(one.frameCacheSize).toBe(1);
    expect(one.frameEncodeCount).toBe(2);
  });

  it("keeps the on-screen geometry identical and shrinks each image to its clip box", () => {
    const lib = new SpriteLibrary();
    const set = lib.get({ palette: "slate" });
    const frames = { body: (i: number) => lib.frameUri({ palette: "slate" }, "body", i), face: (i: number) => lib.frameUri({ palette: "slate" }, "face", i) };
    for (const pose of [{ clip: "idle", frame: 0, face: "normal", opacity: 1 }, { clip: "sleep", frame: 0, face: "sleep", opacity: 1 }]) {
      for (const size of [40, 72, 128]) {
        const atlas = layoutStaticPose(set, pose, size);
        const single = layoutStaticPose(set, pose, size, frames);
        for (const k of ["body", "face"] as const) {
          expect([single[k].x, single[k].y, single[k].w, single[k].h]).toEqual([atlas[k].x, atlas[k].y, atlas[k].w, atlas[k].h]);
          expect([single[k].atlasW, single[k].atlasH, single[k].offX, single[k].offY]).toEqual([single[k].w, single[k].h, 0, 0]);
          // Image area the host lays out: whole atlas vs one cell.
          expect((atlas[k].atlasW * atlas[k].atlasH) / (single[k].atlasW * single[k].atlasH)).toBeGreaterThanOrEqual(8);
        }
      }
    }
  });
});
