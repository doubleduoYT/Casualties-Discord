/**
 * Minimal indexed-colour PNG encoder for QuickJS (no zlib, no canvas, no btoa).
 *
 * - Colour type 3 (palette), 8-bit, with a tRNS chunk for per-entry alpha.
 * - zlib stream with one fixed-Huffman deflate block and a small LZ77 matcher.
 *   Pixel art is highly repetitive, so this typically compresses 10-40x.
 * - Output is verified against Node's zlib/PNG decoding in tests/client.
 */

/** Palette entry as 0xAARRGGBB. */
export type Argb = number;

export interface IndexedImage {
  width: number;
  height: number;
  /** One palette index per pixel, row-major. */
  pixels: Uint8Array;
  palette: readonly Argb[];
}

// ---------------------------------------------------------------- checksums

let crcTable: Uint32Array | null = null;
function crc32(bytes: Uint8Array, start = 0, end = bytes.length): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (let i = start; i < end; i++) c = crcTable[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function adler32(bytes: Uint8Array): number {
  let a = 1;
  let b = 0;
  for (let i = 0; i < bytes.length; ) {
    const end = Math.min(i + 3800, bytes.length);
    for (; i < end; i++) {
      a += bytes[i];
      b += a;
    }
    a %= 65521;
    b %= 65521;
  }
  return ((b << 16) | a) >>> 0;
}

// ---------------------------------------------------------------- bit writer

class ByteSink {
  buf = new Uint8Array(1024);
  len = 0;
  push(b: number) {
    if (this.len === this.buf.length) {
      const n = new Uint8Array(this.buf.length * 2);
      n.set(this.buf);
      this.buf = n;
    }
    this.buf[this.len++] = b & 0xff;
  }
  bytes() {
    return this.buf.subarray(0, this.len);
  }
}

class BitWriter {
  private acc = 0;
  private n = 0;
  constructor(readonly out: ByteSink) {}
  /** Writes `count` bits of `value`, least significant first (deflate order). */
  bits(value: number, count: number) {
    for (let i = 0; i < count; i++) {
      this.acc |= ((value >>> i) & 1) << this.n;
      if (++this.n === 8) {
        this.out.push(this.acc);
        this.acc = 0;
        this.n = 0;
      }
    }
  }
  /** Writes a Huffman code, most significant bit first. */
  code(code: number, length: number) {
    for (let i = length - 1; i >= 0; i--) this.bits((code >>> i) & 1, 1);
  }
  flush() {
    if (this.n > 0) this.out.push(this.acc);
    this.acc = 0;
    this.n = 0;
  }
}

// ---------------------------------------------------------------- deflate

const LEN_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LEN_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];

function writeLitLen(w: BitWriter, sym: number) {
  if (sym <= 143) w.code(0x30 + sym, 8);
  else if (sym <= 255) w.code(0x190 + (sym - 144), 9);
  else if (sym <= 279) w.code(sym - 256, 7);
  else w.code(0xc0 + (sym - 280), 8);
}

function writeMatch(w: BitWriter, length: number, distance: number) {
  let li = LEN_BASE.length - 1;
  while (LEN_BASE[li] > length) li--;
  writeLitLen(w, 257 + li);
  if (LEN_EXTRA[li]) w.bits(length - LEN_BASE[li], LEN_EXTRA[li]);
  let di = DIST_BASE.length - 1;
  while (DIST_BASE[di] > distance) di--;
  w.code(di, 5);
  if (DIST_EXTRA[di]) w.bits(distance - DIST_BASE[di], DIST_EXTRA[di]);
}

