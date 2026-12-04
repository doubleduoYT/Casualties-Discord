import { describe, expect, it } from "vitest";
import { inflateRawSync, inflateSync } from "node:zlib";
import { base64, deflateRaw, encodeIndexedPng, zlibCompress } from "../../src/client/sprites/png";

function lcg(seed: number) {
  return () => (seed = (seed * 1103515245 + 12345) >>> 0) / 2 ** 32;
}

function decodePng(bytes: Uint8Array) {
  const buf = Buffer.from(bytes);
  expect([...buf.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  let off = 8;
  const chunks: Record<string, Buffer[]> = {};
  while (off < buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString("latin1", off + 4, off + 8);
    (chunks[type] ??= []).push(buf.subarray(off + 8, off + 8 + len));
    off += 12 + len;
  }
  const ihdr = chunks.IHDR[0];
  const width = ihdr.readUInt32BE(0);
  const height = ihdr.readUInt32BE(4);
  const raw = inflateSync(Buffer.concat(chunks.IDAT));
  const pixels = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    expect(raw[y * (width + 1)]).toBe(0);
    pixels.set(raw.subarray(y * (width + 1) + 1, (y + 1) * (width + 1)), y * width);
  }
  return { width, height, depth: ihdr[8], colorType: ihdr[9], pixels, plte: chunks.PLTE[0], trns: chunks.tRNS[0], chunks };
}

describe("deflate", () => {
  it("round-trips random and repetitive data through Node's inflate", () => {
    const rnd = lcg(7);
    const cases = [
      new Uint8Array(0),
      new Uint8Array([1]),
      Uint8Array.from({ length: 5000 }, () => Math.floor(rnd() * 256)),
      Uint8Array.from({ length: 70000 }, (_, i) => (i % 37 < 30 ? 3 : i & 7)),
      new Uint8Array(100000).fill(9),
    ];
    for (const data of cases) {
      expect(new Uint8Array(inflateRawSync(deflateRaw(data)))).toEqual(data);
      expect(new Uint8Array(inflateSync(zlibCompress(data)))).toEqual(data);
    }
  });

  it("compresses repetitive pixel rows well", () => {
    const data = new Uint8Array(200000).fill(0);
    expect(zlibCompress(data).length).toBeLessThan(2000);
  });
});

describe("indexed PNG", () => {
  it("encodes header, palette, transparency and pixels", () => {
    const pixels = Uint8Array.from({ length: 13 * 7 }, (_, i) => i % 3);
    const png = encodeIndexedPng({ width: 13, height: 7, pixels, palette: [0x00000000, 0xff112233, 0x80445566] });
    const d = decodePng(png);
    expect(d.width).toBe(13);
    expect(d.height).toBe(7);
    expect(d.depth).toBe(8);
    expect(d.colorType).toBe(3);
    expect([...d.plte]).toEqual([0, 0, 0, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66]);
    expect([...d.trns]).toEqual([0, 255, 0x80]);
    expect(d.pixels).toEqual(pixels);
    expect(d.chunks.IEND).toBeDefined();
  });

  it("rejects bad input", () => {
    expect(() => encodeIndexedPng({ width: 2, height: 2, pixels: new Uint8Array(3), palette: [0] })).toThrow();
    expect(() => encodeIndexedPng({ width: 1, height: 1, pixels: new Uint8Array(1), palette: [] })).toThrow();
  });
});

describe("base64", () => {
  it("matches Node's encoder for all padding cases", () => {
    for (let n = 0; n < 40; n++) {
      const b = Uint8Array.from({ length: n * 211 }, (_, i) => (i * 31 + n) & 0xff);
      expect(base64(b)).toBe(Buffer.from(b).toString("base64"));
    }
  });
});
