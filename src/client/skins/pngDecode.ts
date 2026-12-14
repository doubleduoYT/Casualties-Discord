/**
 * Bounded PNG reader for skin textures (pure; no host or browser APIs).
 *
 * Supports what a skin texture needs and nothing more:
 *  - 8-bit depth, colour types 0 (grey), 2 (RGB), 3 (palette, with tRNS),
 *    4 (grey + alpha), 6 (RGBA);
 *  - non-interlaced only;
 *  - zlib/deflate per RFC 1950/1951 (stored, fixed and dynamic Huffman).
 *
 * Everything else is rejected with a SkinImageError. Limits are checked from
 * the header BEFORE any inflation, and the inflater refuses to produce more
 * bytes than the header implies, so a hostile file cannot make it allocate
 * or loop without bound.
 */

export class SkinImageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SkinImageError";
  }
}

export interface PngHeader {
  width: number;
  height: number;
  bitDepth: number;
  colorType: number;
  interlace: number;
  /** IHDR compression and filter methods; PNG defines only 0. */
  compression: number;
  filter: number;
}

export interface DecodedImage {
  width: number;
  height: number;
  /** ARGB per pixel, row-major (alpha in the top byte). */
  argb: Uint32Array;
}

const SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

export function isPng(bytes: Uint8Array): boolean {
  if (bytes.length < 8) return false;
  for (let i = 0; i < 8; i++) if (bytes[i] !== SIG[i]) return false;
  return true;
}

const u32 = (b: Uint8Array, o: number) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;

/** Reads only the signature and IHDR (cheap; used by manifest validation). */
export function readPngHeader(bytes: Uint8Array): PngHeader {
  if (!isPng(bytes)) throw new SkinImageError("not a PNG file");
  if (bytes.length < 33) throw new SkinImageError("truncated PNG");
  if (u32(bytes, 8) !== 13 || String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]) !== "IHDR") throw new SkinImageError("missing IHDR");
  return { width: u32(bytes, 16), height: u32(bytes, 20), bitDepth: bytes[24], colorType: bytes[25], compression: bytes[26], filter: bytes[27], interlace: bytes[28] };
}

const CHANNELS: Readonly<Record<number, number>> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

export function checkSupported(h: PngHeader, maxSide: number): void {
  if (h.width < 1 || h.height < 1) throw new SkinImageError("empty image");
  if (h.width > maxSide || h.height > maxSide) throw new SkinImageError(`image larger than ${maxSide}×${maxSide}`);
  if (h.bitDepth !== 8) throw new SkinImageError("only 8-bit PNG is supported");
  if (!(h.colorType in CHANNELS)) throw new SkinImageError("unsupported PNG colour type");
  if (h.interlace !== 0) throw new SkinImageError("interlaced PNG is not supported");
  if (h.compression !== 0 || h.filter !== 0) throw new SkinImageError("unknown PNG compression or filter method");
}

