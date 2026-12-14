/**
 * Software rotation for articulated parts (pure). Mock/pure only; whether the
 * host draws these images crisply and in place is a device check.
 */
import { inflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { ArticulatedPoseLibrary, ARTICULATED_POSE_NAMES, FACE_ART, FACE_NAMES } from "../../src/client/render/articulatedPoses";
import { articulatedFrame, unionBounds, type ArtRect } from "../../src/client/render/limbArt";
import { presentPose } from "../../src/client/render/limbPresentation";
import { PartRasterCache, rasterizePart, RASTER_MAX_PIXELS } from "../../src/client/render/partRaster";
import { articulatedTree } from "../../src/phoenix/articulatedTree";

const rect = (over: Partial<ArtRect> = {}): ArtRect => ({ key: "p", part: "p", cx: 50, cy: 50, w: 20, h: 10, rotationDeg: 0, color: 0xffd9a066, ...over });
const filled = (px: Uint8Array) => px.reduce((n, v) => n + (v ? 1 : 0), 0);

function decodePng(uri: string) {
  const buf = Buffer.from(uri.slice(uri.indexOf(",") + 1), "base64");
  let off = 8;
  const chunks: Record<string, Buffer[]> = {};
  while (off < buf.length) {
    const len = buf.readUInt32BE(off);
    (chunks[buf.toString("latin1", off + 4, off + 8)] ??= []).push(buf.subarray(off + 8, off + 8 + len));
    off += 12 + len;
  }
  const w = chunks.IHDR[0].readUInt32BE(0), h = chunks.IHDR[0].readUInt32BE(4);
  const raw = inflateSync(Buffer.concat(chunks.IDAT));
  const px = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) px.set(raw.subarray(y * (w + 1) + 1, (y + 1) * (w + 1)), y * w);
  return { w, h, px, trns: chunks.tRNS?.[0] };
}

describe("rasterizePart", () => {
  it("an unrotated rect fills its whole image; index 0 is transparent", () => {
    const r = rasterizePart([rect()], 2);
    expect([r.image.width, r.image.height]).toEqual([40, 20]);
    expect(filled(r.image.pixels)).toBe(800);
    expect(r.image.palette[0]).toBe(0);
    expect([r.left, r.top, r.w, r.h]).toEqual([40, 45, 20, 10]);
  });

  it("90° swaps the bounds; 45° and 30° keep the area and leave the corners transparent", () => {
    const q = rasterizePart([rect({ rotationDeg: 90 })], 2);
    expect([q.image.width, q.image.height]).toEqual([20, 40]);
    for (const deg of [30, 45, -60]) {
      const r = rasterizePart([rect({ rotationDeg: deg })], 4);
      const area = 20 * 10 * 16;
      expect(Math.abs(filled(r.image.pixels) - area) / area).toBeLessThan(0.05);
      const { width: W, height: H, pixels } = r.image;
      expect([pixels[0], pixels[W - 1], pixels[(H - 1) * W], pixels[H * W - 1]]).toEqual([0, 0, 0, 0]);
      expect(pixels[Math.floor(H / 2) * W + Math.floor(W / 2)]).not.toBe(0);
    }
  });

  it("clockwise in a y-down space, matching ArtRect and CSS rotate()", () => {
    // A 20×2 bar rotated +30° clockwise: its right end goes DOWN (+y), its left end UP.
    const r = rasterizePart([rect({ w: 20, h: 2, rotationDeg: 30 })], 4);
    const { width: W, height: H, pixels } = r.image;
    const at = (x: number, y: number) => pixels[Math.floor((y - r.top) * 4) * W + Math.floor((x - r.left) * 4)];
    const t = Math.PI / 6;
    expect(at(50 + 9 * Math.cos(t), 50 + 9 * Math.sin(t))).not.toBe(0); // lower right
    expect(at(50 - 9 * Math.cos(t), 50 - 9 * Math.sin(t))).not.toBe(0); // upper left
    expect(at(50 + 9 * Math.cos(t), 50 - 9 * Math.sin(t))).toBe(0); // upper right is empty
    expect(H).toBeLessThan(W);
  });

  it("later rects (details) paint over the base, like tree order", () => {
    const r = rasterizePart([rect(), rect({ key: "p.eye", w: 4, h: 4, color: 0xff3b2a1e })], 2);
    const { width: W, pixels, palette } = r.image;
    expect(palette[pixels[10 * W + 20]]).toBe(0xff3b2a1e);
    expect(palette[pixels[2 * W + 2]]).toBe(0xffd9a066);
  });

  it("rejects empty input, bad density and non-finite geometry; draws oversized parts coarser, never past the pixel budget", () => {
    expect(() => rasterizePart([])).toThrow(RangeError);
    expect(() => rasterizePart([rect()], 0)).toThrow(RangeError);
    expect(() => rasterizePart([rect()], NaN)).toThrow(RangeError);
    expect(() => rasterizePart([rect({ w: Infinity })], 2)).toThrow(RangeError);
    for (const side of [Math.ceil(Math.sqrt(RASTER_MAX_PIXELS)) + 2, 400, 3000, 100_000])
      for (const rotationDeg of [0, 37]) {
        const r = rasterizePart([rect({ w: side, h: side * 0.6, rotationDeg })], 2);
        expect(r.image.width * r.image.height).toBeLessThanOrEqual(RASTER_MAX_PIXELS);
        expect(r.density).toBeLessThan(2);
        expect(r.w).toBeGreaterThanOrEqual(side * 0.6 - 1); // still covers the part, at a lower density
      }
    expect(rasterizePart([rect()], 2).density).toBe(2); // ordinary parts keep the requested density
  });

  it("the cache is bounded by size as well as count, and always keeps the newest entry", () => {
    const c = new PartRasterCache(1024, 2, 4000);
    for (let i = 0; i < 200; i++) c.get("p", [rect({ w: 10 + i, h: 8, color: 0xff000000 + i })]);
    expect(c.chars).toBeLessThanOrEqual(4000);
    expect(c.size).toBeGreaterThan(0);
    expect(c.size).toBeLessThan(200);
    const tiny = new PartRasterCache(8, 2, 1); // smaller than any entry: still serves, holds one
    tiny.get("p", [rect()]);
    tiny.get("q", [rect({ w: 3 })]);
    expect(tiny.size).toBe(1);
    tiny.clear();
    expect([tiny.size, tiny.chars]).toEqual([0, 0]);
  });
});