/** Raw deflate (RFC 1951), one fixed-Huffman block. */
export function deflateRaw(data: Uint8Array): Uint8Array {
  const sink = new ByteSink();
  const w = new BitWriter(sink);
  w.bits(1, 1); // BFINAL
  w.bits(1, 2); // BTYPE = 01, fixed Huffman
  const WINDOW = 32768;
  const MAX_CHAIN = 48;
  const head = new Int32Array(1 << 15).fill(-1);
  const prev = new Int32Array(data.length).fill(-1);
  const hash = (i: number) => ((data[i] << 10) ^ (data[i + 1] << 5) ^ data[i + 2]) & 0x7fff;
  let i = 0;
  const insert = (p: number) => {
    if (p + 2 >= data.length) return;
    const h = hash(p);
    prev[p] = head[h];
    head[h] = p;
  };
  while (i < data.length) {
    let bestLen = 0;
    let bestDist = 0;
    if (i + 2 < data.length) {
      let cand = head[hash(i)];
      let chain = 0;
      const maxLen = Math.min(258, data.length - i);
      while (cand >= 0 && i - cand <= WINDOW && chain++ < MAX_CHAIN) {
        let l = 0;
        while (l < maxLen && data[cand + l] === data[i + l]) l++;
        if (l > bestLen) {
          bestLen = l;
          bestDist = i - cand;
          if (l === maxLen) break;
        }
        cand = prev[cand];
      }
    }
    if (bestLen >= 3) {
      writeMatch(w, bestLen, bestDist);
      for (let k = 0; k < bestLen; k++) insert(i + k);
      i += bestLen;
    } else {
      writeLitLen(w, data[i]);
      insert(i);
      i++;
    }
  }
  writeLitLen(w, 256);
  w.flush();
  return sink.bytes().slice();
}

/** zlib stream (RFC 1950) around `deflateRaw`. */
export function zlibCompress(data: Uint8Array): Uint8Array {
  const raw = deflateRaw(data);
  const out = new Uint8Array(raw.length + 6);
  out[0] = 0x78;
  out[1] = 0x01;
  out.set(raw, 2);
  const a = adler32(data);
  out[out.length - 4] = a >>> 24;
  out[out.length - 3] = (a >>> 16) & 0xff;
  out[out.length - 2] = (a >>> 8) & 0xff;
  out[out.length - 1] = a & 0xff;
  return out;
}

// ---------------------------------------------------------------- PNG

function chunk(sink: ByteSink, type: string, data: Uint8Array) {
  const u32 = (v: number) => {
    sink.push(v >>> 24);
    sink.push(v >>> 16);
    sink.push(v >>> 8);
    sink.push(v);
  };
  u32(data.length);
  const start = sink.len;
  for (let i = 0; i < 4; i++) sink.push(type.charCodeAt(i));
  for (let i = 0; i < data.length; i++) sink.push(data[i]);
  u32(crc32(sink.buf, start, sink.len));
}

export function encodeIndexedPng(img: IndexedImage): Uint8Array {
  const { width, height, pixels, palette } = img;
  if (palette.length === 0 || palette.length > 256) throw new RangeError("palette must have 1..256 entries");
  if (pixels.length !== width * height) throw new RangeError("pixel count does not match size");
  const sink = new ByteSink();
  [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].forEach((b) => sink.push(b));

  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, width);
  dv.setUint32(4, height);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 3; // colour type: palette
  chunk(sink, "IHDR", ihdr);

  const plte = new Uint8Array(palette.length * 3);
  const trns = new Uint8Array(palette.length);
  palette.forEach((c, i) => {
    plte[i * 3] = (c >>> 16) & 0xff;
    plte[i * 3 + 1] = (c >>> 8) & 0xff;
    plte[i * 3 + 2] = c & 0xff;
    trns[i] = (c >>> 24) & 0xff;
  });
  chunk(sink, "PLTE", plte);
  chunk(sink, "tRNS", trns);

  const raw = new Uint8Array((width + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width + 1)] = 0; // filter: none
    raw.set(pixels.subarray(y * width, (y + 1) * width), y * (width + 1) + 1);
  }
  chunk(sink, "IDAT", zlibCompress(raw));
  chunk(sink, "IEND", new Uint8Array(0));
  return sink.bytes().slice();
}

// ---------------------------------------------------------------- base64

const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

export function base64(bytes: Uint8Array): string {
  const parts: string[] = [];
  let line = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i];
    const b = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const c = i + 2 < bytes.length ? bytes[i + 2] : 0;
    const n = (a << 16) | (b << 8) | c;
    line +=
      B64[(n >>> 18) & 63] +
      B64[(n >>> 12) & 63] +
      (i + 1 < bytes.length ? B64[(n >>> 6) & 63] : "=") +
      (i + 2 < bytes.length ? B64[n & 63] : "=");
    if (line.length >= 4096) {
      parts.push(line);
      line = "";
    }
  }
  parts.push(line);
  return parts.join("");
}

export function pngDataUri(img: IndexedImage): string {
  return "data:image/png;base64," + base64(encodeIndexedPng(img));
}