/** Full decode. `maxSide` bounds width and height. */
export function decodePng(bytes: Uint8Array, maxSide = 256): DecodedImage {
  const h = readPngHeader(bytes);
  checkSupported(h, maxSide);
  const ch = CHANNELS[h.colorType];
  let palette: Uint8Array | null = null;
  let trns: Uint8Array | null = null;
  const idat: Uint8Array[] = [];
  let off = 8;
  let ended = false;
  while (off + 8 <= bytes.length) {
    const len = u32(bytes, off);
    const type = String.fromCharCode(bytes[off + 4], bytes[off + 5], bytes[off + 6], bytes[off + 7]);
    const start = off + 8;
    if (len > bytes.length - start - 4) throw new SkinImageError("truncated chunk");
    const data = bytes.subarray(start, start + len);
    if (type === "PLTE") palette = data;
    else if (type === "tRNS") trns = data;
    else if (type === "IDAT") idat.push(data);
    else if (type === "IEND") {
      ended = true;
      break;
    }
    off = start + len + 4; // CRC is not verified: integrity is the pack's concern, bounds are ours
  }
  if (!ended) throw new SkinImageError("missing IEND");
  if (idat.length === 0) throw new SkinImageError("missing image data");
  if (h.colorType === 3 && (!palette || palette.length % 3 !== 0 || palette.length === 0)) throw new SkinImageError("missing palette");
  let total = 0;
  for (const c of idat) total += c.length;
  const z = new Uint8Array(total);
  total = 0;
  for (const c of idat) {
    z.set(c, total);
    total += c.length;
  }
  const stride = h.width * ch;
  const expected = (stride + 1) * h.height;
  const raw = zlibInflate(z, expected);
  if (raw.length !== expected) throw new SkinImageError("image data has the wrong size");
  const px = unfilter(raw, h.width, h.height, ch);
  const argb = new Uint32Array(h.width * h.height);
  for (let i = 0; i < argb.length; i++) {
    const o = i * ch;
    let r: number, g: number, b: number, a = 255;
    switch (h.colorType) {
      case 0:
        r = g = b = px[o];
        if (trns && trns.length >= 2 && ((trns[0] << 8) | trns[1]) === px[o]) a = 0;
        break;
      case 2:
        r = px[o];
        g = px[o + 1];
        b = px[o + 2];
        if (trns && trns.length >= 6 && ((trns[0] << 8) | trns[1]) === r && ((trns[2] << 8) | trns[3]) === g && ((trns[4] << 8) | trns[5]) === b) a = 0;
        break;
      case 3: {
        const k = px[o];
        if (k * 3 + 2 >= palette!.length) throw new SkinImageError("palette index out of range");
        r = palette![k * 3];
        g = palette![k * 3 + 1];
        b = palette![k * 3 + 2];
        if (trns && k < trns.length) a = trns[k];
        break;
      }
      case 4:
        r = g = b = px[o];
        a = px[o + 1];
        break;
      default:
        r = px[o];
        g = px[o + 1];
        b = px[o + 2];
        a = px[o + 3];
    }
    argb[i] = (a * 0x1000000 + ((r << 16) | (g << 8) | b)) >>> 0;
  }
  return { width: h.width, height: h.height, argb };
}

function unfilter(raw: Uint8Array, w: number, hgt: number, bpp: number): Uint8Array {
  const stride = w * bpp;
  const out = new Uint8Array(stride * hgt);
  for (let y = 0; y < hgt; y++) {
    const f = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    const dst = y * stride;
    const up = dst - stride;
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? out[dst + x - bpp] : 0;
      const b = y > 0 ? out[up + x] : 0;
      const c = x >= bpp && y > 0 ? out[up + x - bpp] : 0;
      let v = raw[src + x];
      switch (f) {
        case 0:
          break;
        case 1:
          v += a;
          break;
        case 2:
          v += b;
          break;
        case 3:
          v += (a + b) >> 1;
          break;
        case 4: {
          const p = a + b - c;
          const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
          v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
          break;
        }
        default:
          throw new SkinImageError("invalid PNG filter");
      }
      out[dst + x] = v & 0xff;
    }
  }
  return out;
}

// ------------------------------------------------------------------ inflate

const LEN_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LEN_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
const DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
const CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

interface Huff {
  counts: Uint16Array;
  symbols: Uint16Array;
}

function buildHuff(lengths: Uint8Array): Huff {
  const counts = new Uint16Array(16);
  for (const l of lengths) counts[l]++;
  counts[0] = 0;
  const offs = new Uint16Array(16);
  for (let i = 1; i < 16; i++) offs[i] = offs[i - 1] + counts[i - 1];
  const symbols = new Uint16Array(lengths.length);
  for (let s = 0; s < lengths.length; s++) if (lengths[s]) symbols[offs[lengths[s]]++] = s;
  return { counts, symbols };
}