describe("PartRasterCache", () => {
  it("re-uses an encoding for the same part geometry at another position; LRU bounded", () => {
    const c = new PartRasterCache(3, 2);
    const a = c.get("p", [rect({ rotationDeg: 20 })]);
    const b = c.get("p", [rect({ rotationDeg: 20, cx: 150, cy: 90 })]);
    expect(b.uri).toBe(a.uri);
    expect(b.left - a.left).toBeCloseTo(100, 6);
    expect(c.encodes).toBe(1);
    for (let i = 0; i < 10; i++) c.get("p", [rect({ rotationDeg: 21 + i })]);
    expect(c.size).toBe(3);
    expect(() => new PartRasterCache(0)).toThrow(RangeError);
    expect(() => new PartRasterCache(Infinity)).toThrow(RangeError);
  });

  it("every pose × face × facing: one image per rotated part, covering its rects; PNG decodes with transparency", () => {
    const lib = new ArticulatedPoseLibrary();
    const cache = new PartRasterCache(1024);
    const size = 72, px = size * 0.88;
    let images = 0;
    for (const p of ARTICULATED_POSE_NAMES)
      for (const f of FACE_NAMES)
        for (const facing of ["right", "left"] as const) {
          const items = presentPose(lib.model.rig, lib.get(p, f), { facing, pxPerUnit: px, originX: size / 2, originY: size });
          const frame = articulatedFrame(items, { facing, pxPerUnit: px, floorY: size, ground: "align" }, FACE_ART[f]);
          const tree = articulatedTree(frame, { idPrefix: "t.", rotation: "raster", raster: cache });
          const kids = tree.children!;
          expect(kids.every((k) => k.props.rotation === undefined)).toBe(true);
          const rotatedParts = new Set(frame.rects.filter((r) => Math.abs(r.rotationDeg) > 1e-3).map((r) => r.part));
          const imgs = kids.filter((k) => k.kind === "image");
          expect(imgs).toHaveLength(rotatedParts.size);
          images += imgs.length;
          // each image's box contains its part's rotated union
          for (const part of rotatedParts) {
            const u = unionBounds(frame.rects.filter((r) => r.part === part));
            const ok = imgs.some((k) => {
              const l = Number(k.props.translateX) + frame.bounds.left, t = Number(k.props.translateY) + frame.bounds.top;
              return l <= u.left + 0.51 && t <= u.top + 0.51 && l + Number(k.props.width) >= u.right - 0.51 && t + Number(k.props.height) >= u.bottom - 0.51;
            });
            expect(ok, `${p}/${f}/${facing}/${part}`).toBe(true);
          }
        }
    expect(images).toBeGreaterThan(500);
    const sample = decodePng(cache.get("head", [rect({ part: "head", rotationDeg: 33 })]).uri);
    expect(sample.trns?.[0]).toBe(0);
    expect(filled(sample.px)).toBeGreaterThan(0);
  });
});
