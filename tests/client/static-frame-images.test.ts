/**
 * Static pet per-frame images (low-end optimisation). Pure / fake host only;
 * whether the host's decoded bitmap actually shrinks is NOT measured here.
 */
import { inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { layoutStaticPose } from "../../src/client/render/staticPose";
import { SpriteLibrary } from "../../src/client/sprites/library";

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
  it("each frame image has exactly the pixels and palette of its atlas cell (body and face)", () => {
    const lib = new SpriteLibrary();
    const set = lib.get({ palette: "slate" });
    for (const kind of ["body", "face"] as const) {
      const atlas = set[kind];
      const a = decode(atlas.uri);
      for (let i = 0; i < atlas.frameCount; i++) {
        const f = decode(lib.frameUri({ palette: "slate" }, kind, i, 64));
        expect([f.width, f.height]).toEqual([atlas.frameWidth, atlas.frameHeight]);
        expect(f.plte.equals(a.plte)).toBe(true);
        const ox = (i % atlas.cols) * atlas.frameWidth;
        const oy = Math.floor(i / atlas.cols) * atlas.frameHeight;
        for (let y = 0; y < f.height; y++) {
          const row = a.pixels.subarray((oy + y) * a.width + ox, (oy + y) * a.width + ox + f.width);
          expect(Buffer.from(f.pixels.subarray(y * f.width, (y + 1) * f.width)).equals(Buffer.from(row)), `${kind} ${i} row ${y}`).toBe(true);
        }
      }
    }
  });

  it("caches frames per palette with a bounded LRU and clamps the index", () => {
    const lib = new SpriteLibrary();
    const a = lib.frameUri({ palette: "slate" }, "body", 3);
    expect(lib.frameUri({ palette: "slate" }, "body", 3)).toBe(a);
    expect(lib.frameEncodeCount).toBe(1);
    expect(lib.frameUri({ palette: "sand" }, "body", 3)).not.toBe(a);
    expect(lib.frameEncodeCount).toBe(2);
    for (let i = 0; i < 20; i++) lib.frameUri({ palette: "slate" }, "face", i % 12, 4);
    lib.frameUri({ palette: "slate" }, "body", 3, 4);
    expect(lib.frameEncodeCount).toBeGreaterThan(14); // evicted, re-encoded
    expect(lib.frameUri({ palette: "slate" }, "body", 9999)).toBe(lib.frameUri({ palette: "slate" }, "body", 45));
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