/** Inflates a zlib stream, refusing to produce more than `limit` bytes. */
export function zlibInflate(z: Uint8Array, limit: number): Uint8Array {
  if (z.length < 2) throw new SkinImageError("truncated zlib stream");
  if ((z[0] & 0x0f) !== 8 || ((z[0] << 8) | z[1]) % 31 !== 0 || z[1] & 0x20) throw new SkinImageError("bad zlib header");
  const out = new Uint8Array(limit);
  let n = 0;
  let pos = 2;
  let bitBuf = 0;
  let bitCnt = 0;
  const bits = (k: number): number => {
    while (bitCnt < k) {
      if (pos >= z.length) throw new SkinImageError("truncated deflate data");
      bitBuf |= z[pos++] << bitCnt;
      bitCnt += 8;
    }
    const v = bitBuf & ((1 << k) - 1);
    bitBuf >>>= k;
    bitCnt -= k;
    return v;
  };
  const decode = (h: Huff): number => {
    let code = 0, first = 0, index = 0;
    for (let len = 1; len < 16; len++) {
      code |= bits(1);
      const count = h.counts[len];
      if (code - count < first) return h.symbols[index + (code - first)];
      index += count;
      first += count;
      first <<= 1;
      code <<= 1;
    }
    throw new SkinImageError("bad Huffman code");
  };
  const put = (v: number) => {
    if (n >= limit) throw new SkinImageError("image data larger than its header");
    out[n++] = v;
  };
  let fixedLit: Huff | null = null;
  let fixedDist: Huff | null = null;
  let last = 0;
  while (!last) {
    last = bits(1);
    const type = bits(2);
    if (type === 0) {
      bitBuf = 0;
      bitCnt = 0;
      if (pos + 4 > z.length) throw new SkinImageError("truncated stored block");
      const len = z[pos] | (z[pos + 1] << 8);
      const nlen = z[pos + 2] | (z[pos + 3] << 8);
      pos += 4;
      if ((len ^ 0xffff) !== nlen) throw new SkinImageError("bad stored block");
      if (pos + len > z.length) throw new SkinImageError("truncated stored block");
      for (let i = 0; i < len; i++) put(z[pos + i]);
      pos += len;
      continue;
    }
    let lit: Huff, dist: Huff;
    if (type === 1) {
      if (!fixedLit) {
        const l = new Uint8Array(288);
        l.fill(8, 0, 144);
        l.fill(9, 144, 256);
        l.fill(7, 256, 280);
        l.fill(8, 280, 288);
        fixedLit = buildHuff(l);
        fixedDist = buildHuff(new Uint8Array(30).fill(5));
      }
      lit = fixedLit;
      dist = fixedDist!;
    } else if (type === 2) {
      const hlit = bits(5) + 257, hdist = bits(5) + 1, hclen = bits(4) + 4;
      const cl = new Uint8Array(19);
      for (let i = 0; i < hclen; i++) cl[CL_ORDER[i]] = bits(3);
      const clh = buildHuff(cl);
      const lens = new Uint8Array(hlit + hdist);
      for (let i = 0; i < hlit + hdist; ) {
        const sym = decode(clh);
        if (sym < 16) lens[i++] = sym;
        else {
          let rep: number, val = 0;
          if (sym === 16) {
            if (i === 0) throw new SkinImageError("bad code lengths");
            val = lens[i - 1];
            rep = 3 + bits(2);
          } else if (sym === 17) rep = 3 + bits(3);
          else rep = 11 + bits(7);
          if (i + rep > lens.length) throw new SkinImageError("bad code lengths");
          lens.fill(val, i, i + rep);
          i += rep;
        }
      }
      lit = buildHuff(lens.subarray(0, hlit));
      dist = buildHuff(lens.subarray(hlit));
    } else throw new SkinImageError("bad deflate block type");
    for (;;) {
      const sym = decode(lit);
      if (sym < 256) put(sym);
      else if (sym === 256) break;
      else {
        const li = sym - 257;
        if (li >= 29) throw new SkinImageError("bad length code");
        const len = LEN_BASE[li] + bits(LEN_EXTRA[li]);
        const di = decode(dist);
        if (di >= 30) throw new SkinImageError("bad distance code");
        const d = DIST_BASE[di] + bits(DIST_EXTRA[di]);
        if (d > n) throw new SkinImageError("distance before start");
        for (let i = 0; i < len; i++) put(out[n - d]);
      }
    }
  }
  return out.subarray(0, n);
}
